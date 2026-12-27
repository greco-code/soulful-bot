import { InlineKeyboard } from 'grammy';
import { DraftInputError } from '../../../utils/input';
import type { BotContext } from '../../../types/index';
import type { AppConfig } from '../../../config/config';
import type { EventIntent } from '../../../ai/eventIntent';
import { AiError } from '../../../ai/eventIntent';
import { attendanceAction } from '../attendanceIntent';
import { interpretEvent } from '../../../ai/gemini';
import {
  aiRateLimiter,
  assertSafeNlInputLength,
  enforceIntentRbac,
  isDirectPromptInjection,
  SAFE_GREETING_REPLY,
  sanitizeNlInput,
} from '../../../ai/aiGuardrails';
import { conversationMemory } from '../../../ai/conversationMemory';
import { attendanceReviews } from '../attendanceReviews';
import type { AttendanceActor, AttendanceEvent } from '../attendanceReviewService';
import { attendance } from '../attendance';
import type { AttendanceAction, AttendanceResult } from '../attendanceService';
import { attendanceMessage } from './attendance';
import { torontoDate, torontoTime } from '../../events/eventDraftValues';
import { formatDateTime12h, formatTorontoDate } from '../../events/eventPresentation';
import { formatCompactEventButton } from '../../events/eventDiscoveryValues';
import { buildReplyMessageRef } from '../../events/replyEventResolver';
import {
  hasOppositeAttendanceIntent,
  isStandaloneCommand,
  MAX_GUESTS_PER_ACTION,
  parseNameAndGuests,
} from '../../events/nlEventParser';
import { normalizeRussianNameToNominative } from '../../events/russianNames';
import { mentionsBot } from '../../../utils/botMention';
import { chatTopic } from '../../organisations/organisation';
import { adminSessions } from '../../administration/adminSessions';
import { eventDiscovery } from '../../events/eventDiscovery';
import { isDirectProfileNicknameRequest } from '../../profiles/commands/aiProfile';
import { playerProfiles } from '../../profiles/playerProfiles';
import { updateAttendeeList } from '../../../utils/updateList';
import { logger } from '../../../utils/logger';

const yes = /^(да|yes|confirm|подтверждаю)[.!]?$/i;
const no = /^(нет|no|cancel|отмена)[.!]?$/i;

const PENDING_ACTION_MARKER = '\n\u2063action:';

function encodePendingAction(request: string, action?: AttendanceAction): string {
  if (!action) {
    return request;
  }

  const encoded = `${request}${PENDING_ACTION_MARKER}${JSON.stringify(action)}`;

  return encoded.length <= 3000 ? encoded : request;
}

function decodePendingAction(stored: string): { request: string; action?: AttendanceAction } {
  const idx = stored.indexOf(PENDING_ACTION_MARKER);

  if (idx < 0) {
    return { request: stored };
  }

  const baseRequest = stored.slice(0, idx);

  try {
    const parsed = JSON.parse(stored.slice(idx + PENDING_ACTION_MARKER.length)) as AttendanceAction;

    if (parsed && typeof parsed === 'object' && typeof parsed.kind === 'string') {
      return { request: baseRequest, action: parsed };
    }
  } catch {
    // Ignore malformed marker and fall back to plain request text.
  }

  return { request: baseRequest };
}

function formatEventHeading(event: Pick<AttendanceEvent, 'venue' | 'starts_at'>): string {
  const venue = event.venue ?? 'Событие';

  if (!event.starts_at) {
    return venue;
  }

  return `${venue} · ${formatTorontoDate(event.starts_at, { weekday: false })}, ${formatDateTime12h(event.starts_at)}`;
}

function formatGuestsCount(count: number): string {
  return `+${count} ${count === 1 ? 'гость' : count <= 4 ? 'гостя' : 'гостей'}`;
}

function formatAddedGuestsPhrase(count: number): string {
  if (count === 1) {
    return 'Добавлен 1 гость';
  }

  return `Добавлено ${count} ${count <= 4 ? 'гостя' : 'гостей'}`;
}

function formatRemovedGuestsPhrase(count: number): string {
  if (count === 1) {
    return 'Убран 1 гость';
  }

  return `Убрано ${count} ${count <= 4 ? 'гостя' : 'гостей'}`;
}

