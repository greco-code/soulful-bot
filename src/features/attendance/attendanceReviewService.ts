import { withTransaction } from '../../db/transaction';
import type { DraftActor } from '../../types/scope';
import { DraftInputError, positiveId } from '../../utils/input';
import type { Pool, PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';

import type { AttendanceAction } from './attendanceService';
import { requireAdminSource } from '../organisations/adminAccess';
import { resolveRepliedEventId, type ReplyMessageRef } from '../events/replyEventResolver';
import { matchAttendeeByName } from '../events/russianNames';

export interface AttendanceActor extends DraftActor {
  adminSource: boolean;
}

export interface AttendanceEvent {
  id: number;
  revision: number;
  venue: string | null;
  starts_at: Date | null;
  ends_at: Date | null;
  chat_id: string;
  topic_id: number;
  message_id: number;
}

export interface AttendanceReview {
  id: string;
  request: string;
  message_id: string | null;
  event_id: number | null;
  event_revision: number | null;
  action: AttendanceAction | null;
  target_id: number | null;
}

export interface StoredAttendanceReview extends AttendanceReview {
  actor_id: string;
  organisation_id: number;
  chat_id: string;
  topic_id: number;
  admin_source: boolean;
}

export async function requireAttendanceSource(
  client: PoolClient,
  actor: AttendanceActor,
): Promise<void> {
  positiveId(String(actor.actorId));
  positiveId(String(actor.organisationId));
  await client.query('SELECT id FROM organisations WHERE id=$1 FOR SHARE', [actor.organisationId]);

  if (actor.adminSource) {
    await requireAdminSource(client, actor, false, true);
  } else {
    if (
      actor.privateChat ||
      actor.chatId >= 0 ||
      !(
        await client.query(
          "SELECT id FROM destinations WHERE organisation_id=$1 AND chat_id=$2 AND topic_id=$3 AND 'registrations'=ANY(purposes) FOR SHARE",
          [actor.organisationId, actor.chatId, actor.topicId],
        )
      ).rowCount
    ) {
      throw new DraftInputError('Запись доступна только в настроенном чате/теме регистрации.');
    }
  }
}

export class AttendanceReviewService {
  constructor(private readonly pool: Pool) {}

  private async authorised<T>(
    actor: AttendanceActor,
    work: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    return withTransaction(this.pool, async (client) => {
      await requireAttendanceSource(client, actor);

      const result = await work(client);

      return result;
    });
  }

  async resolveReplyEvent(actor: AttendanceActor, reply: ReplyMessageRef): Promise<number | null> {
    return this.authorised(actor, async (client) =>
      resolveRepliedEventId(
        client,
        {
          organisationId: actor.organisationId,
          chatId: actor.chatId,
          topicId: actor.topicId,
          restrictToChat: !actor.adminSource,
        },
        reply,
      ),
    );
  }

  async events(
    actor: AttendanceActor,
    replyMessageId?: number,
    eventId?: number,
  ): Promise<AttendanceEvent[]> {
    return this.authorised(
      actor,
      async (client) =>
        (
          await client.query<AttendanceEvent>(
            `SELECT id,revision,snapshot->'snapshot'->'venue'->>'name' AS venue,starts_at,ends_at,chat_id,topic_id,message_id
       FROM events WHERE organisation_id=$1 AND message_id IS NOT NULL AND NOT registration_deleted
       AND ($4::BOOLEAN OR (chat_id=$2 AND topic_id=$3))
       AND (COALESCE(ends_at, starts_at) IS NULL OR COALESCE(ends_at, starts_at) > CURRENT_TIMESTAMP OR id=$6 OR (chat_id=$2 AND topic_id=$3 AND message_id=$5))
       ORDER BY (id=$6) DESC NULLS LAST,(chat_id=$2 AND topic_id=$3 AND message_id=$5) DESC NULLS LAST,starts_at NULLS LAST,id DESC LIMIT 10`,
            [
              actor.organisationId,
              actor.chatId,
              actor.topicId,
              actor.adminSource,
              replyMessageId ?? null,
              eventId ?? null,
            ],
          )
        ).rows,
    );
  }

  async get(actor: AttendanceActor): Promise<AttendanceReview | undefined> {
    return this.authorised(
      actor,
      async (client) =>
        (
          await client.query<AttendanceReview>(
            'SELECT * FROM attendance_reviews WHERE actor_id=$1 AND chat_id=$2 AND topic_id=$3 AND organisation_id=$4 AND expires_at>CURRENT_TIMESTAMP',
            [actor.actorId, actor.chatId, actor.topicId, actor.organisationId],
          )
        ).rows[0],
    );
  }

  async lookup(
    id: string,
    chatId: number,
    topicId: number,
  ): Promise<StoredAttendanceReview | undefined> {
    if (!/^[a-f0-9-]{36}$/.test(id)) {
      return undefined;
    }

    const result = await this.pool.query<StoredAttendanceReview>(
      'SELECT * FROM attendance_reviews WHERE id=$1 AND chat_id=$2 AND topic_id=$3 AND expires_at>CURRENT_TIMESTAMP',
      [id, chatId, topicId],
    );

    return result.rows[0];
  }

  async prepare(
    actor: AttendanceActor,
    request: string,
    eventId?: number,
    action?: AttendanceAction,
    expectedRevision?: number,
  ): Promise<AttendanceReview> {
    return this.authorised(actor, async (client) => {
      if (!request.trim() || request.length > 3000) {
        throw new DraftInputError('Запрос слишком длинный. Начните новый короткий запрос.');
      }

      let event: AttendanceEvent | undefined;
      let targetId: number | null = null;

      if (eventId && action) {
        if (!actor.adminSource && action.kind.startsWith('manual_')) {
          throw new DraftInputError('Нет доступа.');
        }

        event = (
          await client.query<AttendanceEvent>(
            `SELECT id,revision,chat_id,topic_id,message_id FROM events WHERE id=$1 AND organisation_id=$2
           AND ($5::BOOLEAN OR (chat_id=$3 AND topic_id=$4)) AND message_id IS NOT NULL AND NOT registration_deleted FOR SHARE`,
            [eventId, actor.organisationId, actor.chatId, actor.topicId, actor.adminSource],
          )
        ).rows[0];

        if (!event) {
          throw new DraftInputError('Регистрация события недоступна.');
        }

        if (expectedRevision !== undefined && event.revision !== expectedRevision) {
          throw new DraftInputError('Событие изменилось. Уточните актуальное событие.');
        }

        if (['unregister', 'add_guest', 'remove_guest', 'manual_remove'].includes(action.kind)) {
          let targets: { id: number; name: string }[];

          if (action.kind === 'manual_remove') {
            const rawRows = (
              await client.query<{
                id: number;
                name: string;
                user_id: string | null;
                guest_of_user_id: string | null;
                profile_nickname: string | null;
                known_display_name: string | null;
                known_username: string | null;
              }>(
                `SELECT a.id, a.name, a.user_id, a.guest_of_user_id,
                        pp.nickname AS profile_nickname,
                        ku.display_name AS known_display_name,
                        ku.username AS known_username
                 FROM attendees a
                 LEFT JOIN player_profiles pp ON pp.user_id = a.user_id
                 LEFT JOIN known_users ku ON ku.user_id = a.user_id
                 WHERE a.event_id=$1
                 ORDER BY a.id DESC`,
                [eventId],
              )
            ).rows;

            const allRows = rawRows.map((row) => ({
              id: row.id,
              name: row.name,
              user_id: row.user_id,
              guest_of_user_id: row.guest_of_user_id,
              aliases: [
                row.profile_nickname,
                row.known_display_name,
                row.known_username,
                row.known_username ? `@${row.known_username}` : null,
              ].filter((entry): entry is string => Boolean(entry)),
            }));

            targets = matchAttendeeByName(allRows, action.name);
          } else {
            targets = (
              await client.query<{ id: number; name: string }>(
                `SELECT id, name FROM attendees WHERE event_id=$1 AND
               (CASE WHEN $2='remove_guest' THEN guest_of_user_id=$3 ELSE user_id=$3 END)
               ORDER BY id DESC`,
                [eventId, action.kind, actor.actorId],
              )
            ).rows;
          }

          if (!targets.length || (action.kind === 'manual_remove' && targets.length !== 1)) {
            throw new DraftInputError(
              'Участник/гость не найден или имя неоднозначно. Уточните имя и событие.',
            );
          }

          if (action.kind === 'manual_remove') {
            action = { ...action, name: targets[0].name };
          }

          targetId = targets[0].id;
        }
      }

      const id = randomUUID();

      const result = await client.query<AttendanceReview>(
        `INSERT INTO attendance_reviews(id,organisation_id,actor_id,chat_id,topic_id,admin_source,request,event_id,event_revision,action,target_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT(actor_id,chat_id,topic_id) DO UPDATE SET id=EXCLUDED.id,organisation_id=EXCLUDED.organisation_id,admin_source=EXCLUDED.admin_source,
         request=EXCLUDED.request,event_id=EXCLUDED.event_id,event_revision=EXCLUDED.event_revision,action=EXCLUDED.action,target_id=EXCLUDED.target_id,
         message_id=NULL,expires_at=CURRENT_TIMESTAMP+INTERVAL '15 minutes' RETURNING *`,
        [
          id,
          actor.organisationId,
          actor.actorId,
          actor.chatId,
          actor.topicId,
          actor.adminSource,
          request,
          event?.id ?? null,
          event?.revision ?? null,
          action ?? null,
          targetId,
        ],
      );

      return result.rows[0];
    });
  }

  async message(actor: AttendanceActor, id: string, messageId: number): Promise<void> {
    await this.authorised(actor, async (client) => {
      await client.query(
        'UPDATE attendance_reviews SET message_id=$2 WHERE id=$1 AND actor_id=$3 AND chat_id=$4 AND topic_id=$5',
        [id, messageId, actor.actorId, actor.chatId, actor.topicId],
      );
    });
  }

  async cancel(actor: AttendanceActor, id: string): Promise<void> {
    await this.authorised(actor, async (client) => {
      await client.query(
        'DELETE FROM attendance_reviews WHERE id=$1 AND actor_id=$2 AND chat_id=$3 AND topic_id=$4',
        [id, actor.actorId, actor.chatId, actor.topicId],
      );
    });
  }
}
