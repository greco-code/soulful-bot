import { GrammyError, InlineKeyboard } from 'grammy';
import type { BotContext } from '../types/index';
import { adminSessions } from '../features/administration/adminSessions';
import { splitTelegramText } from './splitTelegramText';
import { eventDiscovery } from '../features/events/eventDiscovery';
import { DraftInputError } from './input';
import { logger } from './logger';

export const STALE_MENU_NOTICE = 'Меню обновилось';

export const RECOVERY_HOME_CALLBACK = 'nav:home';

export function isStaleMenuError(error: unknown): boolean {
  if (!(error instanceof DraftInputError)) {
    return false;
  }

  return (
    error.message.includes('Меню устарело') ||
    error.message.includes('Карточка недоступна') ||
    error.message.includes('больше недоступна') ||
    error.message.includes('Форма изменена')
  );
}

export async function recoverStalePanel(ctx: BotContext, alreadyAnswered = false): Promise<void> {
  const topic =
    ctx.chat?.type === 'private'
      ? undefined
      : (ctx.adminActor?.topicId ?? ctx.destination?.topic_id);

  if (!alreadyAnswered) {
    await ctx.answerCallbackQuery({ text: STALE_MENU_NOTICE }).catch((error) =>
      logger.warn('Stale panel acknowledgement failed', {
        error,
        operation: 'stale_panel_acknowledgement',
      }),
    );
  }

  await ctx.reply('Меню обновилось. Нажмите кнопку ниже, чтобы открыть актуальное меню.', {
    message_thread_id: topic || undefined,
    reply_markup: new InlineKeyboard().text('🏠 Открыть меню', RECOVERY_HOME_CALLBACK),
  });
}

// Only call after authorising the screen. Errors/stale buttons must not overwrite a panel.
export async function menuMessage(
  ctx: BotContext,
  value: string,
  keyboard?: InlineKeyboard,
): Promise<number[]> {
  const chunks = splitTelegramText(value);
  const ids: number[] = [];
  const callback = ctx.callbackQuery?.message;
  const target = callback?.message_id ?? ctx.adminSession?.panel_message_id;
  const fresh = !ctx.replaceMenu && (ctx.freshMenu || Boolean(ctx.message));
  const topic = ctx.adminActor?.topicId ?? ctx.destination?.topic_id;

  const markup = InlineKeyboard.from(keyboard?.inline_keyboard.filter((row) => row.length) ?? []);

  const text = fresh ? chunks[chunks.length - 1] : chunks[0];
  let messageId = fresh ? undefined : target;

  if (!fresh && target && ctx.chat) {
    try {
      await ctx.api.editMessageText(ctx.chat.id, target, text, {
        reply_markup: markup,
        link_preview_options: { is_disabled: true },
      });
    } catch (error) {
      if (!(error instanceof GrammyError)) {
        throw error;
      }

      const reason = error.description.toLowerCase();

      if (error.error_code === 400 && reason.includes('message is not modified')) {
        // The desired text and keyboard are already visible.
      } else if (
        error.error_code === 400 &&
        (reason.includes('message to edit not found') || reason.includes("message can't be edited"))
      ) {
        messageId = undefined;
      } else {
        // Network, rate limit and permission errors do not justify another send.
        throw error;
      }
    }
  }

  if (!messageId) {
    if (fresh) {
      for (const chunk of chunks.slice(0, -1)) {
        const sent = await ctx.reply(chunk, { message_thread_id: topic || undefined });

        ids.push(sent.message_id);
      }
    }

    const sent = await ctx.reply(text, {
      message_thread_id: topic || undefined,
      link_preview_options: { is_disabled: true },
      reply_markup: markup,
    });

    messageId = sent.message_id;
  }

  ids.push(messageId);

  // Overflow stays plain text; only the reused panel has navigation controls.
  for (const chunk of fresh ? [] : chunks.slice(1)) {
    const sent = await ctx.reply(chunk, { message_thread_id: topic || undefined });

    ids.push(sent.message_id);
  }

  if (ctx.adminSession) {
    if (ctx.adminSession.form) {
      await adminSessions.rememberPanel(ctx.adminSession, messageId, ids);
    } else {
      await adminSessions.rememberPanel(ctx.adminSession, messageId);
    }

    if (ctx.adminSession.form) {
      ctx.adminSession.form.messageIds = ids;
    }

    ctx.adminSession.panel_message_id = messageId;
  }

  ctx.freshMenu = false;

  for (const oldId of ctx.replacedMenuIds ?? []) {
    if (!ids.includes(oldId) && ctx.chat) {
      try {
        await ctx.api.deleteMessage(ctx.chat.id, oldId);
      } catch (error) {
        logger.warn('Old preview chunk could not be removed', {
          error,
          operation: 'menu_preview_cleanup',
        });
      }
    }
  }

  ctx.replacedMenuIds = undefined;

  if (fresh && target && ctx.chat) {
    const owner =
      ctx.adminActor ??
      (ctx.destination?.purposes.includes('admin') && ctx.from
        ? {
            organisationId: ctx.destination.organisation_id,
            actorId: ctx.from.id,
            chatId: ctx.chat.id,
            topicId: topic ?? 0,
          }
        : undefined);

    if (owner) {
      await eventDiscovery.retireCard(owner, target);
    }

    try {
      await ctx.api.editMessageReplyMarkup(ctx.chat.id, target, {
        reply_markup: { inline_keyboard: [] },
      });
    } catch (error) {
      logger.warn('Old navigation keyboard could not be removed', {
        error,
        operation: 'menu_retirement',
        userId: ctx.from?.id,
      });
    }
  }

  return ids;
}
