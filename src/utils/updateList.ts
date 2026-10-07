import { BotContext } from '../types';
import { getDbClient } from '../db';
import { logger } from './logger';
import { refreshRoster } from '../services/rosterDelivery';

export const updateAttendeeList = async (
  ctx: BotContext,
  eventId: number,
  chatId: number | undefined,
  messageId: number | undefined,
) => {
  if (!ctx.destination || !chatId || !messageId) {
    return;
  }

  const db = await getDbClient();

  try {
    await refreshRoster(db, ctx.api, eventId, ctx.destination.organisation_id, chatId, messageId);
  } catch {
    logger.error('Error refreshing attendees');
  } finally {
    db.release();
  }
};
