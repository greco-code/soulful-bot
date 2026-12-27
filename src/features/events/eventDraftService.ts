import { applyDraft } from './eventConfirmation';
import type { EventPayload, DraftRow, Preview, PreparedDraft } from './eventDraftTypes';
import {
  currentRegistrationText,
  prepareEventDraft,
  prepareSettingsDraft,
  prepareVenueDraft,
} from './eventPreparation';
import { withTransaction } from '../../db/transaction';
import { DraftInputError } from '../../utils/input';
import type { DraftActor } from '../../types/scope';
import { settingsSummary, venueSummary } from './eventPresentation';
import { requireAdminSource } from '../organisations/adminAccess';
import { wakeDeliveries } from '../delivery/deliveryWake';
import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { Destination } from '../organisations/organisationService';
import { unavailable, Venue, Settings, venueHours } from './eventDraftValues';

export class EventDraftService {
  constructor(private readonly pool: Pool) {}

  private async authorised<T>(
    actor: DraftActor,
    work: (
      client: PoolClient,
      revision: number,
      defaults: Partial<Settings>,
      defaultVenueId: number | null,
    ) => Promise<T>,
  ): Promise<T> {
    return withTransaction(this.pool, async (client) => {
      // Same organisation lock used by role/binding changes. Confirmation cannot race revocation.
      const org = await client.query<{
        settings_revision: number;
        event_defaults: Partial<Settings>;
        default_venue_id: number | null;
      }>(
        'SELECT settings_revision, event_defaults, default_venue_id FROM organisations WHERE id = $1 FOR UPDATE',
        [actor.organisationId],
      );

      if (!org.rowCount) {
        throw new DraftInputError('Организация недоступна.');
      }

      await requireAdminSource(client, actor);

      const result = await work(
        client,
        org.rows[0].settings_revision,
        org.rows[0].event_defaults,
        org.rows[0].default_venue_id,
      );

      return result;
    });
  }

  async configuration(actor: DraftActor): Promise<{
    revision: number;
    defaultVenueId?: number;
    defaults: Partial<Settings>;
    venues: (Venue & { id: number })[];
    destinations: Destination[];
  }> {
    return this.authorised(actor, async (client, revision, defaults, defaultVenueId) => {
      const venues = (
        await client.query<Venue & { id: number }>(
          'SELECT id,name,aliases,address,parking,contact,defaults FROM venues WHERE organisation_id=$1 ORDER BY name',
          [actor.organisationId],
        )
      ).rows;

      const destinations = (
        await client.query<Destination>(
          'SELECT * FROM destinations WHERE organisation_id=$1 ORDER BY id',
          [actor.organisationId],
        )
      ).rows;

      return {
        revision,
        ...(defaultVenueId === null ? {} : { defaultVenueId }),
        defaults,
        venues: venues.map((venue) => ({ ...venue, defaults: venueHours(venue.defaults) })),
        destinations,
      };
    });
  }

  async setDefaultVenue(actor: DraftActor, venueId: number | null): Promise<void> {
    await this.authorised(actor, async (client) => {
      if (venueId !== null) {
        const found = await client.query(
          'SELECT id FROM venues WHERE id = $1 AND organisation_id = $2',
          [venueId, actor.organisationId],
        );

        if (!found.rowCount) {
          throw new DraftInputError('Площадка недоступна.');
        }
      }

      await client.query(
        'UPDATE organisations SET default_venue_id = $1, settings_revision = settings_revision + 1 WHERE id = $2',
        [venueId, actor.organisationId],
      );
    });
  }

