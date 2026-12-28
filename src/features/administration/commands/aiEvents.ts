import { InlineKeyboard } from 'grammy';
import type { BotContext } from '../../../types/index';
import type { AppConfig } from '../../../config/config';
import { interpretEvent } from '../../../ai/gemini';
import { AiError, type EventIntent } from '../../../ai/eventIntent';
import {
  aiRateLimiter,
  assertSafeNlInputLength,
  enforceIntentRbac,
  isDirectPromptInjection,
  SAFE_UNSUPPORTED_REPLY,
  sanitizeNlInput,
} from '../../../ai/aiGuardrails';
import { conversationMemory } from '../../../ai/conversationMemory';
import { toAdminAction } from '../adminActions';
import { organisations } from '../../organisations/organisations';
import { adminSessions } from '../adminSessions';
import { eventDiscovery } from '../../events/eventDiscovery';
import { buildReplyMessageRef } from '../../events/replyEventResolver';
import { DraftInputError } from '../../../utils/input';
import { source, useSession, actor, button } from '../menu/context';
import { mentionsBot } from '../../../utils/botMention';
import { logger } from '../../../utils/logger';
import { isDirectProfileNicknameRequest } from '../../profiles/commands/aiProfile';
import { confirmConversation, continuationRequest } from './aiConversation';
import { loadAiContext } from './aiContext';
import { dispatchAiAction } from './aiAdminActions';
import { handleAiQuestions } from './aiQuestions';
import { formTitle, isFormDirty } from './quickSchedule';
import { isNextEventFollowUp, resolveNextUpcomingEvent } from '../../events/nlEventParser';
import type { EventCard } from '../../events/eventDiscoveryService';
import type { ConversationTurn } from '../../../ai/conversationMemory';

function describeBotAction(intent: EventIntent): string {
  if (intent.action === 'attendance' && intent.attendance) {
    const detail = [
      intent.attendance.kind,
      intent.attendance.name ?? '',
      intent.attendance.guests ? `+${intent.attendance.guests}` : '',
      intent.attendance.allUpcoming ? 'allUpcoming' : '',
    ]
      .filter(Boolean)
      .join(' ');

    return `attendance:${detail}`;
  }

  if (intent.action === 'attendance_query' && intent.attendanceQuery) {
    return `attendance_query:${intent.attendanceQuery.kind}`;
  }

  return intent.action;
}

function storedEventHint(hint: string | null, candidates: readonly EventCard[]): string | null {
  const eventId = previousEventIdFromHint(hint, candidates);

  return eventId === null ? hint : `id:${eventId}`;
}

function previousEventIdFromHint(
  hint: string | null | undefined,
  candidates: readonly EventCard[],
): number | null {
  if (!hint) {
    return null;
  }

  const stored = /^id:(\d+)$/u.exec(hint);

  if (stored) {
    return Number(stored[1]);
  }

  const ref = /^E([1-9]\d*)$/u.exec(hint);

  if (ref) {
    return candidates[Number(ref[1]) - 1]?.id ?? null;
  }

  return null;
}

function lastRememberedEvent(
  turns: readonly ConversationTurn[],
  candidates: readonly EventCard[],
): { eventId: number; kind: 'summary' | 'roster' | 'history' | 'cancellations' } | null {
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index];
    const eventId = previousEventIdFromHint(turn.eventRefHint, candidates);

    if (eventId === null) {
      continue;
    }

    const query = /^attendance_query:(summary|roster|history|cancellations)$/u.exec(turn.botAction);

    const kind =
      query?.[1] === 'summary' ||
      query?.[1] === 'roster' ||
      query?.[1] === 'history' ||
      query?.[1] === 'cancellations'
        ? query[1]
        : 'roster';

    return { eventId, kind };
  }

  return null;
}

function rosterWalkVisitedIds(
  turns: readonly ConversationTurn[],
  candidates: readonly EventCard[],
): Set<number> {
  const visited = new Set<number>();
  let start = -1;

  for (let index = turns.length - 1; index >= 0; index -= 1) {
    if (previousEventIdFromHint(turns[index].eventRefHint, candidates) !== null) {
      start = index;
      break;
    }
  }

  if (start < 0) {
    return visited;
  }

  for (let index = start; index >= 0; index -= 1) {
    const turn = turns[index];
    const eventId = previousEventIdFromHint(turn.eventRefHint, candidates);

    if (eventId !== null) {
      visited.add(eventId);
    }

    if (!isNextEventFollowUp(turn.user)) {
      break;
    }
  }

  return visited;
}

