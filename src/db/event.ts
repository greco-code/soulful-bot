import type { EventScope } from '../services/organisationService';
import { logger } from '../utils';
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

export const createEvent = async (description: string, maxAttendees: number, scope: EventScope) => {
  const client = await getDbClient();

  try {
    logger.info(`Creating event: "${description}" with max attendees: ${maxAttendees}`);

    return await client.query(
      'INSERT INTO events (description, max_attendees, organisation_id, chat_id, topic_id) VALUES ($1, $2, $3, $4, $5) RETURNING *',
      [description, maxAttendees, scope.organisationId, scope.chatId, scope.topicId],
    );
  } catch (err) {
    logger.error('Error creating event:', err);

    return null;
  } finally {
    client.release();
  }
};

export const updateEvent = async (
  eventId: string | number,
  messageId: string | number,
  organisationId: number,
) => {
  const client = await getDbClient();

  try {
    logger.info(`Updating event with ID: ${eventId}`);

    const result = await client.query(
      'UPDATE events SET message_id = $1 WHERE id = $2 AND organisation_id = $3 RETURNING id',
      [messageId, eventId, organisationId],
    );

    if (!result.rowCount) {
      throw new Error('Event not found in organisation');
    }

    return true;
  } catch (err) {
    logger.error('Error updating event:', err);

    return false;
  } finally {
    client.release();
  }
};

export const updateEventDescription = async (
  eventId: string | number,
  description: string,
  organisationId: number,
) => {
  const client = await getDbClient();

  try {
    logger.info(`Updating event description for event ID: ${eventId}`);

    const result = await client.query(
      'UPDATE events SET description = $1 WHERE id = $2 AND organisation_id = $3 RETURNING id',
      [description, eventId, organisationId],
    );

    if (!result.rowCount) {
      throw new Error('Event not found in organisation');
    }

    logger.info(`Successfully updated event description for event ID: ${eventId}`);
  } catch (err) {
    logger.error(`Error updating event description for event ID: ${eventId}`, err);
    throw err;
  } finally {
    client.release();
  }
};
