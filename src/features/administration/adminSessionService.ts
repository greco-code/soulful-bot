import { withTransaction } from '../../db/transaction';
import { DraftInputError } from '../../utils/input';
import type { DraftActor } from '../../types/scope';
import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';

import { requireAdminSource } from '../organisations/adminAccess';

import type { DeliveryReview } from '../delivery/deliveryReview';
import type { SetupReview, BindingTarget } from '../organisations/setupReview';

export type AdminFormKind =
  | 'event'
  | 'edit'
  | 'defaults'
  | 'venue'
  | 'admin_add'
  | 'org_create'
  | 'event_search'
  | 'player_add'
  | 'broadcast'
  | 'bind_wizard';

export type AdvancedGroup = 'menu' | 'pricing' | 'limits' | 'delivery';

export interface AdminForm {
  messageIds?: number[];
  setupReview?: SetupReview;
  deliveryReview?: DeliveryReview;
  ai?: {
    request: string;
    messageId?: number;
    connectTarget?: BindingTarget;
    referenceTime?: string;
  };
  autoRegister?: {
    guests?: number;
  };
  advanced?: boolean;
  advancedGroup?: AdvancedGroup;
  dirty?: boolean;
  requireFuture?: boolean;
  pendingSwitch?: { kind: AdminFormKind; values: Record<string, unknown> };
  returnTo?: 'home' | 'settings' | 'venues' | 'admins' | 'orgs' | 'event' | 'events' | 'chats';
  id?: string;
  kind: AdminFormKind;
  field: string | null;
  values: Record<string, unknown>;
  draftId?: string;
  reviewed?: boolean;
}

export interface AdminSession {
  event_list?: EventListPosition | null;
  topic_id?: number;
  input_message_id?: number | null;
  actor_id: string;
  chat_id: string;
  organisation_id: number | null;
  token: string;
  revision: number;
  form: AdminForm | null;
  form_expires_at: Date | null;
  panel_message_id?: number;
  panel_expires_at?: Date;
}

export interface EventListPosition {
  past: boolean;
  page: number;
  search: string;
}

export class AdminSessionService {
  constructor(private readonly pool: Pool) {}

