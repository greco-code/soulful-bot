import { randomUUID } from 'node:crypto';
import type { Api } from 'grammy';
import type { MessageEntity } from 'grammy/types';
import type { Pool, PoolClient } from 'pg';
import type { DraftActor } from './eventDraftService';
import { requireAdminSource } from './adminAccess';
import { DraftInputError, text } from './eventDraftValues';
import { positiveId } from './organisationService';
import { classifySendError } from './publicationValues';

type Recipient = { id: string; name: string };

type State = 'prepared' | 'sending' | 'sent' | 'failed' | 'uncertain';

interface Broadcast {
  id: string;
  organisation_id: number;
  event_id: number;
  actor_id: string;
  source_chat_id: string;
  source_topic_id: number;
  settings_revision: number;
  event_revision: number;
  chat_id: string;
  topic_id: number;
  destination_name: string;
  body: string;
  recipients: Recipient[];
  state: State;
  expires_at: Date;
}

export function broadcastMessage(body: string, recipients: Recipient[]) {
  let value = body + '\n\n';
  const entities: MessageEntity[] = [];

  for (const recipient of recipients) {
    entities.push({
      type: 'text_mention',
      offset: value.length,
      length: recipient.name.length,
      user: { id: positiveId(recipient.id), is_bot: false, first_name: recipient.name },
    });
    value += recipient.name + ' ';
  }

  if (value.trimEnd().length > 4096) {
    throw new DraftInputError('Сообщение с упоминаниями слишком длинное. Сократите текст.');
  }

  return { text: value.trimEnd(), entities };
}

export class BroadcastService {
  constructor(private readonly pool: Pool) {}

  private async transaction<T>(
    actor: DraftActor,
    work: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');
      await client.query('SELECT id FROM organisations WHERE id=$1 FOR SHARE', [
        actor.organisationId,
      ]);
      await requireAdminSource(client, actor, true);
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

  private async current(client: PoolClient, actor: DraftActor, eventId: number) {
    const event = (
      await client.query<{
        settings_revision: number;
        event_revision: number;
        chat_id: string;
        topic_id: number;
        destination_name: string;
      }>(
        `SELECT o.settings_revision,e.revision AS event_revision,e.chat_id,e.topic_id,
       COALESCE(d.chat_title||' — ','')||d.name AS destination_name FROM events e
       JOIN organisations o ON o.id=e.organisation_id
       JOIN destinations d ON d.organisation_id=e.organisation_id AND d.chat_id=e.chat_id AND d.topic_id=e.topic_id
       WHERE e.id=$2 AND e.organisation_id=$1 AND 'registrations'=ANY(d.purposes)
       AND e.message_id IS NOT NULL AND NOT e.registration_deleted FOR SHARE OF e,d`,
        [actor.organisationId, eventId],
      )
    ).rows[0];

    if (!event) {
      throw new DraftInputError('Опубликованное событие или чат регистрации недоступны.');
    }

    const recipients = (
      await client.query<Recipient>(
        'SELECT user_id::TEXT AS id,name FROM attendees WHERE event_id=$1 AND user_id IS NOT NULL ORDER BY user_id',
        [eventId],
      )
    ).rows;

    return { ...event, recipients };
  }

  async prepare(
    actor: DraftActor,
    eventId: number,
    body: string,
  ): Promise<{ id: string; destination: string; count: number }> {
    const value = text(body, 'текст сообщения', 1500);

    return this.transaction(actor, async (client) => {
      const current = await this.current(client, actor, eventId);

      if (!current.recipients.length) {
        throw new DraftInputError('Нет зарегистрированных участников с аккаунтами Telegram.');
      }

      broadcastMessage(value, current.recipients);
      const id = randomUUID();

      await client.query(
        `INSERT INTO attendee_broadcasts(id,organisation_id,event_id,actor_id,source_chat_id,source_topic_id,settings_revision,event_revision,chat_id,topic_id,destination_name,body,recipients)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [
          id,
          actor.organisationId,
          eventId,
          actor.actorId,
          actor.chatId,
          actor.topicId,
          current.settings_revision,
          current.event_revision,
          current.chat_id,
          current.topic_id,
          current.destination_name,
          value,
          JSON.stringify(current.recipients),
        ],
      );

      return { id, destination: current.destination_name, count: current.recipients.length };
    });
  }

  async send(
    actor: DraftActor,
    id: string,
    api: Pick<Api, 'sendMessage'>,
  ): Promise<Exclude<State, 'prepared'>> {
    const claim = await this.transaction(actor, async (client) => {
      const row = (
        await client.query<Broadcast>(
          'SELECT * FROM attendee_broadcasts WHERE id=$1 AND organisation_id=$2 AND actor_id=$3 AND source_chat_id=$4 AND source_topic_id=$5 FOR UPDATE',
          [id, actor.organisationId, actor.actorId, actor.chatId, actor.topicId],
        )
      ).rows[0];

      if (!row) {
        throw new DraftInputError('Предпросмотр сообщения недоступен.');
      }

      if (row.state !== 'prepared') {
        return { row, claimed: false };
      }

      const current = await this.current(client, actor, row.event_id);

      if (
        row.expires_at.getTime() <= Date.now() ||
        current.settings_revision !== row.settings_revision ||
        current.event_revision !== row.event_revision ||
        current.chat_id !== row.chat_id ||
        current.topic_id !== row.topic_id ||
        JSON.stringify(current.recipients) !== JSON.stringify(row.recipients)
      ) {
        throw new DraftInputError(
          'Событие, настройки или состав изменились. Запросите новый предпросмотр.',
        );
      }

      await client.query("UPDATE attendee_broadcasts SET state='sending' WHERE id=$1", [id]);

      return { row, claimed: true };
    });

    if (!claim.claimed) {
      if (claim.row.state === 'prepared') {
        throw new Error('Broadcast claim did not advance its state');
      }

      return claim.row.state === 'sending' ? 'uncertain' : claim.row.state;
    }

    const message = broadcastMessage(claim.row.body, claim.row.recipients);
    let messageId: number;

    try {
      const sent = await api.sendMessage(Number(claim.row.chat_id), message.text, {
        message_thread_id: claim.row.topic_id || undefined,
        entities: message.entities,
      });

      messageId = sent.message_id;
    } catch (error) {
      const failure = classifySendError(error);

      await this.pool.query('UPDATE attendee_broadcasts SET state=$2,error_code=$3 WHERE id=$1', [
        id,
        failure.state,
        failure.code,
      ]);

      return failure.state;
    }

    await this.pool.query("UPDATE attendee_broadcasts SET state='sent',message_id=$2 WHERE id=$1", [
      id,
      messageId,
    ]);

    return 'sent';
  }
}
