import { withTransaction } from '../../db/transaction';
import type { DraftActor } from '../../types/scope';
import { DraftInputError } from '../../utils/input';
import { requireAdminSource } from '../organisations/adminAccess';
import type { Pool, PoolClient } from 'pg';

import type { EventListPosition } from '../administration/adminSessionService';
import { groupAndOrderRoster } from '../attendance/rosterGrouping';
import { resolveRepliedEventId, type ReplyMessageRef } from './replyEventResolver';

export interface EventCard {
  chat_id?: string | null;
  topic_id?: number;
  message_id?: string | null;
  revision: number;
  id: number;
  starts_at: Date | null;
  ends_at: Date | null;
  venue: string | null;
  description: string;
  max_attendees: number;
  attendance: number;
  registration_deleted: boolean;
  cancelled?: boolean;
  destination_name?: string | null;
  minimum?: number | null;
  registered?: number;
  guests?: number;
  manual?: number;
}

export interface RemovableAttendee {
  id: number;
  name: string;
  user_id: string | null;
  guests: number;
}

export interface HistoryOperation {
  id: string;
  action: string;
  actor_name: string | null;
  actor_username: string | null;
  created_at: Date;
  names: string[];
}

export interface AttendanceSummary extends EventCard {
  minimum: number | null;
  registered: number;
  guests: number;
  manual: number;
}

export interface RosterEntry {
  name: string;
  guest: boolean;
  total: number;
  playerNumber?: number;
}

export interface CardMapping {
  list_position?: EventListPosition | null;
  event_id: number | null;
  draft_id: string | null;
  search: string;
}

const eventColumns = `e.chat_id,e.topic_id,e.message_id,e.id, e.revision, e.starts_at, e.ends_at, e.snapshot->'snapshot'->'venue'->>'name' AS venue,
  e.description, e.max_attendees, e.registration_deleted,
  COALESCE((e.snapshot->>'cancelled')::boolean, false) AS cancelled,
  (SELECT count(*)::INTEGER FROM attendees a WHERE a.event_id=e.id) AS attendance`;

export class EventDiscoveryService {
  constructor(private readonly pool: Pool) {}

  private async authorised<T>(
    actor: DraftActor,
    work: (client: PoolClient) => Promise<T>,
    privateOnly = false,
    signupAllowed = false,
  ): Promise<T> {
    return withTransaction(this.pool, async (client) => {
      const org = await client.query('SELECT id FROM organisations WHERE id=$1 FOR SHARE', [
        actor.organisationId,
      ]);

      if (!org.rowCount) {
        throw new DraftInputError('Организация недоступна.');
      }

      await requireAdminSource(client, actor, privateOnly, signupAllowed);

      const result = await work(client);

      return result;
    });
  }

  async list(actor: DraftActor, past = false, page = 0, search = ''): Promise<EventCard[]> {
    if (!Number.isSafeInteger(page) || page < 0 || page > 100000 || search.length > 100) {
      throw new DraftInputError('Некорректная страница или поиск.');
    }

    return this.authorised(actor, async (client) => {
      // Date selectors are local calendar dates, not UTC dates. Venue search is literal substring.
      const date = /^\d{4}-\d{2}-\d{2}$/.test(search) ? search : null;
      const needle = search.replace(/[\\%_]/g, '\\$&');

      return (
        await client.query<EventCard>(
          `SELECT ${eventColumns} FROM events e
        WHERE e.organisation_id=$1
        AND ($4::TEXT <> '' OR CASE
          WHEN $2::BOOLEAN THEN COALESCE((e.snapshot->>'cancelled')::boolean, false)
            OR COALESCE(e.ends_at, e.starts_at) <= CURRENT_TIMESTAMP
          ELSE NOT COALESCE((e.snapshot->>'cancelled')::boolean, false)
            AND (COALESCE(e.ends_at, e.starts_at) IS NULL OR COALESCE(e.ends_at, e.starts_at) > CURRENT_TIMESTAMP)
        END)
        AND ($4::TEXT='' OR ($5::TEXT IS NOT NULL AND to_char(e.starts_at AT TIME ZONE 'America/Toronto', 'YYYY-MM-DD')=$5)
          OR ($5::TEXT IS NULL AND (
            e.snapshot->'snapshot'->'venue'->>'name' ILIKE '%' || $4 || '%' ESCAPE '\\'
            OR e.description ILIKE '%' || $4 || '%' ESCAPE '\\'
            OR COALESCE(e.snapshot->'snapshot'->'settings'->>'template', '') ILIKE '%' || $4 || '%' ESCAPE '\\'
          )))
        ORDER BY CASE WHEN NOT $2::BOOLEAN THEN e.starts_at END ASC NULLS LAST,
          CASE WHEN $2::BOOLEAN THEN e.starts_at END DESC NULLS LAST, e.id DESC LIMIT 11 OFFSET $3`,
          [actor.organisationId, past, page * 10, needle, date],
        )
      ).rows;
    });
  }

