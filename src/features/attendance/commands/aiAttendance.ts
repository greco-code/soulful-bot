import { InlineKeyboard } from 'grammy';
import { DraftInputError } from '../../../utils/input';
import type { BotContext } from '../../../types/index';
import type { AppConfig } from '../../../config/config';
import type { EventIntent } from '../../../ai/eventIntent';
import { AiError } from '../../../ai/eventIntent';
import { attendanceAction } from '../attendanceIntent';
import { interpretEvent } from '../../../ai/gemini';
import { attendanceReviews } from '../attendanceReviews';
import type { AttendanceActor, AttendanceEvent } from '../attendanceReviewService';
import { attendance } from '../attendance';
import { attendanceMessage } from './attendance';
import { torontoDate, torontoTime } from '../../events/eventDraftValues';
import { buildReplyMessageRef } from '../../events/replyEventResolver';
import { hasOppositeAttendanceIntent, isStandaloneCommand } from '../../events/nlEventParser';
import { mentionsBot } from '../../../utils/botMention';
import { chatTopic } from '../../organisations/organisation';
import { adminSessions } from '../../administration/adminSessions';
import { updateAttendeeList } from '../../../utils/updateList';
import { logger } from '../../../utils/logger';

const yes = /^(да|yes|confirm|подтверждаю)[.!]?$/i;
const no = /^(нет|no|cancel|отмена)[.!]?$/i;

const labels = {
  register: 'Записать вас',
  unregister: 'Отменить вашу запись вместе с гостями',
  add_guest: 'Добавить вашего гостя (+1)',
  remove_guest: 'Удалить вашего последнего гостя',
  manual_add: 'Добавить участника',
  manual_remove: 'Удалить участника и его гостей',
};

function currentActor(ctx: BotContext): AttendanceActor | undefined {
  if (!ctx.from || !ctx.chat) {
    return undefined;
  }

  const organisationId = ctx.adminActor?.organisationId ?? ctx.destination?.organisation_id;

  if (!organisationId) {
    return undefined;
  }

  return {
    organisationId,
    actorId: ctx.from.id,
    chatId: ctx.chat.id,
    topicId: chatTopic(ctx),
    privateChat: ctx.chat.type === 'private',
    adminSource: ctx.chat.type === 'private' || !!ctx.adminSession,
  };
}

export async function handleAiAttendance(
  ctx: BotContext,
  intent: EventIntent,
  request: string,
  actor = currentActor(ctx),
  events?: AttendanceEvent[],
): Promise<boolean> {
  if (intent.action !== 'attendance' && intent.action !== 'clarify') {
    return false;
  }

  if (!actor) {
    throw new DraftInputError('Чат не настроен для регистрации.');
  }

  const available = events ?? (await attendanceReviews.events(actor));
  const selected = intent.eventRef ? available[Number(intent.eventRef.slice(1)) - 1] : undefined;

  if (
    intent.action === 'attendance' &&
    (intent.eventPatch ||
      intent.settingsPatch ||
      intent.venuePatch ||
      intent.setup ||
      intent.deliveryScope ||
      intent.notificationPatch ||
      intent.pinPatch ||
      intent.discovery)
  ) {
    throw new AiError('ai_invalid_response');
  }

  const missingManualName =
    actor.adminSource && intent.attendance?.kind.startsWith('manual_') && !intent.attendance.name;

  const action =
    intent.action === 'attendance' && intent.attendance && !missingManualName
      ? attendanceAction(
          intent.attendance,
          actor.adminSource,
          `${ctx.from!.first_name} ${ctx.from!.last_name || ''}`.trim(),
          request,
        )
      : undefined;

  if (ctx.adminSession) {
    ctx.adminSession = await adminSessions.change(ctx.adminSession, { form: null });
  }

  let question: string | undefined;
  let review;

  try {
    review = await attendanceReviews.prepare(
      actor,
      request,
      selected?.id,
      selected ? action : undefined,
      selected?.revision,
    );
  } catch (error) {
    if (!(error instanceof DraftInputError)) {
      throw error;
    }

    question = error.message;
    review = await attendanceReviews.prepare(actor, request);
  }

  const eventLabel = selected
    ? `${selected.venue ?? 'Событие'}${selected.starts_at ? ` · ${selected.starts_at.toLocaleString('ru-RU', { timeZone: 'America/Toronto' })}` : ''}`
    : '';

  const ready = Boolean(selected && action && !question);

  const guestSuffix =
    action?.kind === 'manual_add' && action.guests
      ? ` (+${action.guests} ${action.guests === 1 ? 'гость' : action.guests <= 4 ? 'гостя' : 'гостей'})`
      : '';

  const text = ready
    ? `${eventLabel}\n\n${labels[action!.kind]}${action!.kind.startsWith('manual_') && 'name' in action! ? `: ${action!.name}${guestSuffix}` : ''}.`
    : `${question ?? 'Уточните событие или точное имя участника.'} ${available.length ? 'Укажите дату/площадку либо ответьте на пост регистрации.' : 'Открытых регистраций здесь нет.'}\n\nОтветьте на это сообщение или нажмите «Отмена».`;

  const keyboard = ready
    ? new InlineKeyboard()
        .text('✅ Да', `aiatt:y:${review.id}`)
        .text('✖ Нет', `aiatt:n:${review.id}`)
    : new InlineKeyboard().text('✖ Отмена', `aiatt:n:${review.id}`);

  const sent = await ctx.reply(`${ctx.from!.first_name} · ${text}`, {
    message_thread_id: actor.topicId || undefined,
    reply_markup: keyboard,
  });

  await attendanceReviews.message(actor, review.id, sent.message_id);

  return true;
}

