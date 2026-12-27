import { InlineKeyboard } from 'grammy';
import type { BotContext } from '../../../types/index';
import type { AppConfig } from '../../../config/config';
import { interpretEvent } from '../../../ai/gemini';
import { AiError, type EventIntent } from '../../../ai/eventIntent';
import { toAdminAction } from '../adminActions';
import { organisations } from '../../organisations/organisations';
import { adminSessions } from '../adminSessions';
import { eventDiscovery } from '../../events/eventDiscovery';
import { buildReplyMessageRef } from '../../events/replyEventResolver';
import {
  extractBroadcastText,
  extractExplicitDates,
  matchDirectCancelRequest,
  matchDirectClubSettingsQuery,
  matchDirectDeleteVenueRequest,
  matchDirectRosterMutation,
  matchDirectRosterQuery,
  matchDirectSelfAttendance,
  matchVenueFromText,
} from '../../events/nlEventParser';
import { torontoDate } from '../../events/eventDraftValues';
import { DraftInputError } from '../../../utils/input';
import { source, useSession, actor, button } from '../menu/context';
import { mentionsBot } from '../../../utils/botMention';
import { logger } from '../../../utils/logger';
import { confirmConversation, continuationRequest } from './aiConversation';
import { loadAiContext, type AiContext } from './aiContext';
import { dispatchAiAction } from './aiAdminActions';
import { formTitle, isFormDirty } from './quickSchedule';

function emptyIntentFields(): Omit<EventIntent, 'action'> {
  return {
    venueRef: null,
    eventRef: null,
    date: null,
    endDate: null,
    startTime: null,
    endTime: null,
    missing: null,
  };
}

function deterministicFallbackIntent(
  input: string,
  context: AiContext,
  referenceDate: string,
): EventIntent | null {
  const deleteVenue = matchDirectDeleteVenueRequest(input);

  if (deleteVenue.matched) {
    const matched = deleteVenue.venueQuery
      ? matchVenueFromText(deleteVenue.venueQuery, context.venues)
      : [];

    const venueRef =
      matched.length === 1
        ? `V${context.venues.findIndex((row) => row.id === matched[0].id) + 1}`
        : null;

    return {
      ...emptyIntentFields(),
      action: 'delete_venue',
      venueRef,
    };
  }

  const clubSettings = matchDirectClubSettingsQuery(input, referenceDate);

  if (clubSettings.matched && clubSettings.action) {
    return {
      ...emptyIntentFields(),
      action: clubSettings.action,
      deliveryScope: 'org',
    };
  }

  const rosterQuery = matchDirectRosterQuery(input);

  if (rosterQuery.matched) {
    return {
      ...emptyIntentFields(),
      action: 'attendance_query',
      attendanceQuery: { kind: 'roster', page: 0 },
    };
  }

  const selfAttendance = matchDirectSelfAttendance(input);

  if (selfAttendance.matched && selfAttendance.kind) {
    return {
      ...emptyIntentFields(),
      action: 'attendance',
      attendance: { kind: selfAttendance.kind },
    };
  }

  const rosterMutation = matchDirectRosterMutation(input);

  if (rosterMutation.matched && rosterMutation.kind && rosterMutation.name) {
    return {
      ...emptyIntentFields(),
      action: 'attendance',
      attendance: {
        kind: rosterMutation.kind,
        name: rosterMutation.name,
        ...(rosterMutation.guests ? { guests: rosterMutation.guests } : {}),
      },
    };
  }

  const broadcastText = extractBroadcastText(input);

  if (broadcastText) {
    return {
      ...emptyIntentFields(),
      action: 'notify_attendees',
      broadcast: { text: broadcastText },
    };
  }

  return null;
}

function refineIntentWithDeterministicParsers(
  raw: EventIntent,
  input: string,
  context: AiContext,
  refiningDraft: boolean,
  referenceDate: string,
): EventIntent {
  if (refiningDraft) {
    return raw;
  }

  // If Gemini returned unsupported/clarify for a clear Russian roster query, roster add/remove, club settings query, or venue delete, recover cleanly.
  if (
    raw.action === 'unsupported' ||
    (raw.action === 'clarify' &&
      !raw.eventPatch &&
      !raw.venuePatch &&
      !raw.settingsPatch &&
      !raw.broadcast &&
      !raw.setup)
  ) {
    const fallback = deterministicFallbackIntent(input, context, referenceDate);

    if (fallback) {
      return fallback;
    }
  }

  // Ensure "+N" / "и N ее гостей" on manual_add and partial guest counts on manual_remove are never dropped or misclassified by the LLM.
  if (raw.action === 'attendance' && raw.attendance) {
    const mutation = matchDirectRosterMutation(input);

    if (
      raw.attendance.kind === 'manual_add' &&
      !raw.attendance.guests &&
      mutation.matched &&
      mutation.kind === 'manual_add' &&
      mutation.guests
    ) {
      return {
        ...raw,
        attendance: {
          ...raw.attendance,
          name: mutation.name ?? raw.attendance.name,
          guests: mutation.guests,
        },
      };
    }

    if (
      (raw.attendance.kind === 'manual_remove' || raw.attendance.kind === 'remove_guest') &&
      mutation.matched &&
      mutation.kind === 'manual_remove' &&
      mutation.guests &&
      mutation.name
    ) {
      return {
        ...raw,
        attendance: {
          kind: 'manual_remove',
          name: mutation.name,
          guests: mutation.guests,
        },
      };
    }
  }

  // Ensure inline broadcast text is extracted if the LLM left broadcast null or mismatched casing.
  if (raw.action === 'notify_attendees' && !raw.broadcast) {
    const extracted = extractBroadcastText(input);

    if (extracted) {
      return {
        ...raw,
        broadcast: { text: extracted },
      };
    }
  }

  return raw;
}

