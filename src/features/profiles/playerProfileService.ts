import { withTransaction } from '../../db/transaction';
import { positiveId, DraftInputError } from '../../utils/input';
import { wakeDeliveries } from '../delivery/deliveryWake';
import type { Pool, PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';

export interface AffectedEventPost {
  eventId: number;
  organisationId: number;
  chatId: number;
  messageId: number;
}

export function validateNickname(value: string): string {
  const nickname = value.trim();

  if (!nickname || [...nickname].length > 40 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)) {
    throw new DraftInputError('Ник: от 1 до 40 символов, одной строкой без управляющих символов.');
  }

  return nickname;
}

export interface NicknameReview {
  id: string;
  nickname: string | null;
  previous: string | null;
  ready: boolean;
  request: string;
  messageId: number | null;
  expiresAt: string;
}

export interface PlayerProfile {
  ai_review?: NicknameReview | null;
  nickname: string | null;
  input_message_id: string | null;
  input_expires_at: Date | null;
}

export class PlayerProfileService {
  constructor(private readonly pool: Pool) {}

  private async syncUpcomingAttendanceNames(
    client: PoolClient,
    userId: number,
    nickname: string | null,
    fallbackDisplayName?: string,
  ): Promise<number> {
    let effectiveName = nickname?.trim() || '';

    if (!effectiveName) {
      const known = await client.query<{ display_name: string | null }>(
        'SELECT display_name FROM known_users WHERE user_id=$1',
        [userId],
      );

      effectiveName = known.rows[0]?.display_name?.trim() || fallbackDisplayName?.trim() || '';
    }

    if (!effectiveName) {
      return 0;
    }

    const upcomingEvents = await client.query<{ id: number }>(
      `SELECT DISTINCT e.id
       FROM events e
       JOIN attendees a ON a.event_id = e.id
       WHERE (a.user_id = $1 OR a.guest_of_user_id = $1)
         AND NOT e.registration_deleted
         AND NOT COALESCE((e.snapshot->>'cancelled')::boolean, false)
         AND (COALESCE(e.ends_at, e.starts_at) IS NULL OR COALESCE(e.ends_at, e.starts_at) > CURRENT_TIMESTAMP)`,
      [userId],
    );

    const candidateIds = upcomingEvents.rows.map((row) => row.id);

    if (!candidateIds.length) {
      return 0;
    }

    const locked = await client.query<{ id: number }>(
      'SELECT id FROM events WHERE id = ANY($1::INTEGER[]) ORDER BY id FOR UPDATE',
      [candidateIds],
    );

    const lockedIds = locked.rows.map((row) => row.id);

    if (!lockedIds.length) {
      return 0;
    }

    const stillUpcoming = await client.query<{ id: number }>(
      `SELECT DISTINCT e.id
       FROM events e
       JOIN attendees a ON a.event_id = e.id
       WHERE e.id = ANY($2::INTEGER[])
         AND (a.user_id = $1 OR a.guest_of_user_id = $1)
         AND NOT e.registration_deleted
         AND NOT COALESCE((e.snapshot->>'cancelled')::boolean, false)
         AND (COALESCE(e.ends_at, e.starts_at) IS NULL OR COALESCE(e.ends_at, e.starts_at) > CURRENT_TIMESTAMP)
       ORDER BY e.id`,
      [userId, lockedIds],
    );

    const eventIds = stillUpcoming.rows.map((row) => row.id);

    if (!eventIds.length) {
      return 0;
    }

    await client.query(
      'UPDATE attendees SET name = $2 WHERE user_id = $1 AND event_id = ANY($3::INTEGER[])',
      [userId, effectiveName, eventIds],
    );
    await client.query(
      `UPDATE attendees SET name = $2 || ' (+1)' WHERE guest_of_user_id = $1 AND event_id = ANY($3::INTEGER[])`,
      [userId, effectiveName, eventIds],
    );
    await client.query(
      'UPDATE events SET roster_dirty = TRUE, revision = revision + 1 WHERE id = ANY($1::INTEGER[])',
      [eventIds],
    );

    return eventIds.length;
  }

  async affectedUpcomingPosts(userId: number): Promise<AffectedEventPost[]> {
    positiveId(String(userId));

    const rows = (
      await this.pool.query<{
        event_id: number;
        organisation_id: number;
        chat_id: string;
        message_id: number;
      }>(
        `SELECT DISTINCT e.id AS event_id, e.organisation_id, e.chat_id, e.message_id
         FROM events e
         JOIN attendees a ON a.event_id = e.id
         WHERE (a.user_id = $1 OR a.guest_of_user_id = $1)
           AND e.organisation_id IS NOT NULL
           AND e.chat_id IS NOT NULL
           AND e.message_id IS NOT NULL
           AND NOT e.registration_deleted
           AND NOT COALESCE((e.snapshot->>'cancelled')::boolean, false)
           AND (COALESCE(e.ends_at, e.starts_at) IS NULL OR COALESCE(e.ends_at, e.starts_at) > CURRENT_TIMESTAMP)`,
        [userId],
      )
    ).rows;

    return rows.map((row) => ({
      eventId: row.event_id,
      organisationId: row.organisation_id,
      chatId: Number(row.chat_id),
      messageId: row.message_id,
    }));
  }

  async get(userId: number): Promise<PlayerProfile> {
    positiveId(String(userId));

    const result = await this.pool.query<PlayerProfile>(
      'SELECT nickname,input_message_id,input_expires_at,ai_review FROM player_profiles WHERE user_id=$1',
      [userId],
    );

    return result.rows[0] ?? { nickname: null, input_message_id: null, input_expires_at: null };
  }

