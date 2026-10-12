import type { DraftActor } from '../../types/scope';
import { DraftInputError, keys, object } from '../../utils/input';
import AbortController from 'abort-controller';
import { GrammyError } from 'grammy';
import type { Api } from 'grammy';
import type { Pool, PoolClient } from 'pg';

import { requireAdminSource } from '../organisations/adminAccess';

import { wakeDeliveries } from './deliveryWake';
import { logger } from '../../utils/logger';
import { requireReviewRevision, type ReviewRevision } from './deliveryReview';

export const pinKinds = ['registration', 'announcement'] as const;

export type PinKind = (typeof pinKinds)[number];

export type PinSettings = Partial<Record<PinKind, boolean>>;

export type PinApi = Pick<Api, 'getMe' | 'getChat' | 'getChatMember' | 'pinChatMessage'>;

export function parsePins(input: unknown): Partial<Record<PinKind, boolean | null>> {
  const data = object(input);

  keys(data, [...pinKinds]);
  const result: Partial<Record<PinKind, boolean | null>> = {};

  for (const kind of pinKinds) {
    if (data[kind] !== undefined) {
      if (typeof data[kind] !== 'boolean' && data[kind] !== null) {
        throw new DraftInputError('Закрепление: true, false или null для наследования.');
      }

      result[kind] = data[kind];
    }
  }

  return result;
}

export function hasPinApi(api: Partial<PinApi>): api is PinApi {
  return (
    typeof api.getMe === 'function' &&
    typeof api.getChat === 'function' &&
    typeof api.getChatMember === 'function' &&
    typeof api.pinChatMessage === 'function'
  );
}

export async function pinConfiguration(db: PoolClient, org: number, eventId?: number) {
  const defaults = (
    await db.query<{ pin_settings: PinSettings }>(
      'SELECT pin_settings FROM organisations WHERE id=$1',
      [org],
    )
  ).rows[0].pin_settings;

  const overrides =
    eventId === undefined
      ? {}
      : (
          await db.query<{ pin_settings: PinSettings }>(
            'SELECT pin_settings FROM events WHERE id=$1 AND organisation_id=$2',
            [eventId, org],
          )
        ).rows[0].pin_settings;

  return {
    defaults,
    overrides,
    effective: { registration: false, announcement: false, ...defaults, ...overrides },
  };
}

export async function queuePin(
  db: PoolClient,
  org: number,
  eventId: number,
  publicationId: string,
): Promise<void> {
  const config = await pinConfiguration(db, org, eventId);

  await db.query(
    `UPDATE event_publications SET pin_state='pending' WHERE id=$1 AND state='sent'
    AND pin_state IS NULL AND ((kind='registration' AND $2) OR (kind='announcement' AND $3))`,
    [publicationId, config.effective.registration, config.effective.announcement],
  );
}

export class PinService {
  constructor(private readonly pool: Pool) {}

