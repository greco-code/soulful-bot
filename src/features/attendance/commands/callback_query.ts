import { BotContext } from '../../../types/index';
import { eventScope } from '../../organisations/organisation';
import { attendance } from '../attendance';
import { AttendanceAction } from '../attendanceService';
import { Action, MessageText } from '../../../const/index';
import { updateAttendeeList, logger } from '../../../utils/index';
import { attendanceMessage } from './attendance';

export const handleCallbackQuery = async (ctx: BotContext) => {
  try {
    const data = ctx.callbackQuery?.data;
    const actorId = ctx.from?.id;

    if (!data) {
      await ctx.answerCallbackQuery({ text: MessageText.InvalidAction });

      return;
    }

    if (!actorId) {
      await ctx.answerCallbackQuery({ text: MessageText.UserNotFound });

      return;
    }

    const [kind, id, extra] = data.split(':');
    const scope = eventScope(ctx);
    const messageId = ctx.callbackQuery?.message?.message_id;
    const eventId = Number(id);

    if (
      !scope ||
      !messageId ||
      !ctx.destination?.purposes.includes('registrations') ||
      extra !== undefined ||
      !/^\d+$/.test(id || '') ||
      !Number.isSafeInteger(eventId) ||
      eventId < 1
    ) {
      await ctx.answerCallbackQuery({ text: MessageText.InvalidAction });

      return;
    }

    const name = `${ctx.from.first_name} ${ctx.from.last_name || ''}`.trim();
    let action: AttendanceAction;

    switch (kind) {
      case Action.Register:
        action = { kind: 'register', name };
        break;
      case Action.Unregister:
        action = { kind: 'unregister' };
        break;
      case Action.AddGuest:
        action = { kind: 'add_guest', name };
        break;
      case Action.RemoveGuest:
        action = { kind: 'remove_guest' };
        break;
      default:
        await ctx.answerCallbackQuery({ text: MessageText.InvalidAction });

        return;
    }

    const result = await attendance.change({
      organisationId: scope.organisationId,
      eventId,
      actorId,
      actorName: `${ctx.from.first_name} ${ctx.from.last_name || ''}`.trim(),
      actorUsername: ctx.from.username,
      requestKey: `telegram:${ctx.me.id}:${ctx.update.update_id}`,
      source: { chatId: scope.chatId, topicId: scope.topicId, messageId },
      action,
    });

    await ctx
      .answerCallbackQuery({ text: attendanceMessage(result, action.kind) })
      .catch((error) =>
        logger.warn('Attendance processed; callback answer could not be delivered', error),
      );

    if (result.status === 'changed') {
      await updateAttendeeList(ctx, eventId, scope.chatId, messageId);
    }
  } catch (error) {
    logger.error('Attendance callback failed', error);
    await ctx.answerCallbackQuery({ text: MessageText.Error }).catch(() => {});
  }
};
