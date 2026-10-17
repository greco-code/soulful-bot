import type { DraftActor, EventScope } from '../../types/scope';

import { logger } from '../../utils/logger';
import { getEventById, getEventByMessageId, updateEventDescription } from './legacyQueries';
import { Event } from './event';

export class EventService {
  static async getEventById(
    eventId: string | number,
    scope: EventScope,
    messageId?: number,
  ): Promise<Event | null> {
    try {
      const result = await getEventById(eventId, scope, messageId);

      if (!result?.rows?.[0]) {
        logger.warn(`Event not found with ID: ${eventId}`);

        return null;
      }

      return result.rows[0];
    } catch (error) {
      logger.error('Error in EventService.getEventById:', error);

      return null;
    }
  }

  static async getEventByMessageId(messageId: number, scope: EventScope): Promise<Event | null> {
    try {
      const result = await getEventByMessageId(messageId, scope);

      if (!result?.rows?.[0]) {
        logger.warn(`Event not found with message ID: ${messageId}`);

        return null;
      }

      return result.rows[0];
    } catch (error) {
      logger.error('Error in EventService.getEventByMessageId:', error);

      return null;
    }
  }

  static async updateEventDescription(
    eventId: string | number,
    description: string,
    actor: DraftActor,
    messageId: number,
  ): Promise<boolean> {
    try {
      await updateEventDescription(eventId, description, actor, messageId);
      logger.info(`Event description updated for event ID: ${eventId}`);

      return true;
    } catch (error) {
      logger.error('Error in EventService.updateEventDescription:', error);

      return false;
    }
  }
}