  async configure(
    actor: DraftActor,
    eventId: number | null,
    input?: unknown,
    expected?: ReviewRevision,
  ) {
    const patch = input === undefined ? undefined : parsePins(input);
    const db = await this.pool.connect();

    try {
      await db.query('BEGIN');

      const organisation = await db.query<{ settings_revision: number }>(
        'SELECT settings_revision FROM organisations WHERE id=$1 FOR UPDATE',
        [actor.organisationId],
      );

      await requireAdminSource(db, actor);

      let eventRevision: number | null = null;

      if (eventId !== null) {
        const event = await db.query<{ revision: number }>(
          'SELECT revision FROM events WHERE id=$1 AND organisation_id=$2 FOR UPDATE',
          [eventId, actor.organisationId],
        );

        if (!event.rowCount) {
          throw new DraftInputError('Событие недоступно.');
        }

        eventRevision = event.rows[0].revision;
      }

      requireReviewRevision(expected, organisation.rows[0].settings_revision, eventRevision);

      const config = await pinConfiguration(db, actor.organisationId, eventId ?? undefined);

      if (patch !== undefined) {
        const next = { ...(eventId === null ? config.defaults : config.overrides) };

        for (const kind of pinKinds) {
          if (patch[kind] === null) {
            delete next[kind];
          } else if (patch[kind] !== undefined) {
            next[kind] = patch[kind];
          }
        }

        await db.query(
          eventId === null
            ? 'UPDATE organisations SET pin_settings=$1,settings_revision=settings_revision+1 WHERE id=$2'
            : 'UPDATE events SET pin_settings=$1,revision=revision+1 WHERE id=$3 AND organisation_id=$2',
          [next, actor.organisationId, ...(eventId === null ? [] : [eventId])],
        );

        const pending = await db.query<{ id: string; event_id: number; kind: PinKind }>(
          `SELECT id,event_id,kind FROM event_publications WHERE organisation_id=$1
          AND ($2::INTEGER IS NULL OR event_id=$2) AND pin_state IN ('pending','failed')`,
          [actor.organisationId, eventId],
        );

        for (const row of pending.rows) {
          if (
            !(await pinConfiguration(db, actor.organisationId, row.event_id)).effective[row.kind]
          ) {
            await db.query(
              "UPDATE event_publications SET pin_state='cancelled',pin_retry_at=NULL WHERE id=$1",
              [row.id],
            );
          }
        }
      }

      const result = await pinConfiguration(db, actor.organisationId, eventId ?? undefined);

      await db.query('COMMIT');

      if (patch !== undefined) {
        wakeDeliveries();
      }

      return result;
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    } finally {
      db.release();
    }
  }

