import type { Pool, PoolClient } from 'pg';
import type { DraftActor } from './eventDraftService';
import { DraftInputError } from './eventDraftValues';

export interface EventCard {
  id: number;
  starts_at: Date | null;
  ends_at: Date | null;
  venue: string | null;
  description: string;
  max_attendees: number;
  attendance: number;
  registration_deleted: boolean;
}

export interface HistoryOperation {
  id: string;
  action: string;
  actor_name: string | null;
  actor_username: string | null;
  created_at: Date;
  names: string[];
}

export interface CardMapping {
  event_id: number | null;
  draft_id: string | null;
  search: string;
}

const eventColumns = `e.id, e.starts_at, e.ends_at, e.snapshot->'snapshot'->'venue'->>'name' AS venue,
  e.description, e.max_attendees, e.registration_deleted,
  (SELECT count(*)::INTEGER FROM attendees a WHERE a.event_id=e.id) AS attendance`;

export class EventDiscoveryService {
  constructor(private readonly pool: Pool) {}

  private async authorised<T>(
    actor: DraftActor,
    work: (client: PoolClient) => Promise<T>,
    privateOnly = false,
    signupAllowed = false,
  ): Promise<T> {
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');

      const org = await client.query('SELECT id FROM organisations WHERE id=$1 FOR SHARE', [
        actor.organisationId,
      ]);

      const role = await client.query(
        `SELECT 1 WHERE EXISTS (SELECT 1 FROM app_admins WHERE user_id=$1)
        OR EXISTS (SELECT 1 FROM organisation_admins WHERE user_id=$1 AND organisation_id=$2)`,
        [actor.actorId, actor.organisationId],
      );

      const source = await client.query(
        `SELECT 1 FROM destinations WHERE organisation_id=$1 AND chat_id=$2 AND topic_id=$3
        AND ('admin'=ANY(purposes) OR ($5::BOOLEAN AND 'registrations'=ANY(purposes)))
        AND (NOT $4::BOOLEAN OR is_private) FOR SHARE`,
        [actor.organisationId, actor.chatId, actor.topicId, privateOnly, signupAllowed],
      );

      if (!org.rowCount || !role.rowCount || !source.rowCount) {
        throw new DraftInputError('Нет доступа к событиям в этом чате/теме.');
      }

      const result = await work(client);

      await client.query('COMMIT');

      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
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
        AND ($4::TEXT <> '' OR CASE WHEN $2::BOOLEAN THEN e.starts_at < CURRENT_TIMESTAMP ELSE e.starts_at >= CURRENT_TIMESTAMP OR e.starts_at IS NULL END)
        AND ($4::TEXT='' OR ($5::TEXT IS NOT NULL AND to_char(e.starts_at AT TIME ZONE 'America/Toronto', 'YYYY-MM-DD')=$5)
          OR ($5::TEXT IS NULL AND e.snapshot->'snapshot'->'venue'->>'name' ILIKE '%' || $4 || '%' ESCAPE '\\'))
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
          `SELECT ${eventColumns} FROM events e WHERE e.organisation_id=$1 AND e.id=$2`,
          [actor.organisationId, id],
        )
      ).rows[0];

      if (!row) {
        throw new DraftInputError('Событие не найдено.');
      }

      return row;
    });
  }

  async saveCard(
    actor: DraftActor,
    messageId: number,
    eventId: number | null = null,
    draftId: string | null = null,
    search = '',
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
        `INSERT INTO event_cards (chat_id,message_id,organisation_id,topic_id,actor_id,event_id,draft_id,search)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          actor.chatId,
          messageId,
          actor.organisationId,
          actor.topicId,
          actor.actorId,
          eventId,
          draftId,
          search,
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
            `SELECT COALESCE(c.event_id,d.event_id) AS event_id, c.draft_id,c.search
        FROM event_cards c LEFT JOIN admin_drafts d ON d.id=c.draft_id AND d.organisation_id=c.organisation_id AND d.confirmed_at IS NOT NULL
        WHERE c.chat_id=$1 AND c.message_id=$2 AND c.topic_id=$3 AND c.organisation_id=$4 AND (NOT $6::BOOLEAN OR c.actor_id=$5)`,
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

  async lookup(actor: DraftActor, messageId: number): Promise<number | null> {
    return this.authorised(
      actor,
      async (client) => {
        const row = (
          await client.query<{ id: number }>(
            `SELECT e.id FROM events e WHERE e.organisation_id=$1 AND (
        (e.chat_id=$2 AND e.topic_id=$3 AND e.message_id=$4) OR EXISTS (
          SELECT 1 FROM event_cards c LEFT JOIN admin_drafts d ON d.id=c.draft_id AND d.organisation_id=c.organisation_id AND d.confirmed_at IS NOT NULL
          WHERE c.organisation_id=$1 AND c.chat_id=$2 AND c.topic_id=$3 AND c.message_id=$4 AND COALESCE(c.event_id,d.event_id)=e.id))`,
            [actor.organisationId, actor.chatId, actor.topicId, messageId],
          )
        ).rows[0];

        return row?.id || null;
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
}
