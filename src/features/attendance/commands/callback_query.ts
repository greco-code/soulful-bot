import { BotContext } from '../../../types/index';
import { eventScope } from '../../organisations/organisation';
import { attendance } from '../attendance';
import { AttendanceAction } from '../attendanceService';
import { Action, ButtonText, MessageText } from '../../../const/index';
import { DraftInputError } from '../../../utils/input';
import { updateAttendeeList, logger } from '../../../utils/index';
import { wakeDeliveries } from '../../delivery/deliveryWake';
import { attendanceMessage } from './attendance';

const UNREGISTER_CONFIRM_TTL_MS = 30_000;
const pendingGroupUnregisters = new Map<string, number>();

export function resetPendingGroupUnregisters(): void {
  pendingGroupUnregisters.clear();
}

function pruneExpiredUnregisters(now: number): void {
  for (const [key, expiresAt] of pendingGroupUnregisters.entries()) {
    if (expiresAt <= now) {
      pendingGroupUnregisters.delete(key);
    }
  }
}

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

    if (kind === Action.Unregister && typeof attendance.guestCount === 'function') {
      const guests = (await attendance.guestCount(eventId, actorId)) ?? 0;
      const confirmKey = `${eventId}:${actorId}`;
      const now = Date.now();

      pruneExpiredUnregisters(now);

      if (guests > 0) {
        const expiresAt = pendingGroupUnregisters.get(confirmKey);

        if (!expiresAt || expiresAt <= now) {
          pendingGroupUnregisters.set(confirmKey, now + UNREGISTER_CONFIRM_TTL_MS);
          await ctx
            .answerCallbackQuery({
              text: `У вас записаны гости (+${guests}). Нажмите «${ButtonText.Unregister}» ещё раз в течение 30 секунд, чтобы отменить вашу запись и всех гостей.`,
              show_alert: true,
            })
            .catch(() => {});

          return;
        }

        pendingGroupUnregisters.delete(confirmKey);
      }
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
      .answerCallbackQuery({ text: attendanceMessage(result, action.kind), cache_time: 0 })
      .catch((error) =>
        logger.warn('Attendance processed; callback answer could not be delivered', error),
      );

    if (result.status === 'changed') {
      await updateAttendeeList(ctx, eventId, scope.chatId, messageId);
    }
  } catch (error) {
    if (error instanceof DraftInputError) {
      const scope = eventScope(ctx);
      const messageId = ctx.callbackQuery?.message?.message_id;

      if (scope && messageId) {
        await ctx.api
          .editMessageReplyMarkup(scope.chatId, messageId, {
            reply_markup: { inline_keyboard: [] },
          })
          .catch(() => {});
        wakeDeliveries();
      }

      await ctx.answerCallbackQuery({ text: error.message, show_alert: true }).catch(() => {});

      return;
    }

    if (error instanceof Error && error.message === 'Event unavailable') {
      const scope = eventScope(ctx);
      const messageId = ctx.callbackQuery?.message?.message_id;

      if (scope && messageId) {
        await ctx.api
          .editMessageReplyMarkup(scope.chatId, messageId, {
            reply_markup: { inline_keyboard: [] },
          })
          .catch(() => {});
      }

      await ctx
        .answerCallbackQuery({ text: 'Игра уже прошла, запись закрыта.', show_alert: true })
        .catch(() => {});

      return;
    }

    logger.error('Attendance callback failed', error);
    await ctx.answerCallbackQuery({ text: MessageText.Error }).catch(() => {});
  }
};