  async save(userId: number, nickname: string | null, fallbackDisplayName?: string): Promise<void> {
    positiveId(String(userId));
    const value = nickname === null ? null : validateNickname(nickname);

    const updatedEvents = await withTransaction(this.pool, async (client) => {
      await client.query(
        `INSERT INTO player_profiles(user_id,nickname) VALUES ($1,$2)
         ON CONFLICT(user_id) DO UPDATE SET nickname=$2,input_message_id=NULL,input_expires_at=NULL,ai_review=NULL`,
        [userId, value],
      );

      return this.syncUpcomingAttendanceNames(client, userId, value, fallbackDisplayName);
    });

    if (updatedEvents > 0) {
      wakeDeliveries();
    }
  }

  async prompt(userId: number, messageId: number): Promise<void> {
    positiveId(String(userId));
    positiveId(String(messageId));
    await this.pool.query(
      `INSERT INTO player_profiles(user_id,input_message_id,input_expires_at) VALUES ($1,$2,CURRENT_TIMESTAMP+INTERVAL '15 minutes')
       ON CONFLICT(user_id) DO UPDATE SET input_message_id=$2,input_expires_at=EXCLUDED.input_expires_at,ai_review=NULL`,
      [userId, messageId],
    );
  }

  async cancel(userId: number): Promise<void> {
    positiveId(String(userId));
    await this.pool.query(
      'UPDATE player_profiles SET input_message_id=NULL,input_expires_at=NULL,ai_review=NULL WHERE user_id=$1',
      [userId],
    );
  }

  async submit(userId: number, messageId: number, nickname: string): Promise<boolean> {
    positiveId(String(userId));
    positiveId(String(messageId));
    const value = validateNickname(nickname);

    const outcome = await withTransaction(this.pool, async (client) => {
      const result = await client.query(
        `UPDATE player_profiles SET nickname=$3,input_message_id=NULL,input_expires_at=NULL,ai_review=NULL
         WHERE user_id=$1 AND input_message_id=$2 AND input_expires_at>CURRENT_TIMESTAMP RETURNING user_id`,
        [userId, messageId, value],
      );

      if (result.rowCount !== 1) {
        return { saved: false, updatedEvents: 0 };
      }

      const updatedEvents = await this.syncUpcomingAttendanceNames(client, userId, value);

      return { saved: true, updatedEvents };
    });

    if (outcome.updatedEvents > 0) {
      wakeDeliveries();
    }

    return outcome.saved;
  }

  async prepareAiReview(
    userId: number,
    nickname: string | null | undefined,
    request: string,
  ): Promise<NicknameReview> {
    positiveId(String(userId));

    if (!request.trim() || request.length > 3000) {
      throw new DraftInputError('Запрос слишком длинный или пустой.');
    }

    const value = nickname === undefined || nickname === null ? null : validateNickname(nickname);
    const id = randomUUID();

    const result = await this.pool.query<{ ai_review: NicknameReview }>(
      `INSERT INTO player_profiles(user_id,ai_review) VALUES($1,jsonb_build_object('id',$2::TEXT,'nickname',$3::TEXT,'previous',NULL,'ready',$4::BOOLEAN,'request',$5::TEXT,'messageId',NULL,'expiresAt',CURRENT_TIMESTAMP+INTERVAL '15 minutes'))
      ON CONFLICT(user_id) DO UPDATE SET input_message_id=NULL,input_expires_at=NULL,
      ai_review=jsonb_build_object('id',$2::TEXT,'nickname',$3::TEXT,'previous',player_profiles.nickname,'ready',$4::BOOLEAN,'request',$5::TEXT,'messageId',NULL,'expiresAt',CURRENT_TIMESTAMP+INTERVAL '15 minutes') RETURNING ai_review`,
      [userId, id, value, nickname !== undefined, request],
    );

    return result.rows[0].ai_review;
  }

  async rememberAiReview(userId: number, id: string, messageId: number): Promise<void> {
    positiveId(String(userId));
    positiveId(String(messageId));

    const result = await this.pool.query(
      `UPDATE player_profiles SET ai_review=jsonb_set(ai_review,'{messageId}',to_jsonb($3::BIGINT)) WHERE user_id=$1 AND ai_review->>'id'=$2 RETURNING user_id`,
      [userId, id, messageId],
    );

    if (result.rowCount !== 1) {
      throw new DraftInputError('Предпросмотр изменился. Запросите новый.');
    }
  }

  async resolveAiReview(
    userId: number,
    id: string,
    messageId: number,
    confirmed: boolean,
    fallbackDisplayName?: string,
  ): Promise<boolean> {
    positiveId(String(userId));
    positiveId(String(messageId));

    const outcome = await withTransaction(this.pool, async (client) => {
      const result = await client.query<{ nickname: string | null }>(
        `UPDATE player_profiles SET nickname=CASE WHEN $4::BOOLEAN THEN ai_review->>'nickname' ELSE nickname END,ai_review=NULL
        WHERE user_id=$1 AND ai_review->>'id'=$2 AND ai_review->>'messageId'=$3::TEXT
        AND (ai_review->>'expiresAt')::TIMESTAMPTZ>CURRENT_TIMESTAMP
        AND nickname IS NOT DISTINCT FROM ai_review->>'previous'
        AND (NOT $4::BOOLEAN OR ai_review->>'ready'='true') RETURNING nickname`,
        [userId, id, String(messageId), confirmed],
      );

      if (result.rowCount !== 1) {
        return { resolved: false, updatedEvents: 0 };
      }

      const updatedEvents = confirmed
        ? await this.syncUpcomingAttendanceNames(
            client,
            userId,
            result.rows[0].nickname,
            fallbackDisplayName,
          )
        : 0;

      return { resolved: true, updatedEvents };
    });

    if (outcome.updatedEvents > 0) {
      wakeDeliveries();
    }

    return outcome.resolved;
  }
}
