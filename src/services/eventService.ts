import type { EventScope } from './organisationService';
import { logger } from '../utils';
import { createEvent, getEventById, getEventByMessageId, updateEvent, updateEventDescription } from '../db';
import { Event } from '../models/event';

export class EventService {
    static async createEvent(description: string, maxAttendees: number, messageId: number | undefined, scope: EventScope): Promise<Event | null> {
        try {
            const result = await createEvent(description, maxAttendees, scope);
            if (!result?.rows?.[0]) {
                logger.error('Failed to create event - no result returned');
                return null;
            }

            const event = result.rows[0];

            if (messageId) {
                if (!await updateEvent(event.id, messageId, scope.organisationId)) throw new Error('Failed to bind event message');
            }

            logger.info(`Event created successfully with ID: ${event.id}`);
            return event;
        } catch (error) {
            logger.error('Error in EventService.createEvent:', error);
            return null;
        }
    }

    static async getEventById(eventId: string | number, scope: EventScope, messageId?: number): Promise<Event | null> {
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

    static async updateEventDescription(eventId: string | number, description: string, organisationId: number): Promise<boolean> {
        try {
            await updateEventDescription(eventId, description, organisationId);
            logger.info(`Event description updated for event ID: ${eventId}`);
            return true;
        } catch (error) {
            logger.error('Error in EventService.updateEventDescription:', error);
            return false;
        }
    }

}