  async event(actor: DraftActor, id: number): Promise<EventCard> {
    return this.authorised(actor, async (client) => {
      const row = (
        await client.query<EventCard>(
          `SELECT ${eventColumns},
           (e.snapshot->'snapshot'->'settings'->>'min')::INTEGER AS minimum,
           (SELECT COALESCE(d.chat_title || ' — ', '') || d.name FROM destinations d
            WHERE d.organisation_id = e.organisation_id AND d.chat_id = e.chat_id AND d.topic_id = e.topic_id LIMIT 1) AS destination_name,
           stats.registered, stats.guests, stats.manual
           FROM events e
           CROSS JOIN LATERAL (
             SELECT count(*) FILTER(WHERE user_id IS NOT NULL)::INTEGER AS registered,
             count(*) FILTER(
               WHERE guest_of_user_id IS NOT NULL
                  OR (user_id IS NULL AND guest_of_user_id IS NULL AND name ~ ' \\(\\+1(?: #[2-9]\\d*)?\\)$')
             )::INTEGER AS guests,
             count(*) FILTER(
               WHERE user_id IS NULL AND guest_of_user_id IS NULL AND name !~ ' \\(\\+1(?: #[2-9]\\d*)?\\)$'
             )::INTEGER AS manual
             FROM attendees WHERE event_id=e.id
           ) stats
           WHERE e.organisation_id=$1 AND e.id=$2`,
          [actor.organisationId, id],
        )
      ).rows[0];

      if (!row) {
        throw new DraftInputError('Событие не найдено.');
      }

      return row;
    });
  }

  async removableAttendees(
    actor: DraftActor,
    eventId: number,
    page = 0,
  ): Promise<RemovableAttendee[]> {
    if (!Number.isSafeInteger(page) || page < 0 || page > 100000) {
      throw new DraftInputError('Некорректная страница.');
    }

    return this.authorised(actor, async (client) => {
      const exists = await client.query('SELECT 1 FROM events WHERE organisation_id=$1 AND id=$2', [
        actor.organisationId,
        eventId,
      ]);

      if (!exists.rowCount) {
        throw new DraftInputError('Событие не найдено.');
      }

      return (
        await client.query<RemovableAttendee>(
          `SELECT a.id, a.name, a.user_id,
           (SELECT count(*)::INTEGER FROM attendees g
            WHERE g.event_id = a.event_id AND (
              (a.user_id IS NOT NULL AND g.guest_of_user_id = a.user_id)
              OR (
                a.user_id IS NULL
                AND g.user_id IS NULL
                AND g.guest_of_user_id IS NULL
                AND g.name ~ ' \\(\\+1(?: #[2-9]\\d*)?\\)$'
                AND lower(regexp_replace(g.name, ' \\(\\+1(?: #[2-9]\\d*)?\\)$', '')) = lower(a.name)
              )
            )) AS guests
           FROM attendees a
           WHERE a.event_id = $1
             AND a.guest_of_user_id IS NULL
             AND NOT (
               a.user_id IS NULL
               AND a.name ~ ' \\(\\+1(?: #[2-9]\\d*)?\\)$'
               AND EXISTS (
                 SELECT 1 FROM attendees h
                 WHERE h.event_id = a.event_id
                   AND h.user_id IS NULL
                   AND h.guest_of_user_id IS NULL
                   AND lower(h.name) = lower(regexp_replace(a.name, ' \\(\\+1(?: #[2-9]\\d*)?\\)$', ''))
               )
             )
           ORDER BY a.id
           LIMIT 9 OFFSET $2`,
          [eventId, page * 8],
        )
      ).rows;
    });
  }

  async attendeeById(
    actor: DraftActor,
    eventId: number,
    attendeeId: number,
  ): Promise<RemovableAttendee | null> {
    return this.authorised(actor, async (client) => {
      const row = (
        await client.query<RemovableAttendee>(
          `SELECT a.id, a.name, a.user_id,
           (SELECT count(*)::INTEGER FROM attendees g
            WHERE g.event_id = a.event_id AND (
              (a.user_id IS NOT NULL AND g.guest_of_user_id = a.user_id)
              OR (
                a.user_id IS NULL
                AND g.user_id IS NULL
                AND g.guest_of_user_id IS NULL
                AND g.name ~ ' \\(\\+1(?: #[2-9]\\d*)?\\)$'
                AND lower(regexp_replace(g.name, ' \\(\\+1(?: #[2-9]\\d*)?\\)$', '')) = lower(a.name)
              )
            )) AS guests
           FROM attendees a
           JOIN events e ON e.id = a.event_id
           WHERE e.organisation_id = $1 AND a.event_id = $2 AND a.id = $3 AND a.guest_of_user_id IS NULL`,
          [actor.organisationId, eventId, attendeeId],
        )
      ).rows[0];

      return row || null;
    });
  }