function queryIntent(
  kind: 'summary' | 'roster' | 'history' | 'cancellations',
  eventRef: string | null,
): EventIntent {
  return {
    action: 'attendance_query',
    venueRef: null,
    eventRef,
    date: null,
    endDate: null,
    startTime: null,
    endTime: null,
    missing: null,
    attendanceQuery: { kind, page: 0 },
  };
}

export function aiEvents(config: AppConfig['ai'], mode: 'all' | 'review' | 'intent' = 'all') {
  return async (ctx: BotContext, next: () => Promise<void>): Promise<void> => {
    const rawInput = ctx.message?.text?.trim();
    let session = ctx.adminSession;
    const reply = ctx.message?.reply_to_message;

    const addressed =
      ctx.chat?.type === 'private' || mentionsBot(ctx) || reply?.from?.id === ctx.me.id;

    if (!rawInput || rawInput.startsWith('/') || !addressed || session?.form?.field) {
      await next();

      return;
    }

    if (mode === 'review' && !session?.form?.ai) {
      await next();

      return;
    }

    if (
      mode === 'review' &&
      ctx.chat?.type === 'private' &&
      !reply &&
      isDirectProfileNicknameRequest(rawInput)
    ) {
      await next();

      return;
    }

    if ((mode === 'intent' && !config) || (!config && !session?.form?.ai)) {
      await next();

      return;
    }

    const input = sanitizeNlInput(rawInput);

    if (!input) {
      await next();

      return;
    }

    let progressId: number | undefined;

    try {
      const user = source(ctx);

      if (!session) {
        throw new DraftInputError(
          'Сначала откройте личный чат или настроенный чат администраторов.',
        );
      }

      if (
        session.actor_id !== String(user.actorId) ||
        session.chat_id !== String(user.chatId) ||
        (session.topic_id ?? 0) !== user.topicId ||
        (ctx.destination && ctx.destination.organisation_id !== session.organisation_id)
      ) {
        throw new DraftInputError('Нет доступа: нужны права администратора организации.');
      }

      const permitted = ctx.chat?.type === 'private' ? await organisations.list(user.actorId) : [];

      const appAdmin =
        ctx.chat?.type === 'private' && (await organisations.isAppAdmin(user.actorId));

      const scoped =
        session.organisation_id !== null &&
        (await organisations.canManage(user.actorId, session.organisation_id));

      const selectedOrganisationId = session.organisation_id;

      const allowedOrganisations = permitted.filter(
        (org) => scoped || org.id !== selectedOrganisationId,
      );

      if (
        !scoped &&
        (ctx.chat?.type !== 'private' || (!allowedOrganisations.length && !appAdmin))
      ) {
        throw new DraftInputError('Нет доступа: нужны права администратора организации.');
      }

      useSession(ctx, session);
      const owner = scoped ? actor(session) : undefined;

      const responding = Boolean(
        (scoped || session.organisation_id === null) &&
        session.form?.ai &&
        reply?.from?.id === ctx.me.id &&
        reply.message_id === session.form.ai.messageId,
      );

      if (await confirmConversation(ctx, session, input, responding, scoped)) {
        return;
      }

      if (!config) {
        throw new AiError('ai_unavailable');
      }

      assertSafeNlInputLength(input);

      if (isDirectPromptInjection(input)) {
        logger.warn('Blocked direct prompt-injection attempt before AI provider call', {
          operation: 'ai_injection_blocked',
          userId: user.actorId,
        });
        await ctx.reply(SAFE_UNSUPPORTED_REPLY, {
          message_thread_id: user.topicId || undefined,
        });

        return;
      }

      if (session.form && !session.form.ai) {
        if (!isFormDirty(session.form)) {
          session = await adminSessions.change(session, { form: null });
          useSession(ctx, session);
        } else {
          await ctx.reply(
            `У вас есть незавершённый черновик «${formTitle(session.form)}». Продолжите его или отмените, чтобы отправить запрос ИИ.`,
            {
              message_thread_id: user.topicId || undefined,
              reply_markup: new InlineKeyboard()
                .text('📝 Продолжить черновик', button(session, 'resume'))
                .row()
                .text('✖ Отменить', button(session, 'cancel')),
            },
          );

          return;
        }
      }

      const replyingToBotEvent = Boolean(
        owner &&
        reply &&
        reply.from?.id === ctx.me.id &&
        !responding &&
        (await eventDiscovery.lookup(
          owner,
          reply.message_id,
          buildReplyMessageRef(reply, ctx.me.id),
        )),
      );

      if (
        ctx.chat?.type !== 'private' &&
        session.form?.ai &&
        reply?.from?.id === ctx.me.id &&
        !responding &&
        !mentionsBot(ctx) &&
        !replyingToBotEvent
      ) {
        throw new DraftInputError(
          'Вопрос устарел. Ответьте на последний вопрос бота или начните новый запрос с упоминания.',
        );
      }

      const { request, referenceTime, refiningDraft } = continuationRequest(
        session,
        input,
        responding,
        ctx.chat?.type === 'private',
        replyingToBotEvent,
      );

      if (!scoped && session.organisation_id !== null && ctx.chat?.type === 'private') {
        session = await adminSessions.change(session, { organisationId: null, form: null });
        useSession(ctx, session);
      }

      aiRateLimiter.consume(user.actorId, true);

      try {
        const progress = await ctx.reply('⏳ Обрабатываю запрос… Пожалуйста, подождите.', {
          message_thread_id: user.topicId || undefined,
          disable_notification: true,
        });

        progressId = progress.message_id;
      } catch (error) {
        logger.warn('AI processing message could not be sent; request continues', {
          error,
          operation: 'ai_progress',
          updateId: ctx.update.update_id,
        });
      }

      const context = await loadAiContext(ctx, {
        session,
        owner,
        allowedOrganisations,
        appAdmin,
        request,
        referenceTime,
        topicId: user.topicId,
      });

      if (owner && !refiningDraft && isNextEventFollowUp(input)) {
        const recent = conversationMemory.getRecent(user.chatId, user.actorId);
        const remembered = lastRememberedEvent(recent, context.candidates);

        const next = resolveNextUpcomingEvent(
          context.candidates,
          remembered?.eventId ?? null,
          rosterWalkVisitedIds(recent, context.candidates),
        );
        const kind = remembered?.kind ?? 'roster';

        if (next.status === 'none') {
          await ctx.reply('Следующей предстоящей игры нет.', {
            message_thread_id: user.topicId || undefined,
          });

          return;
        }

        if (next.status === 'ambiguous') {
          await handleAiQuestions(
            ctx,
            session,
            queryIntent(kind, null),
            context.candidates,
            request,
          );

          return;
        }

        const eventIndex = context.candidates.findIndex((event) => event.id === next.event.id);
        const eventRef = eventIndex >= 0 ? `E${eventIndex + 1}` : null;

        await handleAiQuestions(
          ctx,
          session,
          queryIntent(kind, eventRef),
          context.candidates,
          request,
        );
        conversationMemory.record(user.chatId, user.actorId, {
          user: input,
          botAction: `attendance_query:${kind}`,
          eventRefHint: `id:${next.event.id}`,
        });

        return;
      }

      const rawIntent = await interpretEvent(config, request, context.choices);
      const safeIntent = enforceIntentRbac(rawIntent, 'admin');
      const intent = toAdminAction(safeIntent);

      await dispatchAiAction(ctx, session, intent, context, request, referenceTime, {
        latestInput: input,
        refiningDraft,
      });

      if (safeIntent.action !== 'unsupported') {
        conversationMemory.record(user.chatId, user.actorId, {
          user: input,
          botAction: describeBotAction(safeIntent),
          eventRefHint: storedEventHint(
            safeIntent.eventRef ?? context.choices.contextEventRef ?? null,
            context.candidates,
          ),
        });
      }
    } catch (error) {
      logger.warn('AI administration request rejected or failed', {
        error,
        operation: 'ai_administration',
        updateId: ctx.update.update_id,
      });
      await ctx.reply(
        error instanceof DraftInputError ||
          (error instanceof Error &&
            ['Нет доступа', 'Нельзя удалить последнего администратора организации'].includes(
              error.message,
            ))
          ? error.message
          : error instanceof AiError && error.code === 'ai_rate_limited'
            ? 'Слишком много запросов подряд — подождите пару секунд и повторите или используйте /menu.'
            : error instanceof AiError && error.code === 'ai_quota'
              ? 'Лимит бесплатного ИИ исчерпан. Попробуйте позже или используйте /menu.'
              : error instanceof AiError && error.code === 'ai_configuration'
                ? 'Gemini отклонил запрос. Администратору приложения нужно проверить API-ключ и доступ к модели. Пока используйте /menu.'
                : error instanceof AiError && error.code === 'ai_invalid_response'
                  ? 'Не удалось разобрать запрос. Уточните нужное действие; данные не изменены.'
                  : 'ИИ сейчас недоступен. Попробуйте позже или используйте /menu.',
        { message_thread_id: ctx.adminActor?.topicId || ctx.destination?.topic_id || undefined },
      );
    } finally {
      if (progressId !== undefined && ctx.chat) {
        try {
          await ctx.api.deleteMessage(ctx.chat.id, progressId);
        } catch (error) {
          logger.warn('AI processing message could not be removed; result is retained', {
            error,
            operation: 'ai_progress_cleanup',
            updateId: ctx.update.update_id,
          });
        }
      }
    }
  };
}