export async function aiAttendanceCallback(ctx: BotContext): Promise<void> {
  const data = ctx.callbackQuery?.data || '';
  const match = /^aiatt:(y|n):([a-f0-9-]{36})$/.exec(data);
  const messageId = ctx.callbackQuery?.message?.message_id;

  if (!match || !ctx.from || !ctx.chat || !messageId) {
    await ctx.answerCallbackQuery({ text: 'Некорректное действие.' }).catch(() => {});

    return;
  }

  const [, choice, reviewId] = match;
  const topicId = chatTopic(ctx);

  try {
    const review = await attendanceReviews.lookup(reviewId, ctx.chat.id, topicId);

    if (!review || String(messageId) !== review.message_id) {
      await ctx.answerCallbackQuery({ text: 'Запрос устарел.' }).catch(() => {});
      await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: [] } }).catch(() => {});

      return;
    }

    if (String(ctx.from.id) !== review.actor_id) {
      await ctx
        .answerCallbackQuery({ text: 'Подтвердить может только автор запроса.' })
        .catch(() => {});

      return;
    }

    const actor: AttendanceActor = {
      organisationId: review.organisation_id,
      actorId: ctx.from.id,
      chatId: ctx.chat.id,
      topicId,
      privateChat: ctx.chat.type === 'private',
      adminSource: review.admin_source,
    };

    if (choice === 'n') {
      await attendanceReviews.cancel(actor, review.id);
      await ctx.answerCallbackQuery({ text: 'Отменено' }).catch(() => {});
      await ctx
        .editMessageText(`${ctx.from.first_name} · Действие отменено.`, {
          reply_markup: { inline_keyboard: [] },
        })
        .catch(() => {});

      return;
    }

    if (!review.action || !review.event_id) {
      throw new DraftInputError('Сначала уточните действие и событие.');
    }

    const event = (await attendanceReviews.events(actor, undefined, review.event_id)).find(
      (row) => row.id === review.event_id,
    );

    if (!event) {
      throw new DraftInputError('Регистрация события недоступна.');
    }

    const result = await attendance.change({
      organisationId: actor.organisationId,
      eventId: event.id,
      actorId: actor.actorId,
      actorName: `${ctx.from.first_name} ${ctx.from.last_name || ''}`.trim(),
      actorUsername: ctx.from.username,
      requestKey: `ai-attendance:${review.id}`,
      source: {
        chatId: Number(event.chat_id),
        topicId: event.topic_id,
        messageId: event.message_id,
      },
      action: review.action,
      review: { id: review.id, actor, messageId },
    });

    const summary = attendanceMessage(result, review.action.kind);

    await ctx.answerCallbackQuery({ text: summary }).catch(() => {});

    if (result.status === 'changed') {
      await updateAttendeeList(
        ctx,
        event.id,
        Number(event.chat_id),
        event.message_id,
        actor.organisationId,
      );
    }

    await ctx
      .editMessageText(`${ctx.from.first_name} · ${summary}`, {
        reply_markup: { inline_keyboard: [] },
      })
      .catch(() => {});
  } catch (error) {
    logger.warn('AI attendance confirmation callback rejected or failed', {
      error,
      operation: 'ai_attendance_callback',
      updateId: ctx.update.update_id,
    });

    const message =
      error instanceof DraftInputError
        ? error.message
        : 'Не удалось выполнить действие. Используйте кнопки регистрации.';

    await ctx.answerCallbackQuery({ text: message }).catch(() => {});
    await ctx
      .editMessageText(`${ctx.from.first_name} · ${message}`, {
        reply_markup: { inline_keyboard: [] },
      })
      .catch(() => {});
  }
}

