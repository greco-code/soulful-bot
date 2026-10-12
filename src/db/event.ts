import { text } from '../services/eventDraftValues';
import { wakeDeliveries } from '../services/deliveryWake';
import type { EventScope } from '../services/organisationService';
import { logger } from '../utils/logger';
import { getDbClient } from './db';

export const getEventByMessageId = async (messageId: number, scope: EventScope) => {
  const client = await getDbClient();

  try {
    logger.info(`Attempting to fetch event with message ID: ${messageId}`);

    const result = await client.query(
      'SELECT * FROM events WHERE message_id = $1 AND organisation_id = $2 AND chat_id = $3 AND topic_id = $4',
      [messageId, scope.organisationId, scope.chatId, scope.topicId],
    );

    logger.info(`Successfully fetched event with message ID: ${messageId}`);

    return result;
  } catch (err) {
    logger.error('Error fetching event:', err);

    return null;
  } finally {
    client.release();
  }
};

export const getEventById = async (
  eventId: string | number,
  scope: EventScope,
  messageId?: number,
) => {
  const client = await getDbClient();

  try {
    logger.info(`Attempting to fetch event with ID: ${eventId}`);

    const result = await client.query(
      'SELECT * FROM events WHERE id = $1 AND organisation_id = $2 AND chat_id = $3 AND topic_id = $4 AND ($5::BIGINT IS NULL OR message_id = $5)',
      [eventId, scope.organisationId, scope.chatId, scope.topicId, messageId ?? null],
    );

    logger.info(`Successfully fetched event with ID: ${eventId}`);

    return result;
  } catch (err) {
    logger.error('Error fetching event:', err);

    return null;
  } finally {
    client.release();
  }
};

export const updateEventDescription = async (
  eventId: string | number,
  description: string,
  organisationId: number,
) => {
  description = text(description, 'description', 2500);
  const client = await getDbClient();

  try {
    logger.info(`Updating event description for event ID: ${eventId}`);

    const result = await client.query(
      'UPDATE events SET description = $1, revision=revision+1, roster_dirty=TRUE, roster_retry_at=NULL, roster_attempts=0 WHERE id = $2 AND organisation_id = $3 RETURNING id',
      [description, eventId, organisationId],
    );

    if (!result.rowCount) {
      throw new Error('Event not found in organisation');
    }

    wakeDeliveries();
    logger.info(`Successfully updated event description for event ID: ${eventId}`);
  } catch (err) {
    logger.error(`Error updating event description for event ID: ${eventId}`, err);
    throw err;
  } finally {
    client.release();
  }
};
