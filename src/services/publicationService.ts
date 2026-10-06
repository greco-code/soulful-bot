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
  kind: 'registration' | 'announcement';
  body: string;
  include_link: boolean;
  state: 'pending' | 'sending' | 'sent' | 'failed' | 'uncertain';
  message_id: string | null;
  error_code: string | null;
  retry_at: Date | null;
}

interface PublicationEvent {
  id: number;
  chat_id: string;
  topic_id: number;
  message_id: string | null;
  creation_key: string | null;
  registration_deleted: boolean;
}

export interface PublicationStatus {
  eventId: number;
  deleted: boolean;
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
          destination.name,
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
    actor: DraftActor,
    eventId: number | null,
    work: (
      client: PoolClient,
      event: PublicationEvent | undefined,
      source: Destination,
    ) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');
      await client.query('SELECT id FROM organisations WHERE id = $1 FOR SHARE', [
        actor.organisationId,
      ]);

      const role = await client.query(
        `SELECT 1 WHERE EXISTS (SELECT 1 FROM app_admins WHERE user_id = $1)
        OR EXISTS (SELECT 1 FROM organisation_admins WHERE organisation_id = $2 AND user_id = $1)`,
        [actor.actorId, actor.organisationId],
      );

      const source = (
        await client.query<Destination>(
          `SELECT * FROM destinations WHERE organisation_id=$1 AND chat_id=$2 AND topic_id=$3 FOR SHARE`,
          [actor.organisationId, actor.chatId, actor.topicId],
        )
      ).rows[0];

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
        source?.purposes.includes('registrations') &&
        (eventId === null ||
          (event?.creation_key &&
            event.chat_id === String(actor.chatId) &&
            event.topic_id === actor.topicId));

      if (
        !role.rowCount ||
        !source ||
        (eventId !== null && !event) ||
        (!source.purposes.includes('admin') && !legacySource)
      ) {
        throw new DraftInputError(
          'Событие недоступно или нет прав администратора в этом чате/теме.',
        );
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
      if (!source.purposes.includes('registrations')) {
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
    return this.authorised(actor, eventId, async (client, event) => ({
      eventId,
      deleted: event!.registration_deleted,
      destinations: (
        await client.query<Publication>(
          "SELECT * FROM event_publications WHERE event_id=$1 AND organisation_id=$2 ORDER BY CASE kind WHEN 'registration' THEN 0 ELSE 1 END, id",
          [eventId, actor.organisationId],
        )
      ).rows,
    }));
  }

  private async claim(
    actor: DraftActor,
    eventId: number,
    publicationId: string,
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

      if (publication.kind === 'announcement' && !event!.message_id) {
        return null;
      }

      const destination = await client.query(
        `SELECT 1 FROM destinations WHERE id=$1 AND organisation_id=$2 AND chat_id=$3 AND topic_id=$4 AND $5 = ANY(purposes) FOR SHARE`,
        [
          publication.destination_id,
          actor.organisationId,
          publication.chat_id,
          publication.topic_id,
          publication.kind === 'registration' ? 'registrations' : 'announcements',
        ],
      );

      if (!destination.rowCount) {
        await client.query(
          "UPDATE event_publications SET state='failed', error_code='destination_changed', updated_at=CURRENT_TIMESTAMP WHERE id=$1",
          [publication.id],
        );

        return null;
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
    api: Pick<Api, 'sendMessage'>,
  ): Promise<PublicationStatus> {
    const status = await this.status(actor, eventId);

    for (const destination of status.destinations) {
      const claimed = await this.claim(actor, eventId, destination.id);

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
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    }

    return this.status(actor, eventId);
  }
}