export function aiAttendance(config: AppConfig['ai'], mode: 'all' | 'review' | 'intent' = 'all') {
  return async (ctx: BotContext, next: () => Promise<void>): Promise<void> => {
    const input = ctx.message?.text?.trim();
    const reply = ctx.message?.reply_to_message;

    if (
      !input ||
      input.startsWith('/') ||
      (mode === 'intent' && !config) ||
      (ctx.chat?.type !== 'private' && !mentionsBot(ctx) && reply?.from?.id !== ctx.me.id)
    ) {
      await next();

      return;
    }

    const actor = currentActor(ctx);

    if (!actor || (!actor.adminSource && !ctx.destination?.purposes.includes('registrations'))) {
      await next();

      return;
    }

    let progressId: number | undefined;

    try {
      let review = await attendanceReviews.get(actor);

      if (mode === 'review' && !review) {
        await next();

        return;
      }

      if (actor.adminSource && ctx.adminSession?.form) {
        if (review) {
          await attendanceReviews.cancel(actor, review.id);
        }

        await next();

        return;
      }

      const responding = Boolean(
        review && reply?.from?.id === ctx.me.id && String(reply.message_id) === review.message_id,
      );

      // Prevent pending-state cross-talk when replying to a different message or issuing a new/opposite explicit command.
      if (
        review &&
        !yes.test(input) &&
        !no.test(input) &&
        ((reply && !responding) ||
          (!review.action && hasOppositeAttendanceIntent(review.request, input)) ||
          (actor.adminSource && !responding && isStandaloneCommand(input)))
      ) {
        await attendanceReviews.cancel(actor, review.id);
        review = undefined;

        if (mode === 'review' || actor.adminSource) {
          await next();

          return;
        }
      }

      if (responding && review && reply && (yes.test(input) || no.test(input))) {
        if (no.test(input)) {
          await attendanceReviews.cancel(actor, review.id);
          await ctx.api
            .editMessageReplyMarkup(actor.chatId, reply.message_id, {
              reply_markup: { inline_keyboard: [] },
            })
            .catch(() => {});
          await ctx.reply('Действие отменено.', { message_thread_id: actor.topicId || undefined });

          return;
        }

        if (!review.action || !review.event_id) {
          throw new DraftInputError('Сначала уточните действие и событие.');
        }

        const event = (await attendanceReviews.events(actor, undefined, review.event_id)).find(
          (row) => row.id === review.event_id,
        );

        if (!event) {
          throw new DraftInputError('Регистрация события недоступна.');
        }

        const result = await attendance.change({
          organisationId: actor.organisationId,
          eventId: event.id,
          actorId: actor.actorId,
          actorName: `${ctx.from!.first_name} ${ctx.from!.last_name || ''}`.trim(),
          actorUsername: ctx.from!.username,
          requestKey: `ai-attendance:${review.id}`,
          source: {
            chatId: Number(event.chat_id),
            topicId: event.topic_id,
            messageId: event.message_id,
          },
          action: review.action,
          review: { id: review.id, actor, messageId: reply.message_id },
        });

        await ctx.api
          .editMessageReplyMarkup(actor.chatId, reply.message_id, {
            reply_markup: { inline_keyboard: [] },
          })
          .catch(() => {});

        if (result.status === 'changed') {
          await updateAttendeeList(
            ctx,
            event.id,
            Number(event.chat_id),
            event.message_id,
            actor.organisationId,
          );
        }

        await ctx.reply(attendanceMessage(result, review.action.kind), {
          message_thread_id: actor.topicId || undefined,
        });

        return;
      }

      // Other admin workflows retain their own interpretation and confirmation routing.
      if (
        actor.adminSource &&
        !(review && !review.action && (responding || ctx.chat?.type === 'private'))
      ) {
        await next();

        return;
      }

      if (yes.test(input) || no.test(input)) {
        throw new DraftInputError('Ответьте на текущий вопрос или предпросмотр действия.');
      }

      if (!config) {
        throw new AiError('ai_unavailable');
      }

      const request =
        responding ||
        (actor.adminSource && review && !review.action && ctx.chat?.type === 'private')
          ? `${review!.request}\nУточнение: ${input}`
          : input;

      if (request.length > 3000) {
        throw new DraftInputError('Запрос слишком длинный.');
      }

      try {
        progressId = (
          await ctx.reply(
            `${ctx.from!.first_name} · ⏳ Обрабатываю запрос… Пожалуйста, подождите.`,
            { message_thread_id: actor.topicId || undefined, disable_notification: true },
          )
        ).message_id;
      } catch (error) {
        logger.warn('Attendance AI processing message could not be sent', {
          error,
          operation: 'ai_attendance_progress',
        });
      }

      const resolvedReplyId =
        reply && typeof attendanceReviews.resolveReplyEvent === 'function'
          ? await attendanceReviews.resolveReplyEvent(actor, buildReplyMessageRef(reply, ctx.me.id))
          : null;

      const events = await attendanceReviews.events(
        actor,
        reply?.from?.id === ctx.me.id ? reply.message_id : undefined,
        resolvedReplyId ?? undefined,
      );

      const replyIndex =
        resolvedReplyId !== null
          ? events.findIndex((row) => row.id === resolvedReplyId)
          : events.findIndex(
              (row) =>
                row.chat_id === String(actor.chatId) &&
                row.topic_id === actor.topicId &&
                row.message_id === reply?.message_id,
            );

      const intent = await interpretEvent(config, request, {
        participantOnly: !actor.adminSource,
        today: torontoDate(),
        now: new Date().toISOString(),
        venues: [],
        events: events.map((event, i) => ({
          ref: `E${i + 1}`,
          venue: event.venue,
          date: event.starts_at ? torontoDate(event.starts_at) : null,
          startTime: event.starts_at ? torontoTime(event.starts_at) : null,
          endTime: event.ends_at ? torontoTime(event.ends_at) : null,
          startsAt: event.starts_at?.toISOString() ?? null,
          endsAt: event.ends_at?.toISOString() ?? null,
        })),
        repliedEventRef: replyIndex >= 0 ? `E${replyIndex + 1}` : null,
      });

      if (intent.action !== 'attendance' && intent.action !== 'clarify') {
        throw new DraftInputError(
          'Запросите одно действие: запись, отмену записи или добавление/удаление одного гостя. Управление — в настроенном admin-чате; профиль — в личном чате.',
        );
      }

      await handleAiAttendance(ctx, intent, request, actor, events);
    } catch (error) {
      logger.warn('AI attendance request rejected or failed', {
        error,
        operation: 'ai_attendance',
        updateId: ctx.update.update_id,
      });
      await ctx.reply(
        error instanceof DraftInputError
          ? error.message
          : error instanceof AiError && error.code === 'ai_rate_limited'
            ? 'Слишком много запросов подряд — подождите пару секунд и повторите.'
            : error instanceof AiError && error.code === 'ai_quota'
              ? 'Лимит ИИ исчерпан. Используйте кнопки регистрации.'
              : 'Не удалось обработать запрос. Используйте кнопки регистрации или попробуйте позже.',
        { message_thread_id: actor.topicId || undefined },
      );
    } finally {
      if (progressId !== undefined && ctx.chat) {
        await ctx.api.deleteMessage(ctx.chat.id, progressId).catch((error) =>
          logger.warn('Attendance AI processing message could not be removed', {
            error,
            operation: 'ai_attendance_progress_cleanup',
          }),
        );
      }
    }
  };
}