export function aiEvents(config: AppConfig['ai'], mode: 'all' | 'review' | 'intent' = 'all') {
  return async (ctx: BotContext, next: () => Promise<void>): Promise<void> => {
    const input = ctx.message?.text?.trim();
    let session = ctx.adminSession;
    const reply = ctx.message?.reply_to_message;

    const addressed =
      ctx.chat?.type === 'private' || mentionsBot(ctx) || reply?.from?.id === ctx.me.id;

    if (!input || input.startsWith('/') || !addressed || session?.form?.field) {
      await next();

      return;
    }

    if (mode === 'review' && !session?.form?.ai) {
      await next();

      return;
    }

    if ((mode === 'intent' && !config) || (!config && !session?.form?.ai)) {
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

      const referenceDate = torontoDate(new Date(referenceTime));

      const directCancel = !refiningDraft
        ? matchDirectCancelRequest(input, Boolean(context.choices.repliedEventRef))
        : { matched: false, explicitEventId: null };

      const directDeterministic =
        !refiningDraft && !responding && owner && !directCancel.matched
          ? deterministicFallbackIntent(input, context, referenceDate)
          : null;

      const hasExplicitDateInInput = extractExplicitDates(input, referenceDate, 'lookup').some(
        (entry) => Boolean(entry.iso) && !entry.invalid,
      );

      // Fast-path unambiguous deterministic intents without burning LLM quota.
      const useDirectDeterministic =
        directDeterministic !== null &&
        (directDeterministic.action === 'delete_venue' ||
          directDeterministic.action === 'show_notifications' ||
          directDeterministic.action === 'show_pins' ||
          directDeterministic.action === 'notify_attendees' ||
          (directDeterministic.action === 'attendance_query' &&
            (hasExplicitDateInInput ||
              /(?:новый|текущий|актуальный|обновл[её]нный)\s+состав|^\s*(?:и|а|теперь)\s+покажи\s+(?:новый\s+)?состав/iu.test(
                input,
              ))) ||
          (directDeterministic.action === 'attendance' &&
            (directDeterministic.attendance?.kind === 'manual_remove' ||
              directDeterministic.attendance?.kind === 'register' ||
              directDeterministic.attendance?.kind === 'unregister' ||
              directDeterministic.attendance?.kind === 'add_guest' ||
              directDeterministic.attendance?.kind === 'remove_guest' ||
              Boolean(directDeterministic.attendance?.guests) ||
              hasExplicitDateInInput)));

      let intent: ReturnType<typeof toAdminAction>;

      if (directCancel.matched && owner) {
        let cancelEventRef: string | null = null;

        if (directCancel.explicitEventId !== null) {
          let existingIndex = context.candidates.findIndex(
            (row) => row.id === directCancel.explicitEventId,
          );

          if (existingIndex < 0) {
            try {
              const found = await eventDiscovery.event(owner, directCancel.explicitEventId);

              context.candidates.unshift(found);
              existingIndex = 0;
            } catch {
              throw new DraftInputError(
                'Событие не найдено. Укажите его дату и площадку или ответьте на сообщение об игре.',
              );
            }
          }

          cancelEventRef = `E${existingIndex + 1}`;
        }

        intent = toAdminAction({
          ...emptyIntentFields(),
          action: 'cancel_event',
          eventRef: cancelEventRef,
        });
      } else if (useDirectDeterministic && directDeterministic) {
        intent = toAdminAction(directDeterministic);
      } else {
        let rawIntent: EventIntent;

        try {
          rawIntent = await interpretEvent(config, request, context.choices);
        } catch (error) {
          if (error instanceof AiError && error.code === 'ai_invalid_response' && !refiningDraft) {
            const fallback = deterministicFallbackIntent(input, context, referenceDate);

            if (fallback) {
              rawIntent = fallback;
            } else {
              throw error;
            }
          } else {
            throw error;
          }
        }

        intent = toAdminAction(
          refineIntentWithDeterministicParsers(
            rawIntent,
            input,
            context,
            refiningDraft,
            referenceDate,
          ),
        );
      }

      await dispatchAiAction(ctx, session, intent, context, request, referenceTime, {
        latestInput: input,
        refiningDraft,
      });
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
            ? 'Слишком много запросов подряд — подождите пару секунд и повторите.'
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
