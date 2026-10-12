import { deleteCommand } from './deleteCommand';
import { updateAttendeeList } from '../../utils/updateList';
import { eventScope } from '../../middleware/organisation';
import { logger } from '../../utils/logger';
import { EventService } from '../../services';
import { MessageText } from '../../const';
import { BotContext } from '../../types';

export const updateDescriptionCommand = async (ctx: BotContext) => {
  logger.info('Received updateDescription command');

  const newDescription = ctx.message?.text?.split(' ').slice(1).join(' ').trim();
  const messageId = ctx.eventMessageId!;

  if (!newDescription) {
    await ctx.reply(MessageText.NewDescriptionNeeded, {
      message_thread_id: ctx.message?.message_thread_id,
    });

    await deleteCommand(ctx, 'updateDescription');

    return;
  }

  const scope = eventScope(ctx);

  if (!scope) {
    return;
  }

  const event = await EventService.getEventByMessageId(messageId, scope);

  if (!event) {
    await ctx.reply(MessageText.EventNotFound, {
      message_thread_id: ctx.message?.message_thread_id,
    });

    await deleteCommand(ctx, 'updateDescription');

    return;
  }

  const success = await EventService.updateEventDescription(
    event.id,
    newDescription,
    scope.organisationId,
  );

  if (success) {
    await updateAttendeeList(ctx, event.id, scope.chatId, messageId);

    logger.info(`Updated description for event ID: ${event.id}`);
  } else {
    await ctx.reply(MessageText.Error, {
      message_thread_id: ctx.message?.message_thread_id,
    });
  }

  await deleteCommand(ctx, 'updateDescription');
};
