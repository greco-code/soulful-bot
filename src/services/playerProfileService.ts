import type { Pool } from 'pg';
import { positiveId } from './organisationService';
import { DraftInputError } from './eventDraftValues';

export function validateNickname(value: string): string {
  const nickname = value.trim();

  if (!nickname || [...nickname].length > 40 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)) {
    throw new DraftInputError('Ник: от 1 до 40 символов, одной строкой без управляющих символов.');
  }

  return nickname;
}

export interface PlayerProfile {
  nickname: string | null;
  input_message_id: string | null;
  input_expires_at: Date | null;
}

export class PlayerProfileService {
  constructor(private readonly pool: Pool) {}

  async get(userId: number): Promise<PlayerProfile> {
    positiveId(String(userId));

    const result = await this.pool.query<PlayerProfile>(
      'SELECT nickname,input_message_id,input_expires_at FROM player_profiles WHERE user_id=$1',
      [userId],
    );

    return result.rows[0] ?? { nickname: null, input_message_id: null, input_expires_at: null };
  }

  async save(userId: number, nickname: string | null): Promise<void> {
    positiveId(String(userId));
    const value = nickname === null ? null : validateNickname(nickname);

    await this.pool.query(
      `INSERT INTO player_profiles(user_id,nickname) VALUES ($1,$2)
       ON CONFLICT(user_id) DO UPDATE SET nickname=$2,input_message_id=NULL,input_expires_at=NULL`,
      [userId, value],
    );
  }

  async prompt(userId: number, messageId: number): Promise<void> {
    positiveId(String(userId));
    positiveId(String(messageId));
    await this.pool.query(
      `INSERT INTO player_profiles(user_id,input_message_id,input_expires_at) VALUES ($1,$2,CURRENT_TIMESTAMP+INTERVAL '15 minutes')
       ON CONFLICT(user_id) DO UPDATE SET input_message_id=$2,input_expires_at=EXCLUDED.input_expires_at`,
      [userId, messageId],
    );
  }

  async cancel(userId: number): Promise<void> {
    positiveId(String(userId));
    await this.pool.query(
      'UPDATE player_profiles SET input_message_id=NULL,input_expires_at=NULL WHERE user_id=$1',
      [userId],
    );
  }

  async submit(userId: number, messageId: number, nickname: string): Promise<boolean> {
    positiveId(String(userId));
    positiveId(String(messageId));
    const value = validateNickname(nickname);

    const result = await this.pool.query(
      `UPDATE player_profiles SET nickname=$3,input_message_id=NULL,input_expires_at=NULL
       WHERE user_id=$1 AND input_message_id=$2 AND input_expires_at>CURRENT_TIMESTAMP RETURNING user_id`,
      [userId, messageId, value],
    );

    return result.rowCount === 1;
  }
}