  async load(actorId: number, chatId: number, token?: string, topicId = 0): Promise<AdminSession> {
    if (
      !Number.isSafeInteger(actorId) ||
      actorId < 1 ||
      !Number.isSafeInteger(chatId) ||
      (chatId >= 0 && actorId !== chatId) ||
      !Number.isSafeInteger(topicId) ||
      topicId < 0 ||
      (chatId === actorId && topicId !== 0)
    ) {
      throw new DraftInputError(
        'Меню доступно в личном чате или настроенном чате/теме администраторов.',
      );
    }

    return withTransaction(this.pool, async (client) => {
      let organisationId: number | null = null;

      if (chatId < 0) {
        const destination = (
          await client.query<{ organisation_id: number }>(
            "SELECT organisation_id FROM destinations WHERE chat_id=$1 AND topic_id=$2 AND 'admin'=ANY(purposes)",
            [chatId, topicId],
          )
        ).rows[0];

        if (!destination) {
          throw new DraftInputError('Этот чат/тема не настроены для admin.');
        }

        organisationId = destination.organisation_id;
        await client.query('SELECT id FROM organisations WHERE id=$1 FOR SHARE', [organisationId]);
        await requireAdminSource(client, { actorId, chatId, topicId, organisationId });
      }

      await client.query(
        `INSERT INTO admin_sessions (actor_id,chat_id,token,topic_id,organisation_id) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
        [actorId, chatId, randomBytes(8).toString('hex'), topicId, organisationId],
      );

      const row = (
        await client.query<AdminSession & { panel_expired: boolean; form_expired: boolean }>(
          `SELECT *,panel_expires_at<=CURRENT_TIMESTAMP AS panel_expired,
        form_expires_at<=CURRENT_TIMESTAMP AS form_expired FROM admin_sessions WHERE actor_id=$1 AND chat_id=$2 AND topic_id=$3 FOR UPDATE`,
          [actorId, chatId, topicId],
        )
      ).rows[0];

      if (chatId < 0 && row.organisation_id !== organisationId) {
        if (token !== undefined) {
          throw new DraftInputError('Меню устарело. Откройте /menu.');
        }

        return (
          await client.query<AdminSession>(
            `UPDATE admin_sessions SET organisation_id=$4,form=NULL,form_expires_at=NULL,
          panel_message_id=NULL,input_message_id=NULL,event_list=NULL,token=$5,
          revision=revision+1,panel_expires_at=CURRENT_TIMESTAMP+INTERVAL '1 hour'
          WHERE actor_id=$1 AND chat_id=$2 AND topic_id=$3 RETURNING *`,
            [actorId, chatId, topicId, organisationId, randomBytes(8).toString('hex')],
          )
        ).rows[0];
      }

      if (token !== undefined && (row.token !== token || row.panel_expired)) {
        throw new DraftInputError('Меню устарело. Откройте /menu.');
      }

      if (row.form_expired) {
        await client.query(
          'UPDATE admin_sessions SET form=NULL,form_expires_at=NULL,input_message_id=NULL,revision=revision+1 WHERE actor_id=$1 AND chat_id=$2 AND topic_id=$3',
          [actorId, chatId, topicId],
        );
        row.input_message_id = null;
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
    return withTransaction(this.pool, async (client) => {
      const organisationId =
        patch.organisationId === undefined ? session.organisation_id : patch.organisationId;

      if (Number(session.chat_id) < 0 && organisationId !== session.organisation_id) {
        throw new DraftInputError('Смена организации доступна только в личном чате.');
      }

      if (organisationId !== null) {
        await client.query('SELECT id FROM organisations WHERE id=$1 FOR SHARE', [organisationId]);
        await requireAdminSource(client, {
          actorId: Number(session.actor_id),
          chatId: Number(session.chat_id),
          topicId: session.topic_id ?? 0,
          organisationId,
          privateChat: Number(session.chat_id) > 0,
        });
      }

      const switched =
        patch.organisationId !== undefined && patch.organisationId !== session.organisation_id;
      const proposed = switched ? null : patch.form === undefined ? session.form : patch.form;

      // Menu navigation/edits invalidate conversational confirmation until a new AI message is reviewed.
      const form = proposed?.ai
        ? {
            ...proposed,
            ai: {
              request: proposed.ai.request,
              ...(proposed.ai.referenceTime ? { referenceTime: proposed.ai.referenceTime } : {}),
              ...(proposed.ai.connectTarget ? { connectTarget: proposed.ai.connectTarget } : {}),
            },
          }
        : proposed;

      const result = await client.query<AdminSession>(
        `UPDATE admin_sessions SET organisation_id=$3,form=$4,
        form_expires_at=CASE WHEN $4::JSONB IS NULL THEN NULL WHEN $5::BOOLEAN THEN CURRENT_TIMESTAMP+INTERVAL '1 hour' ELSE form_expires_at END,
        token=$6,revision=revision+1,panel_expires_at=CURRENT_TIMESTAMP+INTERVAL '1 hour',event_list=$8,input_message_id=NULL
        WHERE actor_id=$1 AND chat_id=$2 AND revision=$7 AND topic_id=$9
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
          session.topic_id ?? 0,
        ],
      );

      if (!result.rows[0]) {
        throw new DraftInputError('Форма изменена. Откройте /menu и повторите действие.');
      }

      return result.rows[0];
    });
  }

  async rememberPanel(
    session: AdminSession,
    messageId: number,
    messageIds?: number[],
  ): Promise<void> {
    // A delayed response cannot replace a newer session's navigation target.
    await this.pool.query(
      `UPDATE admin_sessions SET panel_message_id=$3,form=CASE WHEN form IS NOT NULL AND $6::BIGINT[] IS NOT NULL THEN jsonb_set(form,'{messageIds}',to_jsonb($6::BIGINT[])) ELSE form END WHERE actor_id=$1 AND chat_id=$2 AND revision=$4 AND topic_id=$5`,
      [
        session.actor_id,
        session.chat_id,
        messageId,
        session.revision,
        session.topic_id ?? 0,
        messageIds ?? null,
      ],
    );
  }

  async rememberPrompt(session: AdminSession, messageId: number): Promise<void> {
    await this.pool.query(
      `UPDATE admin_sessions SET input_message_id=$3 WHERE actor_id=$1 AND chat_id=$2 AND revision=$4 AND topic_id=$5`,
      [session.actor_id, session.chat_id, messageId, session.revision, session.topic_id ?? 0],
    );
  }

  async rememberAiMessage(session: AdminSession, messageId: number): Promise<void> {
    await this.pool.query(
      `UPDATE admin_sessions SET form=jsonb_set(form,'{ai,messageId}',to_jsonb($3::INTEGER))
      WHERE actor_id=$1 AND chat_id=$2 AND revision=$4 AND topic_id=$5 AND form->'ai' IS NOT NULL`,
      [session.actor_id, session.chat_id, messageId, session.revision, session.topic_id ?? 0],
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
    return withTransaction(this.pool, async (client) => {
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
