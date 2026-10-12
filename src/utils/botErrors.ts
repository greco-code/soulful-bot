import type { BotError } from 'grammy';
import type { BotContext } from '../types/index';
import { logger } from './logger';

export async function handleBotError({ ctx, error }: BotError<BotContext>): Promise<void> {
  logger.error('Telegram update handling failed', {
    error,
    operation: 'handle_update',
    outcome: 'failed',
    retryable: false,
    updateId: ctx.update.update_id,
    organisationId: ctx.destination?.organisation_id,
    chatId: ctx.chat?.id,
    userId: ctx.from?.id,
  });

  try {
    if (ctx.callbackQuery) {
      await ctx.answerCallbackQuery({ text: 'Не удалось выполнить действие. Попробуйте снова.' });
    } else if (ctx.message) {
      await ctx.reply('Не удалось выполнить действие. Попробуйте снова.', {
        message_thread_id: ctx.message.message_thread_id,
      });
    }
  } catch (replyError) {
    logger.warn('Failure notification could not be delivered', {
      error: replyError,
      updateId: ctx.update.update_id,
      operation: 'error_reply',
      retryable: false,
    });
  }
}
