import { renderAttendeeMentions, type MentionRecipient } from '../attendeeMessage';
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
    const recipients: MentionRecipient[] = [];

    for (const attendee of attendeesResult.rows) {
      const userId = attendee.user_id;

      if (!userId) {
        continue;
      }

      try {
        const chatMember = await ctx.api.getChatMember(chatId, userId);
        const user = chatMember.user;
        const userName = user.first_name + (user.last_name ? ` ${user.last_name}` : '');

        recipients.push({
          name: userName,
          user: {
            id: user.id,
            is_bot: user.is_bot || false,
            first_name: user.first_name,
            last_name: user.last_name,
            username: user.username,
            language_code: user.language_code,
          },
        });
      } catch (err) {
        logger.error(`Failed to get chat member for user ${userId}:`, err);
      }
    }

    const notification = renderAttendeeMentions(messageText, recipients);

    // Send message with mentions
    await ctx.api.sendMessage(chatId, notification.text.trim(), {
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