  async recover(api: PinApi, eventId?: number): Promise<void> {
    const pending = await this.pool.query<{
      id: string;
      event_id: number;
      organisation_id: number;
    }>(
      `SELECT p.id,p.event_id,p.organisation_id FROM event_publications p
      LEFT JOIN telegram_chat_limits l ON l.chat_id=p.chat_id WHERE pin_state='pending' AND pin_attempts<5
      AND ($1::INTEGER IS NULL OR event_id=$1) AND (pin_retry_at IS NULL OR pin_retry_at<=CURRENT_TIMESTAMP)
      AND (l.retry_at IS NULL OR l.retry_at<=CURRENT_TIMESTAMP) ORDER BY p.id`,
      [eventId ?? null],
    );

    for (const row of pending.rows) {
      const db = await this.pool.connect();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);

      try {
        await db.query('BEGIN');
        await db.query('SELECT id FROM organisations WHERE id=$1 FOR SHARE', [row.organisation_id]);

        const event = (
          await db.query<{ registration_deleted: boolean }>(
            'SELECT registration_deleted FROM events WHERE id=$1 AND organisation_id=$2 FOR UPDATE',
            [row.event_id, row.organisation_id],
          )
        ).rows[0];

        const pin = (
          await db.query<{
            chat_id: string;
            topic_id: number;
            message_id: string;
            destination_id: number;
            kind: PinKind;
            pin_state: string;
            pin_attempts: number;
            ready: boolean;
          }>(
            `SELECT *, (pin_retry_at IS NULL OR pin_retry_at<=CURRENT_TIMESTAMP) AND NOT EXISTS
          (SELECT 1 FROM telegram_chat_limits l WHERE l.chat_id=event_publications.chat_id AND retry_at>CURRENT_TIMESTAMP) AS ready
          FROM event_publications WHERE id=$1 FOR UPDATE`,
            [row.id],
          )
        ).rows[0];

        if (!event || pin.pin_state !== 'pending' || !pin.ready || pin.pin_attempts >= 5) {
          await db.query('COMMIT');

          continue;
        }

        if (
          (pin.kind === 'registration' && event.registration_deleted) ||
          !(await pinConfiguration(db, row.organisation_id, row.event_id)).effective[pin.kind]
        ) {
          await db.query(
            "UPDATE event_publications SET pin_state='cancelled',pin_retry_at=NULL WHERE id=$1",
            [row.id],
          );
          await db.query('COMMIT');

          continue;
        }

        const destination = await db.query(
          `SELECT id FROM destinations WHERE id=$1 AND organisation_id=$2 AND chat_id=$3 AND topic_id=$4 AND $5=ANY(purposes) FOR SHARE`,
          [
            pin.destination_id,
            row.organisation_id,
            pin.chat_id,
            pin.topic_id,
            pin.kind === 'registration' ? 'registrations' : 'announcements',
          ],
        );
        let failure: string | undefined;
        let retryAfter: number | undefined;

        if (!destination.rowCount) {
          failure = 'destination_changed';
        } else {
          try {
            const chat = await api.getChat(pin.chat_id, controller.signal);
            const bot = await api.getMe(controller.signal);
            const member = await api.getChatMember(pin.chat_id, bot.id, controller.signal);

            const permitted =
              member.status === 'creator' ||
              (member.status === 'administrator' &&
                (chat.type === 'channel' ? member.can_edit_messages : member.can_pin_messages));

            if (!permitted) {
              failure = 'pin_permission_missing';
            } else {
              await api.pinChatMessage(
                pin.chat_id,
                Number(pin.message_id),
                { disable_notification: true },
                controller.signal,
              );
            }
          } catch (error) {
            failure =
              error instanceof GrammyError ? `telegram_${error.error_code}` : 'pin_network_error';
            retryAfter =
              error instanceof GrammyError && error.error_code === 429
                ? Math.max(1, error.parameters.retry_after ?? 1)
                : !(error instanceof GrammyError) || error.error_code >= 500
                  ? 2 ** (pin.pin_attempts + 1)
                  : undefined;
            logger.warn('Message pin failed; published post is retained', {
              error,
              operation: 'message_pin',
              organisationId: row.organisation_id,
              eventId: row.event_id,
              publicationId: row.id,
              retryable: retryAfter !== undefined && pin.pin_attempts < 4,
              retryAfter,
            });

            if (error instanceof GrammyError && error.error_code === 429) {
              await db.query(
                `INSERT INTO telegram_chat_limits(chat_id,retry_at) VALUES ($1,CURRENT_TIMESTAMP+$2*INTERVAL '1 second')
                ON CONFLICT(chat_id) DO UPDATE SET retry_at=GREATEST(telegram_chat_limits.retry_at,EXCLUDED.retry_at)`,
                [pin.chat_id, retryAfter],
              );
            }
          }
        }

        if (failure === 'destination_changed' || failure === 'pin_permission_missing') {
          logger.warn('Message pin rejected; fix permissions or destination before retrying', {
            operation: 'message_pin',
            organisationId: row.organisation_id,
            eventId: row.event_id,
            publicationId: row.id,
            errorCode: failure,
            retryable: false,
          });
        }

        await db.query(
          `UPDATE event_publications SET pin_state=$2,pin_error_code=$3,pin_attempts=pin_attempts+1,
          pin_retry_at=CASE WHEN $4::INTEGER IS NULL THEN NULL ELSE CURRENT_TIMESTAMP+$4*INTERVAL '1 second' END WHERE id=$1`,
          [
            row.id,
            !failure
              ? 'pinned'
              : retryAfter !== undefined && pin.pin_attempts < 4
                ? 'pending'
                : 'failed',
            failure ?? null,
            retryAfter ?? null,
          ],
        );
        await db.query('COMMIT');
      } catch (error) {
        await db.query('ROLLBACK');
        throw error;
      } finally {
        clearTimeout(timer);
        db.release();
      }
    }
  }

  async nextRetry(): Promise<Date | null> {
    return (
      await this.pool.query<{
        retry_at: Date | null;
      }>(`SELECT MIN(GREATEST(COALESCE(pin_retry_at,CURRENT_TIMESTAMP),COALESCE(l.retry_at,CURRENT_TIMESTAMP))) AS retry_at
      FROM event_publications p LEFT JOIN telegram_chat_limits l ON l.chat_id=p.chat_id WHERE pin_state='pending' AND pin_attempts<5`)
    ).rows[0].retry_at;
  }
}