  async saveCard(
    actor: DraftActor,
    messageId: number,
    eventId: number | null = null,
    draftId: string | null = null,
    search = '',
    listPosition: EventListPosition | null = null,
  ): Promise<void> {
    await this.authorised(actor, async (client) => {
      if (draftId) {
        const draft = await client.query(
          'SELECT 1 FROM admin_drafts WHERE id=$1 AND organisation_id=$2 AND actor_id=$3 AND source_chat_id=$4 AND source_topic_id=$5',
          [draftId, actor.organisationId, actor.actorId, actor.chatId, actor.topicId],
        );

        if (!draft.rowCount) {
          throw new DraftInputError('Черновик недоступен.');
        }
      }

      await client.query(
        `INSERT INTO event_cards (chat_id,message_id,organisation_id,topic_id,actor_id,event_id,draft_id,search,list_position)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
        ON CONFLICT (chat_id,message_id) DO UPDATE SET
          organisation_id=EXCLUDED.organisation_id,topic_id=EXCLUDED.topic_id,
          event_id=EXCLUDED.event_id,draft_id=EXCLUDED.draft_id,search=EXCLUDED.search,list_position=EXCLUDED.list_position,active=true
        WHERE event_cards.actor_id=EXCLUDED.actor_id AND event_cards.topic_id=EXCLUDED.topic_id`,
        [
          actor.chatId,
          messageId,
          actor.organisationId,
          actor.topicId,
          actor.actorId,
          eventId,
          draftId,
          search,
          listPosition,
        ],
      );
    });
  }

  async mapping(
    actor: DraftActor,
    messageId: number,
    ownerOnly = false,
  ): Promise<CardMapping | null> {
    return this.authorised(actor, async (client) => {
      return (
        (
          await client.query<CardMapping>(
            `SELECT COALESCE(c.event_id,d.event_id) AS event_id, c.draft_id,c.search,c.list_position
        FROM event_cards c LEFT JOIN admin_drafts d ON d.id=c.draft_id AND d.organisation_id=c.organisation_id AND d.confirmed_at IS NOT NULL
        WHERE c.chat_id=$1 AND c.message_id=$2 AND c.topic_id=$3 AND c.organisation_id=$4 AND (NOT $6::BOOLEAN OR (c.actor_id=$5 AND c.active))`,
            [
              actor.chatId,
              messageId,
              actor.topicId,
              actor.organisationId,
              actor.actorId,
              ownerOnly,
            ],
          )
        ).rows[0] || null
      );
    });
  }

  async retireCard(actor: DraftActor, messageId: number): Promise<void> {
    await this.authorised(actor, async (client) => {
      await client.query(
        'UPDATE event_cards SET active=false WHERE chat_id=$1 AND message_id=$2 AND organisation_id=$3 AND topic_id=$4 AND actor_id=$5',
        [actor.chatId, messageId, actor.organisationId, actor.topicId, actor.actorId],
      );
    });
  }

  async lookup(
    actor: DraftActor,
    messageId: number,
    reply?: Partial<Omit<ReplyMessageRef, 'messageId'>>,
  ): Promise<number | null> {
    return this.authorised(
      actor,
      async (client) => {
        return resolveRepliedEventId(
          client,
          {
            organisationId: actor.organisationId,
            chatId: actor.chatId,
            topicId: actor.topicId,
          },
          {
            messageId,
            text: reply?.text ?? null,
            entities: reply?.entities,
            replyMarkup: reply?.replyMarkup ?? null,
            fromBot: reply?.fromBot ?? false,
          },
        );
      },
      false,
      true,
    );
  }

