import { BotContext } from '../types/index';
import { getDbClient } from '../db/db';
import { logger } from './logger';
import { refreshRoster } from '../features/delivery/rosterDelivery';

export const updateAttendeeList = async (
  ctx: BotContext,
  eventId: number,
  chatId: number | undefined,
  messageId: number | undefined,
  organisationId?: number,
) => {
  const orgId = organisationId ?? ctx.destination?.organisation_id;

  if (!orgId || !chatId || !messageId) {
    return;
  }

  const db = await getDbClient();

  try {
    await refreshRoster(db, ctx.api, eventId, orgId, chatId, messageId);
  } catch (error) {
    logger.error('Attendee refresh failed; pending work is retained', {
      error,
      eventId,
      organisationId: orgId,
      chatId,
      messageId,
      operation: 'roster_refresh',
    });
  } finally {
    db.release();
  }
};
