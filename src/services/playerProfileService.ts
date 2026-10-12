import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { positiveId } from './organisationService';
import { DraftInputError } from './eventDraftValues';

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

  async get(userId: number): Promise<PlayerProfile> {
    positiveId(String(userId));

    const result = await this.pool.query<PlayerProfile>(
      'SELECT nickname,input_message_id,input_expires_at,ai_review FROM player_profiles WHERE user_id=$1',
      [userId],
    );

    return result.rows[0] ?? { nickname: null, input_message_id: null, input_expires_at: null };
  }

  async save(userId: number, nickname: string | null): Promise<void> {
    positiveId(String(userId));
    const value = nickname === null ? null : validateNickname(nickname);

    await this.pool.query(
      `INSERT INTO player_profiles(user_id,nickname) VALUES ($1,$2)
       ON CONFLICT(user_id) DO UPDATE SET nickname=$2,input_message_id=NULL,input_expires_at=NULL,ai_review=NULL`,
      [userId, value],
    );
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

    const result = await this.pool.query(
      `UPDATE player_profiles SET nickname=$3,input_message_id=NULL,input_expires_at=NULL,ai_review=NULL
       WHERE user_id=$1 AND input_message_id=$2 AND input_expires_at>CURRENT_TIMESTAMP RETURNING user_id`,
      [userId, messageId, value],
    );

    return result.rowCount === 1;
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
  ): Promise<boolean> {
    positiveId(String(userId));
    positiveId(String(messageId));

    const result = await this.pool.query(
      `UPDATE player_profiles SET nickname=CASE WHEN $4::BOOLEAN THEN ai_review->>'nickname' ELSE nickname END,ai_review=NULL
      WHERE user_id=$1 AND ai_review->>'id'=$2 AND ai_review->>'messageId'=$3::TEXT
      AND (ai_review->>'expiresAt')::TIMESTAMPTZ>CURRENT_TIMESTAMP
      AND nickname IS NOT DISTINCT FROM ai_review->>'previous'
      AND (NOT $4::BOOLEAN OR ai_review->>'ready'='true') RETURNING user_id`,
      [userId, id, String(messageId), confirmed],
    );

    return result.rowCount === 1;
  }
}