function formatImmediateResult(
  event: Pick<AttendanceEvent, 'venue' | 'starts_at'>,
  action: AttendanceAction,
  result: AttendanceResult,
): string {
  const header = formatEventHeading(event);
  const summary = attendanceMessage(result, action.kind);

  if (result.status !== 'changed') {
    if (result.status === 'not_present' && action.kind === 'manual_add_guests') {
      return `${header}\n\n${action.name} ещё не записан(а) на эту игру.`;
    }

    if (result.status === 'not_registered' && action.kind === 'add_guest') {
      const countHint =
        action.guests && action.guests > 1 ? ` и ${action.guests} гостей` : ' и гостя';

      return `${header}\n\nСначала запишитесь на игру (или напишите «Запиши меня${countHint}»).`;
    }

    if (result.status === 'full' && result.maxAttendees !== undefined) {
      const requestedSeats =
        action.kind === 'register' || action.kind === 'manual_add'
          ? 1 + (action.guests ?? 0)
          : action.kind === 'add_guest' || action.kind === 'manual_add_guests'
            ? (action.guests ?? 1)
            : 1;

      if (requestedSeats > 1) {
        const remaining = Math.max(0, result.maxAttendees - result.before);

        return `${header}\n\nНедостаточно свободных мест: осталось ${remaining} из ${result.maxAttendees}.`;
      }
    }

    if (
      result.status === 'no_guest' &&
      action.kind === 'manual_remove' &&
      action.guests !== undefined
    ) {
      const displayName = result.matchedName ?? action.name;

      return `${header}\n\nУ ${displayName} нет гостей для удаления.`;
    }

    return `${header}\n\n${summary}`;
  }

  const capacity =
    result.maxAttendees !== undefined ? ` (${result.after}/${result.maxAttendees})` : '';

  if (action.kind === 'register') {
    const addedCount = Math.max(1, result.after - result.before);

    if (result.alreadyRegisteredHost) {
      return `${header}\n\n✅ Вы уже записаны — ${formatAddedGuestsPhrase(addedCount).toLocaleLowerCase('ru-RU')}${capacity}.`;
    }

    if (addedCount > 1) {
      return `${header}\n\n✅ Вы записаны (${formatGuestsCount(addedCount - 1)})${capacity}.`;
    }

    return `${header}\n\n✅ ${summary}${capacity}`;
  }

  if (action.kind === 'add_guest') {
    const addedCount = Math.max(1, result.after - result.before);

    return `${header}\n\n✅ ${formatAddedGuestsPhrase(addedCount)}${capacity}.`;
  }

  if (action.kind === 'remove_guest') {
    const removedCount = Math.max(1, result.before - result.after);

    return `${header}\n\n✅ ${formatRemovedGuestsPhrase(removedCount)}${capacity}.`;
  }

  if (action.kind === 'manual_add') {
    const guestSuffix = action.guests ? ` (${formatGuestsCount(action.guests)})` : '';

    return `${header}\n\n✅ ${action.name}${guestSuffix} добавлен(а) на игру${capacity}.`;
  }

  if (action.kind === 'manual_add_guests') {
    const displayName = result.matchedName ?? action.name;
    const addedCount = Math.max(1, result.after - result.before);

    return `${header}\n\n✅ ${formatAddedGuestsPhrase(addedCount)} к ${displayName}${capacity}.`;
  }

  if (action.kind === 'manual_remove') {
    const displayName = result.matchedName ?? action.name;

    if (action.guests !== undefined) {
      const removedCount = Math.max(1, result.before - result.after);

      return `${header}\n\n✅ ${formatRemovedGuestsPhrase(removedCount)} у ${displayName}${capacity}.`;
    }

    const removedGuests = Math.max(0, result.before - result.after - 1);
    const guestSuffix = removedGuests > 0 ? ` и гости (${formatGuestsCount(removedGuests)})` : '';

    return `${header}\n\n✅ ${displayName}${guestSuffix} удалён(а) с игры${capacity}.`;
  }

  return `${header}\n\n✅ ${summary}${capacity}`;
}

