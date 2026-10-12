import type { EventPayload, DraftPayload, Preview, PreparedDraft } from './eventDraftTypes';
import { prepareEventDraft, prepareSettingsDraft, prepareVenueDraft } from './eventPreparation';
import { withTransaction } from '../db/transaction';
import { DraftInputError } from '../utils/input';
import type { DraftActor } from '../types/scope';
import { settingsSummary, venueSummary } from './eventPresentation';
import { requireAdminSource } from './adminAccess';
import { wakeDeliveries } from './deliveryWake';
import { queuePublications } from './publicationService';
import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { Destination } from './organisationService';
import {
  unavailable,
  Venue,
  Settings,
  parseSettings,
  parseVenue,
  venueHours,
  validateSchedule,
  renderEvent,
  renderAnnouncement,
} from './eventDraftValues';

interface DraftRow {
  id: string;
  payload: DraftPayload;
  settings_revision: number;
  confirmed_at: Date | null;
  event_id: number | null;
  expired: boolean;
  target_event_id: number | null;
  event_revision: number | null;
}

export class EventDraftService {
  constructor(private readonly pool: Pool) {}

  private async authorised<T>(
    actor: DraftActor,
    work: (client: PoolClient, revision: number, defaults: Partial<Settings>) => Promise<T>,
  ): Promise<T> {
    return withTransaction(this.pool, async (client) => {
      // Same organisation lock used by role/binding changes. Confirmation cannot race revocation.
      const org = await client.query<{
        settings_revision: number;
        event_defaults: Partial<Settings>;
      }>('SELECT settings_revision, event_defaults FROM organisations WHERE id = $1 FOR UPDATE', [
        actor.organisationId,
      ]);

      if (!org.rowCount) {
        throw new DraftInputError('Организация недоступна.');
      }

      await requireAdminSource(client, actor);

      const result = await work(client, org.rows[0].settings_revision, org.rows[0].event_defaults);

      return result;
    });
  }

  async configuration(actor: DraftActor): Promise<{
    revision: number;
    defaults: Partial<Settings>;
    venues: (Venue & { id: number })[];
    destinations: Destination[];
  }> {
    return this.authorised(actor, async (client, revision, defaults) => {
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
        defaults,
        venues: venues.map((venue) => ({ ...venue, defaults: venueHours(venue.defaults) })),
        destinations,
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
              registrationText:
                saved.registrationText ??
                (event.description === renderEvent(saved.snapshot) ? undefined : event.description),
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
      let eventId: number | null = null;

      if (payload.kind === 'defaults') {
        await client.query(
          'UPDATE organisations SET event_defaults = $1, settings_revision = settings_revision + 1 WHERE id = $2',
          [parseSettings(payload.settings), actor.organisationId],
        );
      } else if (payload.kind === 'venue') {
        const venue = parseVenue(payload.venue, true);

        await client.query(
          `INSERT INTO venues (organisation_id, name, aliases, address, parking, contact, defaults) VALUES ($1,$2,$3,$4,$5,$6,$7)
          ON CONFLICT (organisation_id, name) DO UPDATE SET aliases=EXCLUDED.aliases, address=EXCLUDED.address, parking=EXCLUDED.parking, contact=EXCLUDED.contact, defaults=EXCLUDED.defaults`,
          [
            actor.organisationId,
            venue.name,
            venue.aliases,
            venue.address,
            venue.parking,
            venue.contact,
            venue.defaults,
          ],
        );
        await client.query(
          'UPDATE organisations SET settings_revision = settings_revision + 1 WHERE id = $1',
          [actor.organisationId],
        );
      } else {
        const { snapshot, registration, announcements } = payload.event;

        if (payload.kind === 'event') {
          validateSchedule(snapshot.startsAt, snapshot.endsAt, true);
        }

        for (const saved of [registration, ...announcements]) {
          const current = (
            await client.query<Destination>(
              'SELECT * FROM destinations WHERE id = $1 AND organisation_id = $2',
              [saved.id, actor.organisationId],
            )
          ).rows[0];

          if (
            !current ||
            current.chat_id !== saved.chat_id ||
            current.topic_id !== saved.topic_id ||
            current.name !== saved.name ||
            current.is_private !== saved.is_private ||
            JSON.stringify(current.purposes) !== JSON.stringify(saved.purposes)
          ) {
            throw unavailable();
          }
        }

        if (payload.kind === 'edit') {
          const event = (
            await client.query<{ revision: number; starts_at: Date | null }>(
              'SELECT revision,starts_at FROM events WHERE id=$1 AND organisation_id=$2 FOR UPDATE',
              [draft.target_event_id, actor.organisationId],
            )
          ).rows[0];

          const count = (
            await client.query<{ count: number }>(
              'SELECT count(*)::INTEGER AS count FROM attendees WHERE event_id=$1',
              [draft.target_event_id],
            )
          ).rows[0].count;

          if (!event || event.revision !== draft.event_revision) {
            throw unavailable();
          }

          validateSchedule(
            snapshot.startsAt,
            snapshot.endsAt,
            !event.starts_at || event.starts_at.getTime() > Date.now(),
          );

          if (snapshot.settings.max < count) {
            throw new DraftInputError(
              'Максимум меньше текущего числа участников. Изменения не сохранены.',
            );
          }

          await client.query(
            `UPDATE events SET snapshot=$1,description=$2,max_attendees=$3,starts_at=$4,ends_at=$5,
            revision=revision+1,roster_dirty=NOT registration_deleted,roster_retry_at=NULL,roster_attempts=0
            WHERE id=$6 AND organisation_id=$7`,
            [
              payload.event,
              payload.event.registrationText ?? renderEvent(snapshot),
              snapshot.settings.max,
              snapshot.startsAt,
              snapshot.endsAt,
              draft.target_event_id,
              actor.organisationId,
            ],
          );
          await client.query(
            "UPDATE event_publications SET body=$1 WHERE event_id=$2 AND organisation_id=$3 AND kind='registration' AND state IN ('pending','failed')",
            [
              payload.event.registrationText ?? renderEvent(snapshot),
              draft.target_event_id,
              actor.organisationId,
            ],
          );
          eventId = draft.target_event_id;
        } else {
          const created = await client.query<{ id: number }>(
            `INSERT INTO events (organisation_id, chat_id, topic_id, description, max_attendees, snapshot, notification_settings, starts_at, ends_at, pin_settings)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
            [
              actor.organisationId,
              registration.chat_id,
              registration.topic_id,
              payload.event.registrationText ?? renderEvent(snapshot),
              snapshot.settings.max,
              payload.event,
              payload.event.notifications ?? {},
              snapshot.startsAt,
              snapshot.endsAt,
              payload.event.pins ?? {},
            ],
          );

          eventId = created.rows[0].id;
          await queuePublications(
            client,
            actor.organisationId,
            eventId,
            registration,
            payload.event.registrationText ?? renderEvent(snapshot),
            announcements,
            renderAnnouncement(snapshot),
            snapshot.settings.announcementLink ?? true,
          );
        }
      }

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