  async history(
    actor: DraftActor,
    eventId: number,
    cancellations = false,
    page = 0,
  ): Promise<HistoryOperation[]> {
    if (!Number.isSafeInteger(page) || page < 0 || page > 100000) {
      throw new DraftInputError('Некорректная страница.');
    }

    return this.authorised(
      actor,
      async (client) => {
        const event = await client.query(
          'SELECT 1 FROM events WHERE organisation_id=$1 AND id=$2',
          [actor.organisationId, eventId],
        );

        if (!event.rowCount) {
          throw new DraftInputError('Событие не найдено.');
        }

        return (
          await client.query<HistoryOperation>(
            `SELECT o.id,o.action,o.actor_name,o.actor_username,o.created_at,
        array_agg(h.name ORDER BY h.id) AS names FROM attendance_operations o
        JOIN attendance_history h ON h.operation_id=o.id
        WHERE o.organisation_id=$1 AND o.event_id=$2 AND (NOT $3::BOOLEAN OR h.change_type='removed')
        GROUP BY o.id ORDER BY o.id DESC LIMIT 11 OFFSET $4`,
            [actor.organisationId, eventId, cancellations, page * 10],
          )
        ).rows;
      },
      true,
    );
  }

  async attendanceSummary(actor: DraftActor, eventId: number): Promise<AttendanceSummary> {
    return this.authorised(actor, async (client) => {
      const row = (
        await client.query<AttendanceSummary>(
          `SELECT ${eventColumns},(e.snapshot->'snapshot'->'settings'->>'min')::INTEGER AS minimum,
         stats.registered,stats.guests,stats.manual FROM events e
         CROSS JOIN LATERAL (SELECT count(*) FILTER(WHERE user_id IS NOT NULL)::INTEGER AS registered,
         count(*) FILTER(
           WHERE guest_of_user_id IS NOT NULL
              OR (user_id IS NULL AND guest_of_user_id IS NULL AND name ~ ' \\(\\+1(?: #[2-9]\\d*)?\\)$')
         )::INTEGER AS guests,
         count(*) FILTER(
           WHERE user_id IS NULL AND guest_of_user_id IS NULL AND name !~ ' \\(\\+1(?: #[2-9]\\d*)?\\)$'
         )::INTEGER AS manual
         FROM attendees WHERE event_id=e.id) stats
         WHERE e.id=$2 AND e.organisation_id=$1`,
          [actor.organisationId, eventId],
        )
      ).rows[0];

      if (!row) {
        throw new DraftInputError('Событие не найдено.');
      }

      return row;
    });
  }

  async roster(actor: DraftActor, eventId: number, page = 0): Promise<RosterEntry[]> {
    if (!Number.isSafeInteger(page) || page < 0 || page > 100000) {
      throw new DraftInputError('Некорректная страница.');
    }

    return this.authorised(
      actor,
      async (client) => {
        if (
          !(
            await client.query('SELECT id FROM events WHERE organisation_id=$1 AND id=$2', [
              actor.organisationId,
              eventId,
            ])
          ).rowCount
        ) {
          throw new DraftInputError('Событие не найдено.');
        }

        const raw = (
          await client.query<{
            id: number;
            name: string;
            user_id: string | null;
            guest_of_user_id: string | null;
          }>(
            'SELECT id, name, user_id, guest_of_user_id FROM attendees WHERE event_id=$1 ORDER BY id',
            [eventId],
          )
        ).rows;

        const grouped = groupAndOrderRoster(raw);
        const total = grouped.length;
        const offset = page * 10;

        return grouped.slice(offset, offset + 11).map((entry) => ({
          name: entry.name,
          guest: entry.guest,
          total,
          ...(entry.playerNumber !== undefined ? { playerNumber: entry.playerNumber } : {}),
        }));
      },
      true,
    );
  }

  async hostNames(actor: DraftActor, eventIds: readonly number[]): Promise<Map<number, string[]>> {
    const ids = [...new Set(eventIds)].filter((id) => Number.isInteger(id) && id > 0).slice(0, 10);

    if (!ids.length) {
      return new Map();
    }

    return this.authorised(actor, async (client) => {
      const rows = (
        await client.query<{ event_id: number; name: string }>(
          `SELECT a.event_id, a.name
           FROM attendees a
           JOIN events e ON e.id = a.event_id
           WHERE e.organisation_id = $1
             AND a.event_id = ANY($2::INTEGER[])
             AND a.guest_of_user_id IS NULL
             AND NOT (
               a.user_id IS NULL
               AND a.name ~ ' \\(\\+1(?: #[2-9]\\d*)?\\)$'
             )
           ORDER BY a.event_id, a.id`,
          [actor.organisationId, ids],
        )
      ).rows;

      const byEvent = new Map<number, string[]>();

      for (const row of rows) {
        const list = byEvent.get(row.event_id) ?? [];

        if (list.length < 25) {
          list.push(row.name);
          byEvent.set(row.event_id, list);
        }
      }

      return byEvent;
    });
  }
}