async function rememberAttendanceEventContext(
  ctx: BotContext,
  actor: AttendanceActor,
  messageId: number,
  eventId: number,
): Promise<void> {
  if (!actor.adminSource || !messageId) {
    return;
  }

  try {
    let session = ctx.adminSession;

    if (!session) {
      const loaded = await adminSessions.load(
        actor.actorId,
        actor.chatId,
        undefined,
        actor.topicId,
      );

      if (loaded.organisation_id !== actor.organisationId) {
        return;
      }

      session = await adminSessions.change(loaded, { form: null });
      ctx.adminSession = session;
    }

    if (session.organisation_id !== actor.organisationId) {
      return;
    }

    await adminSessions.rememberPanel(session, messageId);
    await eventDiscovery.saveCard(
      {
        organisationId: actor.organisationId,
        actorId: actor.actorId,
        chatId: actor.chatId,
        topicId: actor.topicId,
        privateChat: actor.privateChat,
      },
      messageId,
      eventId,
    );
  } catch (error) {
    logger.warn('Could not persist active attendance event context', {
      error,
      operation: 'ai_attendance_context',
      eventId,
    });
  }
}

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

function tryResolvePendingManualFollowUp(
  previousRequest: string,
  followUpInput: string,
): AttendanceAction | null {
  const trimmed = followUpInput.trim();

  if (!trimmed || trimmed.length > 100 || /[\p{Cc}\p{Cf}]/u.test(trimmed)) {
    return null;
  }

  const prevLower = previousRequest.toLocaleLowerCase('ru-RU');
  const isRemove = /(?:убер|убрат|удал|исключ|вычерк|remove|delete)/u.test(prevLower);
  const isAdd = /(?:добав|запиш|запис|внес|add|register)/u.test(prevLower);

  if (isRemove && !isAdd) {
    return { kind: 'manual_remove', name: trimmed };
  }

  if (isAdd) {
    const parsed = parseNameAndGuests(trimmed);
    const name = normalizeRussianNameToNominative(parsed.name);

    if (!name) {
      return null;
    }

    // Also inherit explicit guest count from original request if follow-up gave only the name (e.g. "Алина").
    const prevGuestsMatch = previousRequest.match(
      /(?:\+\s*(\d{1,2})|(?:и|с|со|плюс)\s+(?:(?:е[её]|его|их|своих)\s+)?(\d{1,2})\s+(?:(?:е[её]|его|их|своих)\s+)?гост)/iu,
    );

    const inheritedGuests = prevGuestsMatch
      ? Number(prevGuestsMatch[1] ?? prevGuestsMatch[2])
      : undefined;

    const guests =
      parsed.guests ??
      (inheritedGuests !== undefined &&
      inheritedGuests >= 1 &&
      inheritedGuests <= MAX_GUESTS_PER_ACTION
        ? inheritedGuests
        : undefined);

    return guests ? { kind: 'manual_add', name, guests } : { kind: 'manual_add', name };
  }

  return null;
}

