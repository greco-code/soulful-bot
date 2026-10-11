import AbortController from 'abort-controller';
import { requireReviewRevision, type ReviewRevision } from './deliveryReview';
import { PinService, queuePin, hasPinApi } from './pinService';
import type { PinApi } from './pinService';
import { personalSource, requireAdminSource } from './adminAccess';
import { logger } from '../utils/logger';
import { notificationConfiguration, notificationPolicy } from './notificationSettings';
import { wakeDeliveries } from './deliveryWake';
import type { Api } from 'grammy';
import type { Pool, PoolClient } from 'pg';
import type { Destination } from './organisationService';
import type { DraftActor } from './eventDraftService';
import { DraftInputError, integer, text } from './eventDraftValues';
import { classifySendError, registrationKeyboard, registrationLink } from './publicationValues';

export interface Publication {
  id: string;
  event_id: number;
  organisation_id: number;
  destination_id: number;
  destination_name: string;
  chat_id: string;
  topic_id: number;
  kind: 'registration' | 'announcement' | 'minimum_reached' | 'below_minimum';
  body: string;
  include_link: boolean;
  state: 'pending' | 'sending' | 'sent' | 'failed' | 'uncertain' | 'cancelled';
  message_id: string | null;
  error_code: string | null;
  retry_at: Date | null;
  pin_state?: 'pending' | 'pinned' | 'failed' | 'cancelled' | null;
  pin_error_code?: string | null;
}

interface PublicationEvent {
  revision: number;
  id: number;
  chat_id: string;
  topic_id: number;
  message_id: string | null;
  creation_key: string | null;
  registration_deleted: boolean;
  roster_dirty: boolean;
  roster_attempts: number;
}

export interface PublicationStatus {
  eventId: number;
  deleted: boolean;
  roster?: 'current' | 'pending' | 'failed';
  destinations: Publication[];
}

