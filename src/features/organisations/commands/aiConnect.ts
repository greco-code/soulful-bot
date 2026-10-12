import { DraftInputError } from '../../../utils/input';
import type { AppConfig } from '../../../config/config';
import type { BotContext } from '../../../types/index';
import { adminSessions } from '../../administration/adminSessions';
import { organisations } from '../organisations';
import { checkTelegramBinding } from '../telegramBinding';

import { mentionsBot } from '../../../utils/botMention';
import { chatTopic } from '../organisation';
import { logger } from '../../../utils/logger';

// A new chat is trusted only from its Telegram update. Continue setup privately.
export function aiConnect(config: AppConfig['ai']) {
  return async (ctx: BotContext, next: () => Promise<void>): Promise<void> => {
    const text = ctx.message?.text;

    if (
      !config ||
      ctx.chat?.type === 'private' ||
      ctx.adminSession ||
      !ctx.from ||
      !ctx.chat ||
      !text ||
      text.startsWith('/') ||
      !mentionsBot(ctx) ||
      !/(подключ|назнач|привяз|чат|групп|тем[ау]|connect|bind|chat|group|topic)/i.test(text)
    ) {
      await next();

      return;
    }

    try {
      const session = await adminSessions.load(ctx.from.id, ctx.from.id);

      if (
        session.organisation_id === null ||
        !(await organisations.canManage(ctx.from.id, session.organisation_id))
      ) {
        throw new DraftInputError(
          'Сначала выберите организацию в личном чате с ботом: «Выбери организацию Название».',
        );
      }

      if (session.form) {
        throw new DraftInputError(
          'В личном чате есть незавершённая форма. Завершите или отмените её перед подключением.',
        );
      }

      const target = {
        chatId: ctx.chat.id,
        topicId: chatTopic(ctx),
        title: 'title' in ctx.chat ? ctx.chat.title : 'Чат',
      };

      await checkTelegramBinding(ctx.api, ctx.from.id, ctx.me.id, target);

      const current = await adminSessions.change(session, {
        newForm: true,
        form: {
          kind: 'defaults',
          field: null,
          values: {},
          ai: { request: text, connectTarget: target },
        },
      });

      const sent = await ctx.api.sendMessage(
        ctx.from.id,
        `Запрос подключения из чата: ${target.title}${target.topicId ? ' · тема исходного сообщения' : ''}\n\n${text}\n\nОтветьте «продолжить», чтобы проверить настройки. Затем бот покажет предпросмотр для подтверждения. Ответьте «нет», чтобы отменить.`,
      );

      await adminSessions.rememberPanel(current, sent.message_id);
      await adminSessions.rememberAiMessage(current, sent.message_id);
      await ctx.reply(
        'Продолжите подключение в личном чате с ботом — там отправлен запрос проверки. До подтверждения назначение не изменяется.',
        { message_thread_id: target.topicId || undefined },
      );
    } catch (error) {
      logger.warn('AI chat connection handoff rejected or failed', {
        error,
        operation: 'ai_connection',
        updateId: ctx.update.update_id,
      });
      await ctx.reply(
        error instanceof DraftInputError
          ? error.message
          : 'Не удалось начать подключение. Проверьте личный чат с ботом, права пользователя/бота и повторите запрос.',
        { message_thread_id: chatTopic(ctx) || undefined },
      );
    }
  };
}