export async function handleAiAttendance(
  ctx: BotContext,
  intent: EventIntent,
  request: string,
  actor = currentActor(ctx),
  events?: AttendanceEvent[],
  knownNames: readonly string[] = [],
): Promise<boolean> {
  if (intent.action !== 'attendance' && intent.action !== 'clarify') {
    return false;
  }

  if (!actor) {
    throw new DraftInputError('Чат не настроен для регистрации.');
  }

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

  if (ctx.adminSession) {
    ctx.adminSession = await adminSessions.change(ctx.adminSession, { form: null });
  }

  // Bulk self-unregister across all active upcoming games for the current actor.
  if (
    intent.action === 'attendance' &&
    intent.attendance?.kind === 'unregister' &&
    intent.attendance.allUpcoming
  ) {
    if (intent.attendance.name) {
      throw new DraftInputError(
        'Эта операция относится только к вашей записи, без имени другого участника.',
      );
    }

    const existing = await attendanceReviews.get(actor);

    if (existing) {
      await attendanceReviews.cancel(actor, existing.id);
    }

    const registeredEvents = await attendance.upcomingRegisteredEvents(
      actor.organisationId,
      actor.actorId,
    );

    if (!registeredEvents.length) {
      await ctx.reply('У вас нет активных записей на предстоящие игры.', {
        message_thread_id: actor.topicId || undefined,
      });

      return true;
    }

    const removedLines: string[] = [];

    for (const ev of registeredEvents) {
      const result = await attendance.change({
        organisationId: actor.organisationId,
        eventId: ev.id,
        actorId: actor.actorId,
        actorName: `${ctx.from!.first_name} ${ctx.from!.last_name || ''}`.trim(),
        actorUsername: ctx.from!.username,
        requestKey: `ai-attendance:${ctx.me.id}:${ctx.update.update_id}:${ev.id}`,
        source: {
          chatId: Number(ev.chat_id),
          topicId: ev.topic_id,
          messageId: ev.message_id,
        },
        action: { kind: 'unregister' },
      });

      if (result.status === 'changed') {
        await updateAttendeeList(
          ctx,
          ev.id,
          Number(ev.chat_id),
          ev.message_id,
          actor.organisationId,
        );

        const removedGuests = Math.max(0, result.before - result.after - 1);
        const guestNote = removedGuests > 0 ? ` (${formatGuestsCount(removedGuests)})` : '';

        removedLines.push(`• ${formatEventHeading(ev)}${guestNote}`);
      }
    }

    if (!removedLines.length) {
      await ctx.reply('У вас нет активных записей на предстоящие игры.', {
        message_thread_id: actor.topicId || undefined,
      });

      return true;
    }

    const summaryHeader =
      removedLines.length === 1
        ? '✅ Ваша запись отменена:'
        : `✅ Ваша запись отменена на ${removedLines.length} играх:`;

    await ctx.reply(`${summaryHeader}\n${removedLines.join('\n')}`, {
      message_thread_id: actor.topicId || undefined,
    });

    return true;
  }

  const available = events ?? (await attendanceReviews.events(actor));

  const explicitSelected = intent.eventRef
    ? available[Number(intent.eventRef.slice(1)) - 1]
    : undefined;

  const missingManualName =
    actor.adminSource && intent.attendance?.kind.startsWith('manual_') && !intent.attendance.name;

  let action: AttendanceAction | undefined;
  let question: string | undefined;

  if (intent.action === 'attendance' && intent.attendance && !missingManualName) {
    try {
      action = attendanceAction(
        intent.attendance,
        actor.adminSource,
        `${ctx.from!.first_name} ${ctx.from!.last_name || ''}`.trim(),
        request,
        knownNames,
      );
    } catch (error) {
      if (!(error instanceof DraftInputError)) {
        throw error;
      }

      if (!actor.adminSource && intent.attendance.kind.startsWith('manual_')) {
        throw error;
      }

      question = error.message;
    }
  } else if (missingManualName) {
    question = 'Укажите имя участника.';
  }

  // If only one open registration exists and the user didn't specify another, resolve unambiguously.
  const selected =
    explicitSelected ?? (!intent.eventRef && available.length === 1 ? available[0] : undefined);

  // Execute unambiguous attendance actions immediately without asking "Да / Нет".
  if (selected && action && !question) {
    const existing = await attendanceReviews.get(actor);

    if (existing) {
      await attendanceReviews.cancel(actor, existing.id);
    }

    const result = await attendance.change({
      organisationId: actor.organisationId,
      eventId: selected.id,
      actorId: actor.actorId,
      actorName: `${ctx.from!.first_name} ${ctx.from!.last_name || ''}`.trim(),
      actorUsername: ctx.from!.username,
      requestKey: `ai-attendance:${ctx.me.id}:${ctx.update.update_id}`,
      source: {
        chatId: Number(selected.chat_id),
        topicId: selected.topic_id,
        messageId: selected.message_id,
      },
      action,
    });

    if (result.status === 'changed') {
      await updateAttendeeList(
        ctx,
        selected.id,
        Number(selected.chat_id),
        selected.message_id,
        actor.organisationId,
      );
    }

    const sent = await ctx.reply(formatImmediateResult(selected, action, result), {
      message_thread_id: actor.topicId || undefined,
    });

    await rememberAttendanceEventContext(ctx, actor, sent.message_id, selected.id);

    return true;
  }

  // Genuine ambiguity (multiple upcoming events) or missing participant name -> save pending review.
  const storedRequest = !selected && action ? encodePendingAction(request, action) : request;
  let review;

  try {
    review = await attendanceReviews.prepare(
      actor,
      storedRequest,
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

  const keyboard = new InlineKeyboard();
  const showEventChoices = !selected && available.length > 1 && Boolean(action) && !question;

  if (showEventChoices) {
    for (const candidate of available.slice(0, 5)) {
      keyboard
        .text(formatCompactEventButton(candidate), `aiatt:e:${review.id}:${candidate.id}`)
        .row();
    }
  }

  keyboard.text('✖ Отмена', `aiatt:n:${review.id}`);

  const text = showEventChoices
    ? 'Выберите игру:'
    : !available.length
      ? 'Открытых регистраций сейчас нет.'
      : `${question ?? 'Уточните событие или имя участника.'}${actor.privateChat ? '' : '\n\nОтветьте на это сообщение или нажмите «Отмена».'}`;

  const sent = await ctx.reply(text, {
    message_thread_id: actor.topicId || undefined,
    reply_markup: available.length ? keyboard : undefined,
  });

  if (available.length) {
    await attendanceReviews.message(actor, review.id, sent.message_id);
  } else {
    await attendanceReviews.cancel(actor, review.id);
  }

  return true;
}

export async function aiAttendanceCallback(ctx: BotContext): Promise<void> {
  const data = ctx.callbackQuery?.data || '';
  const match = /^aiatt:(y|n|e):([a-f0-9-]{36})(?::([1-9]\d{0,9}))?$/.exec(data);
  const messageId = ctx.callbackQuery?.message?.message_id;

  if (!match || !ctx.from || !ctx.chat || !messageId) {
    await ctx.answerCallbackQuery({ text: 'Некорректное действие.' }).catch(() => {});

    return;
  }

  const [, choice, reviewId, pickedEventIdRaw] = match;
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
        .editMessageText('Действие отменено.', {
          reply_markup: { inline_keyboard: [] },
        })
        .catch(() => {});

      return;
    }

    const resolvedAction = review.action ?? decodePendingAction(review.request).action;

    const targetEventId =
      choice === 'e' && pickedEventIdRaw ? Number(pickedEventIdRaw) : review.event_id;

    if (!resolvedAction || !targetEventId) {
      throw new DraftInputError('Сначала уточните действие и событие.');
    }

    const event = (await attendanceReviews.events(actor, undefined, targetEventId)).find(
      (row) => row.id === targetEventId,
    );

    if (!event) {
      throw new DraftInputError('Регистрация события недоступна.');
    }

    if (choice === 'e') {
      await attendanceReviews.cancel(actor, review.id);
    }

    const result = await attendance.change({
      organisationId: actor.organisationId,
      eventId: event.id,
      actorId: actor.actorId,
      actorName: `${ctx.from.first_name} ${ctx.from.last_name || ''}`.trim(),
      actorUsername: ctx.from.username,
      requestKey:
        choice === 'e' ? `ai-attendance:${review.id}:${event.id}` : `ai-attendance:${review.id}`,
      source: {
        chatId: Number(event.chat_id),
        topicId: event.topic_id,
        messageId: event.message_id,
      },
      action: resolvedAction,
      ...(choice === 'y' ? { review: { id: review.id, actor, messageId } } : {}),
    });

    const summary = attendanceMessage(result, resolvedAction.kind);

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
      .editMessageText(formatImmediateResult(event, resolvedAction, result), {
        reply_markup: { inline_keyboard: [] },
      })
      .catch(() => {});

    await rememberAttendanceEventContext(ctx, actor, messageId, event.id);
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
      .editMessageText(message, {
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
          (ctx.chat?.type === 'private' && !responding && isDirectProfileNicknameRequest(input)) ||
          (actor.adminSource && !responding && isStandaloneCommand(input)))
      ) {
        await attendanceReviews.cancel(actor, review.id);
        review = undefined;

        if (
          mode === 'review' ||
          actor.adminSource ||
          (ctx.chat?.type === 'private' && isDirectProfileNicknameRequest(input))
        ) {
          await next();

          return;
        }
      }

      if (
        review &&
        (responding || (ctx.chat?.type === 'private' && !review.action)) &&
        no.test(input)
      ) {
        await attendanceReviews.cancel(actor, review.id);

        if (reply) {
          await ctx.api
            .editMessageReplyMarkup(actor.chatId, reply.message_id, {
              reply_markup: { inline_keyboard: [] },
            })
            .catch(() => {});
        }

        await ctx.reply('Действие отменено.', { message_thread_id: actor.topicId || undefined });

        return;
      }

      if (responding && review && reply && yes.test(input)) {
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

        const sent = await ctx.reply(formatImmediateResult(event, review.action, result), {
          message_thread_id: actor.topicId || undefined,
        });

        await rememberAttendanceEventContext(ctx, actor, sent.message_id, event.id);

        return;
      }

      // Direct deterministic resolution when admin replies with a participant name (e.g. "Алина") to a pending manual_add/manual_remove clarification.
      if (
        actor.adminSource &&
        review &&
        !review.action &&
        !decodePendingAction(review.request).action &&
        (responding || ctx.chat?.type === 'private')
      ) {
        const directFollowUp = tryResolvePendingManualFollowUp(review.request, input);

        if (directFollowUp) {
          const events = await attendanceReviews.events(
            actor,
            undefined,
            review.event_id ?? undefined,
          );

          const idx = review.event_id
            ? events.findIndex((row) => row.id === review.event_id)
            : events.length === 1
              ? 0
              : -1;

          await handleAiAttendance(
            ctx,
            {
              action: 'attendance',
              venueRef: null,
              eventRef: idx >= 0 ? `E${idx + 1}` : null,
              date: null,
              endDate: null,
              startTime: null,
              endTime: null,
              missing: null,
              attendance:
                directFollowUp.kind === 'manual_add'
                  ? {
                      kind: 'manual_add',
                      name: directFollowUp.name,
                      ...(directFollowUp.guests ? { guests: directFollowUp.guests } : {}),
                    }
                  : { kind: 'manual_remove', name: (directFollowUp as { name: string }).name },
            },
            `${review.request}\nУточнение: ${input}`,
            actor,
            events,
          );

          return;
        }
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

      const cleanInput = sanitizeNlInput(input);

      if (!cleanInput) {
        return;
      }

      assertSafeNlInputLength(cleanInput);

      if (isDirectPromptInjection(cleanInput)) {
        throw new DraftInputError(
          'Запросите одно действие: запись, отмену записи или добавление/удаление одного гостя.',
        );
      }

      const baseReviewRequest = review ? decodePendingAction(review.request).request : '';

      const request =
        responding ||
        (actor.adminSource && review && !review.action && ctx.chat?.type === 'private')
          ? `${baseReviewRequest}\nУточнение: ${cleanInput}`
          : cleanInput;

      if (request.length > 3000) {
        throw new DraftInputError('Запрос слишком длинный.');
      }

      aiRateLimiter.consume(actor.actorId, actor.adminSource);

      try {
        progressId = (
          await ctx.reply('⏳ Обрабатываю запрос… Пожалуйста, подождите.', {
            message_thread_id: actor.topicId || undefined,
            disable_notification: true,
          })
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

      const actorProfile = await Promise.resolve(playerProfiles.get(actor.actorId)).catch(() => ({
        nickname: null,
      }));
      const recentTurns = conversationMemory.getRecent(actor.chatId, actor.actorId);

      const rawIntent = await interpretEvent(config, request, {
        participantOnly: !actor.adminSource,
        actor: {
          name: sanitizeNlInput(`${ctx.from!.first_name} ${ctx.from!.last_name || ''}`),
          nickname: actorProfile?.nickname ? sanitizeNlInput(actorProfile.nickname) : null,
          username: ctx.from!.username ? sanitizeNlInput(ctx.from!.username) : null,
        },
        ...(recentTurns.length ? { recentTurns } : {}),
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

      const intent = enforceIntentRbac(rawIntent, actor.adminSource ? 'admin' : 'participant');

      if (intent.action === 'greeting') {
        await ctx.reply(SAFE_GREETING_REPLY, { message_thread_id: actor.topicId || undefined });

        return;
      }

      if (intent.action !== 'attendance' && intent.action !== 'clarify') {
        throw new DraftInputError(
          'Запросите одно действие: запись, отмену записи или добавление/удаление одного гостя. Управление — в настроенном admin-чате; профиль — в личном чате.',
        );
      }

      await handleAiAttendance(ctx, intent, request, actor, events);

      if (intent.action === 'attendance') {
        conversationMemory.record(actor.chatId, actor.actorId, {
          user: cleanInput,
          botAction: `attendance:${intent.attendance?.kind ?? 'unknown'}`,
          eventRefHint: intent.eventRef,
        });
      }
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