export async function queuePublications(
  client: PoolClient,
  org: number,
  eventId: number,
  registration: Destination,
  body: string,
  announcements: Destination[] = [],
  announcementBody = '',
  includeLink = false,
): Promise<void> {
  for (const [kind, destinations, content] of [
    ['registration', [registration], body],
    ['announcement', announcements, announcementBody],
  ] as const) {
    for (const destination of destinations) {
      await client.query(
        `INSERT INTO event_publications
        (organisation_id, event_id, destination_id, destination_name, chat_id, topic_id, kind, body, include_link)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          org,
          eventId,
          destination.id,
          `${destination.chat_title ? `${destination.chat_title} — ` : ''}${destination.name}`,
          destination.chat_id,
          destination.topic_id,
          kind,
          content,
          kind === 'announcement' && includeLink,
        ],
      );
    }
  }
}

export class PublicationService {
  constructor(private readonly pool: Pool) {}

  private async authorised<T>(
    actor: DraftActor | { organisationId: number },
    eventId: number | null,
    work: (
      client: PoolClient,
      event: PublicationEvent | undefined,
      source: Destination | undefined,
    ) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');
      await client.query('SELECT id FROM organisations WHERE id = $1 FOR SHARE', [
        actor.organisationId,
      ]);

      const role =
        'actorId' in actor
          ? await client.query(
              `SELECT 1 WHERE EXISTS (SELECT 1 FROM app_admins WHERE user_id = $1)
        OR EXISTS (SELECT 1 FROM organisation_admins WHERE organisation_id = $2 AND user_id = $1)`,
              [actor.actorId, actor.organisationId],
            )
          : { rowCount: 1 };

      const source =
        'actorId' in actor
          ? (
              await client.query<Destination>(
                `SELECT * FROM destinations WHERE organisation_id=$1 AND chat_id=$2 AND topic_id=$3 FOR SHARE`,
                [actor.organisationId, actor.chatId, actor.topicId],
              )
            ).rows[0]
          : undefined;

      const event =
        eventId === null
          ? undefined
          : (
              await client.query<PublicationEvent>(
                'SELECT * FROM events WHERE id=$1 AND organisation_id=$2 FOR UPDATE',
                [eventId, actor.organisationId],
              )
            ).rows[0];

      const legacySource =
        'actorId' in actor &&
        source?.purposes.includes('registrations') &&
        (eventId === null ||
          (event?.creation_key &&
            event.chat_id === String(actor.chatId) &&
            event.topic_id === actor.topicId));

      if (
        !role.rowCount ||
        ('actorId' in actor && !source && !personalSource(actor)) ||
        (eventId !== null && !event) ||
        ('actorId' in actor &&
          !personalSource(actor) &&
          !source?.purposes.includes('admin') &&
          !legacySource)
      ) {
        throw new DraftInputError(
          'Событие недоступно или нет прав администратора в этом чате/теме.',
        );
      }

      if ('actorId' in actor && actor.privateChat === true) {
        await requireAdminSource(client, actor);
      }

      const result = await work(client, event, source);

      await client.query('COMMIT');

      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async createLegacy(
    actor: DraftActor,
    description: string,
    maximum: number,
    requestKey: string,
  ): Promise<number> {
    description = text(description, 'description', 2500);
    integer(maximum, 'max');
    text(requestKey, 'requestKey', 128);

    return this.authorised(actor, null, async (client, _event, source) => {
      if (!source?.purposes.includes('registrations')) {
        throw new DraftInputError('Этот чат/тема не настроены для регистрации.');
      }

      // Serialise the Telegram update key across independent handler/process instances.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `legacy:${actor.organisationId}:${requestKey}`,
      ]);

      const previous = (
        await client.query<{
          id: number;
          description: string;
          max_attendees: number;
          chat_id: string;
          topic_id: number;
        }>('SELECT * FROM events WHERE organisation_id=$1 AND creation_key=$2', [
          actor.organisationId,
          requestKey,
        ])
      ).rows[0];

      if (previous) {
        if (
          previous.description !== description ||
          previous.max_attendees !== maximum ||
          previous.chat_id !== String(actor.chatId) ||
          previous.topic_id !== actor.topicId
        ) {
          throw new DraftInputError('Ключ команды уже использован.');
        }

        return previous.id;
      }

      const event = (
        await client.query<{ id: number }>(
          `INSERT INTO events (organisation_id, chat_id, topic_id, description, max_attendees, creation_key)
        VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
          [actor.organisationId, actor.chatId, actor.topicId, description, maximum, requestKey],
        )
      ).rows[0];

      await queuePublications(client, actor.organisationId, event.id, source, description);

      return event.id;
    });
  }

  async status(actor: DraftActor, eventId: number): Promise<PublicationStatus> {
    return this.readStatus(actor, eventId);
  }

  private async readStatus(
    actor: DraftActor | { organisationId: number },
    eventId: number,
  ): Promise<PublicationStatus> {
    return this.authorised(actor, eventId, async (client, event) => ({
      eventId,
      deleted: event!.registration_deleted,
      roster: event!.roster_dirty
        ? event!.roster_attempts >= 5
          ? 'failed'
          : 'pending'
        : 'current',
      destinations: (
        await client.query<Publication>(
          "SELECT * FROM event_publications WHERE event_id=$1 AND organisation_id=$2 ORDER BY CASE kind WHEN 'registration' THEN 0 ELSE 1 END, id",
          [eventId, actor.organisationId],
        )
      ).rows,
    }));
  }

  private async claim(
    actor: DraftActor | { organisationId: number },
    eventId: number,
    publicationId: string,
    api: Pick<Api, 'getChat'>,
  ): Promise<{ publication: Publication; body: string } | null> {
    return this.authorised(actor, eventId, async (client, event) => {
      const publication = (
        await client.query<Publication>(
          'SELECT * FROM event_publications WHERE id=$1 AND event_id=$2 AND organisation_id=$3 FOR UPDATE',
          [publicationId, eventId, actor.organisationId],
        )
      ).rows[0];

      if (
        !publication ||
        !['pending', 'failed'].includes(publication.state) ||
        event!.registration_deleted ||
        (publication.retry_at && publication.retry_at.getTime() > Date.now())
      ) {
        return null;
      }

      if (publication.kind !== 'registration' && !event!.message_id) {
        return null;
      }

      if (
        !('actorId' in actor) &&
        publication.state === 'failed' &&
        publication.error_code !== 'telegram_429'
      ) {
        return null;
      }

      const cooldown = await client.query(
        'SELECT 1 FROM telegram_chat_limits WHERE chat_id=$1 AND retry_at>CURRENT_TIMESTAMP',
        [publication.chat_id],
      );

      if (cooldown.rowCount) {
        return null;
      }

      if (publication.kind !== 'registration') {
        const config = await notificationConfiguration(client, actor.organisationId, eventId);
        const policy = notificationPolicy(config.defaults, config.overrides, publication.kind);

        if (
          !policy.enabled ||
          (policy.destinationIds && !policy.destinationIds.includes(publication.destination_id))
        ) {
          await client.query(
            "UPDATE event_publications SET state='cancelled', retry_at=NULL WHERE id=$1",
            [publication.id],
          );

          return null;
        }
      }

      const destination = await client.query(
        `SELECT 1 FROM destinations WHERE id=$1 AND organisation_id=$2 AND chat_id=$3 AND topic_id=$4 AND $5 = ANY(purposes) AND ($6 OR is_private) FOR SHARE`,
        [
          publication.destination_id,
          actor.organisationId,
          publication.chat_id,
          publication.topic_id,
          publication.kind === 'registration'
            ? 'registrations'
            : publication.kind === 'announcement'
              ? 'announcements'
              : 'notifications',
          publication.kind === 'registration' || publication.kind === 'announcement',
        ],
      );

      if (!destination.rowCount) {
        await client.query(
          "UPDATE event_publications SET state='failed', error_code='destination_changed', updated_at=CURRENT_TIMESTAMP WHERE id=$1",
          [publication.id],
        );

        return null;
      }

      if (publication.kind === 'minimum_reached' || publication.kind === 'below_minimum') {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15000);
        let code: string | undefined;
        let retryAfter: number | null = null;

        try {
          const chat = await api.getChat(publication.chat_id, controller.signal);

          if (
            chat.type !== 'private' &&
            (('username' in chat && chat.username) ||
              ('active_usernames' in chat && chat.active_usernames?.length))
          ) {
            code = 'destination_not_private';
          }
        } catch (error) {
          const failure = classifySendError(error);

          code = failure.code === 'telegram_429' ? failure.code : 'visibility_check_failed';
          retryAfter = failure.code === 'telegram_429' ? Math.max(1, failure.retryAfter) : null;
          logger.warn('Private alert visibility check failed; no message was sent', {
            error,
            operation: 'alert_visibility',
            publicationId,
            eventId,
            organisationId: actor.organisationId,
            retryable: retryAfter !== null,
            retryAfter,
          });
        } finally {
          clearTimeout(timer);
        }

        if (code) {
          await client.query(
            "UPDATE event_publications SET state='failed',error_code=$2,retry_at=CASE WHEN $3::INTEGER IS NULL THEN NULL ELSE CURRENT_TIMESTAMP+$3*INTERVAL '1 second' END,updated_at=CURRENT_TIMESTAMP WHERE id=$1",
            [publication.id, code, retryAfter],
          );

          if (retryAfter !== null) {
            await client.query(
              `INSERT INTO telegram_chat_limits(chat_id,retry_at) VALUES ($1,CURRENT_TIMESTAMP+$2*INTERVAL '1 second')
              ON CONFLICT(chat_id) DO UPDATE SET retry_at=GREATEST(telegram_chat_limits.retry_at,EXCLUDED.retry_at)`,
              [publication.chat_id, retryAfter],
            );
          }

          return null;
        }
      }

      let body = publication.body;

      if (publication.include_link) {
        const link = registrationLink(event!.chat_id, event!.topic_id, Number(event!.message_id));

        if (!link) {
          await client.query(
            "UPDATE event_publications SET state='failed', error_code='link_unavailable', updated_at=CURRENT_TIMESTAMP WHERE id=$1",
            [publication.id],
          );

          return null;
        }

        body += `\n\n${link}`;
      }

      await client.query(
        "UPDATE event_publications SET state='sending', error_code=NULL, retry_at=NULL, updated_at=CURRENT_TIMESTAMP WHERE id=$1",
        [publication.id],
      );

      return { publication, body };
    });
  }

  async publish(
    actor: DraftActor,
    eventId: number,
    api: Pick<Api, 'sendMessage' | 'getChat'> & Partial<PinApi>,
    expected?: ReviewRevision,
  ): Promise<PublicationStatus> {
    try {
      await this.authorised(actor, eventId, async (client, event) => {
        if (expected) {
          const org = await client.query<{ settings_revision: number }>(
            'SELECT settings_revision FROM organisations WHERE id=$1',
            [actor.organisationId],
          );

          requireReviewRevision(expected, org.rows[0].settings_revision, event!.revision);
        }

        await client.query(
          'UPDATE events SET roster_attempts=0 WHERE id=$1 AND organisation_id=$2 AND roster_dirty AND NOT registration_deleted',
          [eventId, actor.organisationId],
        );
        await client.query(
          "UPDATE event_publications SET pin_state='pending',pin_error_code=NULL,pin_attempts=0,pin_retry_at=NULL WHERE event_id=$1 AND organisation_id=$2 AND pin_state='failed'",
          [eventId, actor.organisationId],
        );
      });

      return await this.deliver(actor, eventId, api);
    } finally {
      wakeDeliveries();
    }
  }

  private async deliver(
    actor: DraftActor | { organisationId: number },
    eventId: number,
    api: Pick<Api, 'sendMessage' | 'getChat'> & Partial<PinApi>,
  ): Promise<PublicationStatus> {
    if (hasPinApi(api)) {
      await new PinService(this.pool).recover(api, eventId);
    }

    const status = await this.readStatus(actor, eventId);

    for (const destination of status.destinations) {
      const claimed = await this.claim(actor, eventId, destination.id, api);

      if (!claimed) {
        continue;
      }

      const { publication, body } = claimed;
      let messageId: number;

      try {
        const message = await api.sendMessage(publication.chat_id, body, {
          message_thread_id: publication.topic_id || undefined,
          reply_markup:
            publication.kind === 'registration' ? registrationKeyboard(eventId) : undefined,
          link_preview_options: { is_disabled: true },
        });

        messageId = message.message_id;

        if (!Number.isSafeInteger(messageId) || messageId < 1) {
          throw new Error('Invalid Telegram response');
        }
      } catch (error) {
        const failure = classifySendError(error);

        logger.warn('Publication send did not complete', {
          error,
          operation: 'publication_send',
          eventId,
          organisationId: actor.organisationId,
          publicationId: publication.id,
          chatId: publication.chat_id,
          outcome: failure.state,
          retryable: failure.code === 'telegram_429',
          retryAfter: failure.retryAfter,
        });

        if (failure.code === 'telegram_429') {
          await this.pool.query(
            `INSERT INTO telegram_chat_limits(chat_id,retry_at) VALUES ($1,CURRENT_TIMESTAMP + $2 * INTERVAL '1 second')
            ON CONFLICT(chat_id) DO UPDATE SET retry_at=GREATEST(telegram_chat_limits.retry_at,EXCLUDED.retry_at)`,
            [publication.chat_id, Math.max(1, failure.retryAfter)],
          );
        }

        await this.pool.query(
          `UPDATE event_publications SET state=$2, error_code=$3,
          retry_at=CURRENT_TIMESTAMP + $4 * INTERVAL '1 second', updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND state='sending'`,
          [publication.id, failure.state, failure.code, failure.retryAfter],
        );
        continue;
      }

      // If persistence fails after Telegram accepts the message, leave 'sending' untouched.
      // It represents an uncertain outcome, never a safe automatic resend.
      const client = await this.pool.connect();

      try {
        await client.query('BEGIN');
        await client.query('SELECT id FROM organisations WHERE id=$1 FOR SHARE', [
          actor.organisationId,
        ]);
        await client.query('SELECT id FROM events WHERE id=$1 AND organisation_id=$2 FOR UPDATE', [
          eventId,
          actor.organisationId,
        ]);

        if (publication.kind === 'registration') {
          await client.query('UPDATE events SET message_id=$1 WHERE id=$2 AND organisation_id=$3', [
            messageId,
            eventId,
            actor.organisationId,
          ]);
        }

        await client.query(
          "UPDATE event_publications SET state='sent', message_id=$2, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND state='sending'",
          [publication.id, messageId],
        );
        await queuePin(client, actor.organisationId, eventId, publication.id);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }

      if (hasPinApi(api)) {
        await new PinService(this.pool).recover(api, eventId);
      }
    }

    return this.readStatus(actor, eventId);
  }

  // Recovery acts on already committed intents, with current organisation/destination checks.
  async recover(api: Pick<Api, 'sendMessage' | 'getChat'> & Partial<PinApi>): Promise<void> {
    const pending = await this.pool.query<{ event_id: number; organisation_id: number }>(`
      SELECT DISTINCT p.event_id,p.organisation_id FROM event_publications p JOIN events e ON e.id=p.event_id
      LEFT JOIN telegram_chat_limits l ON l.chat_id=p.chat_id
      WHERE NOT e.registration_deleted AND (p.kind='registration' OR e.message_id IS NOT NULL)
      AND (p.state='pending' OR (p.state='failed' AND p.error_code='telegram_429'))
      AND (p.retry_at IS NULL OR p.retry_at<=CURRENT_TIMESTAMP) AND (l.retry_at IS NULL OR l.retry_at<=CURRENT_TIMESTAMP)`);

    for (const row of pending.rows) {
      await this.deliver({ organisationId: row.organisation_id }, row.event_id, api);
    }
  }

  async nextRetry(): Promise<Date | null> {
    const result = await this.pool.query<{ retry_at: Date | null }>(`
      SELECT MIN(GREATEST(COALESCE(p.retry_at,CURRENT_TIMESTAMP),COALESCE(l.retry_at,CURRENT_TIMESTAMP))) AS retry_at
      FROM event_publications p JOIN events e ON e.id=p.event_id LEFT JOIN telegram_chat_limits l ON l.chat_id=p.chat_id
      WHERE NOT e.registration_deleted AND (p.kind='registration' OR e.message_id IS NOT NULL)
      AND (p.state='pending' OR (p.state='failed' AND p.error_code='telegram_429'))`);

    return result.rows[0].retry_at;
  }
}
