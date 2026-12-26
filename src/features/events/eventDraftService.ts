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

      return `Настройки организации:\n${settingsSummary(defaults)}\n\nПлощадки:\n${venues.rows.map(venueSummary).join('\n\n') || 'Площадок нет.'}`;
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

    if (confirmed.eventId !== null) {
      wakeDeliveries();
    }

    return confirmed;
  }
}