  async deleteVenue(actor: DraftActor, venueId: number): Promise<{ name: string }> {
    return this.authorised(actor, async (client, _revision, _defaults, defaultVenueId) => {
      const found = (
        await client.query<{ id: number; name: string }>(
          'SELECT id, name FROM venues WHERE id = $1 AND organisation_id = $2 FOR UPDATE',
          [venueId, actor.organisationId],
        )
      ).rows[0];

      if (!found) {
        throw new DraftInputError('Площадка не найдена.');
      }

      if (defaultVenueId === venueId) {
        throw new DraftInputError(
          'Нельзя удалить площадку по умолчанию. Сначала выберите другую площадку по умолчанию.',
        );
      }

      const activeEvents = await client.query<{ count: number }>(
        `SELECT count(*)::INTEGER AS count FROM events
         WHERE organisation_id = $1
           AND NOT registration_deleted
           AND COALESCE((snapshot->>'cancelled')::boolean, false) = false
           AND snapshot->'snapshot'->'venue'->>'name' = $2
           AND (ends_at > CURRENT_TIMESTAMP OR (ends_at IS NULL AND (starts_at IS NULL OR starts_at >= CURRENT_TIMESTAMP)))`,
        [actor.organisationId, found.name],
      );

      if ((activeEvents.rows[0]?.count ?? 0) > 0) {
        throw new DraftInputError(
          'Нельзя удалить площадку: она используется в предстоящих играх. Сначала измените площадку в этих играх или отмените их.',
        );
      }

      await client.query('DELETE FROM venues WHERE id = $1 AND organisation_id = $2', [
        venueId,
        actor.organisationId,
      ]);

      await client.query(
        'UPDATE organisations SET settings_revision = settings_revision + 1 WHERE id = $1',
        [actor.organisationId],
      );

      return { name: found.name };
    });
  }

  async cancelEvent(
    actor: DraftActor,
    eventId: number,
  ): Promise<{
    eventId: number;
    chatId: string | null;
    topicId: number;
    messageId: string | null;
    wasDeleted: boolean;
    description: string;
    startsAt: Date | null;
    endsAt: Date | null;
    venue: string | null;
    attendeeUserIds: number[];
  }> {
    return this.authorised(actor, async (client) => {
      const event = (
        await client.query<{
          id: number;
          chat_id: string | null;
          topic_id: number;
          message_id: string | null;
          description: string;
          starts_at: Date | null;
          ends_at: Date | null;
          registration_deleted: boolean;
          snapshot: EventPayload | null;
        }>(
          'SELECT id, chat_id, topic_id, message_id, description, starts_at, ends_at, registration_deleted, snapshot FROM events WHERE id = $1 AND organisation_id = $2 FOR UPDATE',
          [eventId, actor.organisationId],
        )
      ).rows[0];

      if (!event) {
        throw new DraftInputError('Игра не найдена.');
      }

      if (event.snapshot?.cancelled) {
        throw new DraftInputError('Игра уже отменена.');
      }

      const attendees = await client.query<{ user_id: string }>(
        'SELECT DISTINCT user_id::TEXT AS user_id FROM attendees WHERE event_id = $1 AND user_id IS NOT NULL ORDER BY user_id',
        [eventId],
      );

      const cancelledAt = new Date().toISOString();

      await client.query(
        `UPDATE events
         SET registration_deleted = TRUE,
             roster_dirty = FALSE,
             roster_retry_at = NULL,
             revision = revision + 1,
             snapshot = COALESCE(snapshot, '{}'::jsonb) || jsonb_build_object('cancelled', true, 'cancelledAt', $3::text)
         WHERE id = $1 AND organisation_id = $2`,
        [eventId, actor.organisationId, cancelledAt],
      );

      await client.query(
        `UPDATE event_publications
         SET state = CASE WHEN state IN ('pending', 'failed') THEN 'cancelled' ELSE state END,
             retry_at = NULL,
             pin_state = CASE WHEN pin_state IN ('pending', 'failed') THEN 'cancelled' ELSE pin_state END,
             updated_at = CURRENT_TIMESTAMP
         WHERE event_id = $1 AND organisation_id = $2`,
        [eventId, actor.organisationId],
      );

      return {
        eventId: event.id,
        chatId: event.chat_id,
        topicId: event.topic_id ?? 0,
        messageId: event.message_id,
        wasDeleted: event.registration_deleted,
        description: event.description,
        startsAt: event.starts_at,
        endsAt: event.ends_at,
        venue: event.snapshot?.snapshot?.venue?.name ?? null,
        attendeeUserIds: attendees.rows.map((row) => Number(row.user_id)),
      };
    });
  }

