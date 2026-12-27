import { InlineKeyboard } from 'grammy';
import type { BotContext } from '../../../types/index';
import type { AppConfig } from '../../../config/config';
import { interpretEvent } from '../../../ai/gemini';
import { AiError } from '../../../ai/eventIntent';
import { toAdminAction } from '../adminActions';
import { organisations } from '../../organisations/organisations';
import { adminSessions } from '../adminSessions';
import { eventDiscovery } from '../../events/eventDiscovery';
import {
  extractReplyMessageText,
  matchDirectCancelEventRequest,
} from '../../events/replyEventResolver';
import { DraftInputError } from '../../../utils/input';
import { source, useSession, actor, button } from '../menu/context';
import { mentionsBot } from '../../../utils/botMention';
import { logger } from '../../../utils/logger';
import { confirmConversation, continuationRequest } from './aiConversation';
import { loadAiContext } from './aiContext';
import { dispatchAiAction } from './aiAdminActions';
import { formTitle, isFormDirty } from './quickSchedule';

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
        (await eventDiscovery.lookup(owner, reply.message_id, {
          text: extractReplyMessageText(reply),
          fromBot: true,
        })),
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

      const { request, referenceTime } = continuationRequest(
        session,
        input,
        responding,
        ctx.chat?.type === 'private' && !replyingToBotEvent,
      );

      if (!scoped && session.organisation_id !== null && ctx.chat?.type === 'private') {
        session = await adminSessions.change(session, { organisationId: null, form: null });
        useSession(ctx, session);
      }

      try {
        const text = '⏳ Обрабатываю запрос… Пожалуйста, подождите.';

        const progress = await ctx.reply(
          ctx.chat?.type === 'private' ? text : `${ctx.from!.first_name} · ${text}`,
          {
            message_thread_id: user.topicId || undefined,
            disable_notification: true,
          },
        );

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

      const directCancel = matchDirectCancelEventRequest(
        input,
        Boolean(context.choices.repliedEventRef),
      );

      let intent: ReturnType<typeof toAdminAction>;

      if (directCancel.matched && owner) {
        let cancelEventRef = context.choices.repliedEventRef ?? context.choices.contextEventRef;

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
          action: 'cancel_event',
          venueRef: null,
          eventRef: cancelEventRef ?? null,
          date: null,
          endDate: null,
          startTime: null,
          endTime: null,
          missing: null,
        });
      } else {
        intent = toAdminAction(await interpretEvent(config, request, context.choices));
      }

      await dispatchAiAction(ctx, session, intent, context, request, referenceTime);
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
