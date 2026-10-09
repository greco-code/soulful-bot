import { randomBytes } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { DraftInputError } from './eventDraftValues';
import { requireAdminSource } from './adminAccess';
import type { DraftActor } from './eventDraftService';

export interface AdminForm {
  advanced?: boolean;
  returnTo?: 'home' | 'settings' | 'venues' | 'admins' | 'orgs' | 'event';
  id?: string;
  kind: 'event' | 'edit' | 'defaults' | 'venue' | 'admin_add' | 'org_create';
  field: string | null;
  values: Record<string, unknown>;
  draftId?: string;
  reviewed?: boolean;
}

export interface AdminSession {
  event_list?: EventListPosition | null;
  actor_id: string;
  chat_id: string;
  organisation_id: number | null;
  token: string;
  revision: number;
  form: AdminForm | null;
  form_expires_at: Date | null;
  panel_message_id?: number;
}

export interface EventListPosition {
  past: boolean;
  page: number;
  search: string;
}

export class AdminSessionService {
  constructor(private readonly pool: Pool) {}

  private async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');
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

  async load(actorId: number, chatId: number, token?: string): Promise<AdminSession> {
    if (actorId !== chatId || !Number.isSafeInteger(actorId) || actorId < 1) {
      throw new DraftInputError('Меню доступно в личном чате с ботом.');
    }

    return this.transaction(async (client) => {
      await client.query(
        `INSERT INTO admin_sessions (actor_id,chat_id,token) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
        [actorId, chatId, randomBytes(8).toString('hex')],
      );

      const row = (
        await client.query<AdminSession & { panel_expired: boolean; form_expired: boolean }>(
          `SELECT *,panel_expires_at<=CURRENT_TIMESTAMP AS panel_expired,
        form_expires_at<=CURRENT_TIMESTAMP AS form_expired FROM admin_sessions WHERE actor_id=$1 AND chat_id=$2 FOR UPDATE`,
          [actorId, chatId],
        )
      ).rows[0];

      if (token !== undefined && (row.token !== token || row.panel_expired)) {
        throw new DraftInputError('Меню устарело. Откройте /menu.');
      }

      if (row.form_expired) {
        await client.query(
          'UPDATE admin_sessions SET form=NULL,form_expires_at=NULL,revision=revision+1 WHERE actor_id=$1 AND chat_id=$2',
          [actorId, chatId],
        );
        row.form = null;
        row.form_expires_at = null;
        row.revision++;
      }

      return row;
    });
  }

  async change(
    session: AdminSession,
    patch: {
      organisationId?: number | null;
      form?: AdminForm | null;
      newForm?: boolean;
      eventList?: EventListPosition | null;
    },
  ): Promise<AdminSession> {
    return this.transaction(async (client) => {
      const organisationId =
        patch.organisationId === undefined ? session.organisation_id : patch.organisationId;

      if (organisationId !== null) {
        await client.query('SELECT id FROM organisations WHERE id=$1 FOR SHARE', [organisationId]);
        await requireAdminSource(client, {
          actorId: Number(session.actor_id),
          chatId: Number(session.chat_id),
          topicId: 0,
          organisationId,
          privateChat: true,
        });
      }

      const switched =
        patch.organisationId !== undefined && patch.organisationId !== session.organisation_id;
      const form = switched ? null : patch.form === undefined ? session.form : patch.form;

      const result = await client.query<AdminSession>(
        `UPDATE admin_sessions SET organisation_id=$3,form=$4,
        form_expires_at=CASE WHEN $4::JSONB IS NULL THEN NULL WHEN $5::BOOLEAN THEN CURRENT_TIMESTAMP+INTERVAL '1 hour' ELSE form_expires_at END,
        token=$6,revision=revision+1,panel_expires_at=CURRENT_TIMESTAMP+INTERVAL '1 hour',event_list=$8
        WHERE actor_id=$1 AND chat_id=$2 AND revision=$7
        AND ($4::JSONB IS NULL OR $5::BOOLEAN OR form_expires_at IS NULL OR form_expires_at>CURRENT_TIMESTAMP) RETURNING *`,
        [
          session.actor_id,
          session.chat_id,
          organisationId,
          form,
          patch.newForm ?? false,
          randomBytes(8).toString('hex'),
          session.revision,
          switched
            ? null
            : patch.eventList === undefined
              ? (session.event_list ?? null)
              : patch.eventList,
        ],
      );

      if (!result.rows[0]) {
        throw new DraftInputError('Форма изменена. Откройте /menu и повторите действие.');
      }

      return result.rows[0];
    });
  }

  async rememberPanel(session: AdminSession, messageId: number): Promise<void> {
    // A delayed response cannot replace a newer session's navigation target.
    await this.pool.query(
      `UPDATE admin_sessions SET panel_message_id=$3 WHERE actor_id=$1 AND chat_id=$2 AND revision=$4`,
      [session.actor_id, session.chat_id, messageId, session.revision],
    );
  }

  async remember(userId: number, name: string, username?: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO known_users (user_id,display_name,username) VALUES ($1,$2,$3)
      ON CONFLICT (user_id) DO UPDATE SET display_name=EXCLUDED.display_name,username=EXCLUDED.username
      WHERE known_users.display_name IS DISTINCT FROM EXCLUDED.display_name OR known_users.username IS DISTINCT FROM EXCLUDED.username`,
      [userId, name.slice(0, 256), username || null],
    );
  }

  async people(
    actor: DraftActor,
  ): Promise<{ user_id: string; display_name: string; username: string | null; admin: boolean }[]> {
    return this.transaction(async (client) => {
      await client.query('SELECT id FROM organisations WHERE id=$1 FOR SHARE', [
        actor.organisationId,
      ]);
      await requireAdminSource(client, actor);

      // Only people known within this organisation, not a global directory shared between clubs.
      return (
        await client.query<{
          user_id: string;
          display_name: string;
          username: string | null;
          admin: boolean;
        }>(
          `SELECT u.*,EXISTS(SELECT 1 FROM organisation_admins a WHERE a.user_id=u.user_id AND a.organisation_id=$1) AS admin
        FROM known_users u WHERE u.user_id IN (SELECT actor_id FROM attendance_operations WHERE organisation_id=$1
          UNION SELECT user_id FROM organisation_admins WHERE organisation_id=$1)
        ORDER BY u.display_name LIMIT 50`,
          [actor.organisationId],
        )
      ).rows;
    });
  }
}
