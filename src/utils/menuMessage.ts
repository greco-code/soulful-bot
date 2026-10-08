import { GrammyError, InlineKeyboard } from 'grammy';
import type { BotContext } from '../types';
import { adminSessions } from '../services/adminSessions';
import { splitTelegramText } from './splitTelegramText';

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
  const topic = ctx.adminActor?.topicId ?? ctx.destination?.topic_id;
  const markup = InlineKeyboard.from(keyboard?.inline_keyboard.filter((row) => row.length) ?? []);

  const text = chunks[0];
  let messageId = target;

  if (target && ctx.chat) {
    try {
      await ctx.api.editMessageText(ctx.chat.id, target, text, { reply_markup: markup });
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
    const sent = await ctx.reply(text, {
      message_thread_id: topic || undefined,
      reply_markup: markup,
    });

    messageId = sent.message_id;
  }

  ids.push(messageId);

  if (ctx.adminSession && ctx.chat?.type === 'private') {
    await adminSessions.rememberPanel(ctx.adminSession, messageId);
    ctx.adminSession.panel_message_id = messageId;
  }

  // Overflow stays plain text; only the reused panel has navigation controls.
  for (const chunk of chunks.slice(1)) {
    const sent = await ctx.reply(chunk, { message_thread_id: topic || undefined });

    ids.push(sent.message_id);
  }

  return ids;
}
