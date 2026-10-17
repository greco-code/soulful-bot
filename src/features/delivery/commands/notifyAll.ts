import { broadcastMessage } from '../broadcastService';
import { deleteCommand } from '../../../utils/deleteCommand';
import { eventScope } from '../../organisations/organisation';
import { logger } from '../../../utils/logger';
import { EventService } from '../../events/eventService';
import { MessageText } from '../../../const/index';
import { BotContext } from '../../../types/index';
import { getEventAttendeesWithUserId } from '../../attendance/queries';

export const notifyAllCommand = async (ctx: BotContext) => {
  logger.info('Received notifyAll command');

  const messageText = ctx.notificationText!;
  const messageId = ctx.eventMessageId!;

  const scope = eventScope(ctx);

  if (!scope) {
    return;
  }

  const event = await EventService.getEventByMessageId(messageId, scope);

  if (!event) {
    await ctx.reply(MessageText.EventNotFound, {
      message_thread_id: ctx.message?.message_thread_id,
    });

    await deleteCommand(ctx, 'notifyAll');

    return;
  }

  // Get all attendees with user_id
  const attendeesResult = await getEventAttendeesWithUserId(event.id, scope.organisationId);

  if (!attendeesResult || !attendeesResult.rows || attendeesResult.rows.length === 0) {
    await ctx.reply('Нет зарегистрированных участников с аккаунтами Telegram для этого события.', {
      message_thread_id: ctx.message?.message_thread_id,
    });

    await deleteCommand(ctx, 'notifyAll');

    return;
  }

  const chatId = ctx.chat?.id;

  if (!chatId) {
    await ctx.reply(MessageText.Error, {
      message_thread_id: ctx.message?.message_thread_id,
    });

    await deleteCommand(ctx, 'notifyAll');

    return;
  }

  try {
    const notification = broadcastMessage(
      messageText,
      attendeesResult.rows.map((attendee) => ({ id: attendee.user_id, name: attendee.name })),
    );

    // Send message with mentions
    await ctx.api.sendMessage(chatId, notification.text, {
      message_thread_id: ctx.message?.message_thread_id,
      entities: notification.entities,
    });

    logger.info(
      `Sent notification to ${notification.entities.length} users for event ID: ${event.id}`,
    );

    await deleteCommand(ctx, 'notifyAll');
  } catch (error) {
    logger.error('Error sending notification:', error);
    await ctx.reply(MessageText.Error, {
      message_thread_id: ctx.message?.message_thread_id,
    });

    await deleteCommand(ctx, 'notifyAll');
  }
};