  async editable(actor: DraftActor, eventId: number): Promise<Record<string, unknown>> {
    return this.authorised(actor, async (client) => {
      const event = (
        await client.query<{
          revision: number;
          snapshot: EventPayload | null;
          description: string;
          max_attendees: number;
        }>(
          'SELECT revision,snapshot,description,max_attendees FROM events WHERE id=$1 AND organisation_id=$2',
          [eventId, actor.organisationId],
        )
      ).rows[0];

      if (!event) {
        throw unavailable();
      }

      if (event.snapshot?.cancelled) {
        throw new DraftInputError('Отменённую игру нельзя редактировать.');
      }

      const saved = event.snapshot;

      return {
        eventId,
        revision: event.revision,
        ...(saved
          ? {
              venue: saved.snapshot.venue.name,
              date: saved.snapshot.date,
              endDate: saved.snapshot.endDate,
              settings: { ...saved.snapshot.settings, max: event.max_attendees },
              registrationText: currentRegistrationText(event.description, saved),
            }
          : { settings: { max: event.max_attendees }, registrationText: event.description }),
      };
    });
  }

  async settings(actor: DraftActor): Promise<string> {
    return this.authorised(actor, async (client, _revision, defaults) => {
      const venues = await client.query<Venue>(
        'SELECT name, aliases, address, parking, contact, defaults FROM venues WHERE organisation_id = $1 ORDER BY name',
        [actor.organisationId],
      );

      return `Настройки клуба:\n${settingsSummary(defaults)}\n\nПлощадки:\n${venues.rows.map(venueSummary).join('\n\n') || 'Площадок нет.'}`;
    });
  }

  async prepare(
    actor: DraftActor,
    kind: 'defaults' | 'venue' | 'event' | 'edit',
    input: unknown,
    expectedSettingsRevision?: number,
  ): Promise<Preview> {
    return this.authorised(actor, async (client, revision, defaults) => {
      if (expectedSettingsRevision !== undefined && expectedSettingsRevision !== revision) {
        throw unavailable();
      }

      let prepared: PreparedDraft;

      if (kind === 'defaults') {
        prepared = prepareSettingsDraft(input, defaults);
      } else if (kind === 'venue') {
        prepared = prepareVenueDraft(input);
      } else {
        prepared = await prepareEventDraft(client, { actor, kind, input, defaults });
      }

      const { payload, preview, targetEventId, eventRevision } = prepared;

      const id = randomUUID();

      await client.query(
        `INSERT INTO admin_drafts (id, organisation_id, actor_id, source_chat_id, source_topic_id, settings_revision, kind, payload, target_event_id, event_revision)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          id,
          actor.organisationId,
          actor.actorId,
          actor.chatId,
          actor.topicId,
          revision,
          kind,
          payload,
          targetEventId,
          eventRevision,
        ],
      );

      return { id, text: preview };
    });
  }

  async confirm(
    actor: DraftActor,
    id: string,
    wake = true,
  ): Promise<{ eventId: number | null; edited?: boolean }> {
    if (!/^[a-f0-9-]{36}$/.test(id)) {
      throw unavailable();
    }

    const confirmed = await this.authorised(actor, async (client, revision) => {
      const result = await client.query<DraftRow>(
        `SELECT *, expires_at <= CURRENT_TIMESTAMP AS expired FROM admin_drafts
        WHERE id = $1 AND organisation_id = $2 AND actor_id = $3 AND source_chat_id = $4 AND source_topic_id = $5 FOR UPDATE`,
        [id, actor.organisationId, actor.actorId, actor.chatId, actor.topicId],
      );
      const draft = result.rows[0];

      if (
        draft?.confirmed_at &&
        draft.event_id !== null &&
        ['event', 'edit'].includes(draft.payload.kind)
      ) {
        return {
          eventId: draft.event_id,
          ...(draft.payload.kind === 'edit' ? { edited: true } : {}),
        };
      }

      if (!draft || draft.expired || draft.confirmed_at || draft.settings_revision !== revision) {
        throw unavailable();
      }

      const payload = draft.payload;
      const eventId = await applyDraft(client, actor.organisationId, draft);

      await client.query(
        'UPDATE admin_drafts SET confirmed_at = CURRENT_TIMESTAMP, event_id = $2 WHERE id = $1',
        [id, eventId],
      );

      return { eventId, ...(payload.kind === 'edit' ? { edited: true } : {}) };
    });

    if (wake && confirmed.eventId !== null) {
      wakeDeliveries();
    }

    return confirmed;
  }
}
