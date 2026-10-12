import { eventScope } from '../../organisations/organisation';
import { EventService } from '../../events/eventService';
import { attendance } from '../attendance';
import { MessageText } from '../../../const/index';
import { BotContext } from '../../../types/index';
import { logger } from '../../../utils/index';

export const updateMaxAttendeesCommand = async (ctx: BotContext) => {
  const scope = eventScope(ctx);

  if (!scope || !ctx.from || !ctx.eventMessageId) {
    return;
  }

  const argument = ctx.message?.text?.trim().split(/\s+/)[1] || '';
  const maximum = Number(argument);

  if (
    !/^\d+$/.test(argument) ||
    !Number.isInteger(maximum) ||
    maximum < 1 ||
    maximum > 2147483647
  ) {
    await ctx.reply(MessageText.InvalidNumber, {
      message_thread_id: ctx.message?.message_thread_id,
    });

    return;
  }

  const event = await EventService.getEventByMessageId(ctx.eventMessageId, scope);

  if (!event) {
    await ctx.reply(MessageText.EventNotFound, {
      message_thread_id: ctx.message?.message_thread_id,
    });

    return;
  }

  try {
    await attendance.setCapacity(
      {
        organisationId: scope.organisationId,
        eventId: event.id,
        actorId: ctx.from.id,
        source: { chatId: scope.chatId, topicId: scope.topicId, messageId: ctx.eventMessageId },
      },
      maximum,
    );

    if (ctx.message?.message_id) {
      await ctx.api
        .deleteMessage(scope.chatId, ctx.message.message_id)
        .catch((error) =>
          logger.warn('Capacity saved; command message could not be removed', error),
        );
    }
  } catch {
    await ctx.reply(
      'Не удалось изменить лимит. Проверьте доступ; лимит не может быть меньше текущего числа участников.',
      { message_thread_id: ctx.message?.message_thread_id },
    );
  }
};
