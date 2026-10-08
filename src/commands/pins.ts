import type { BotContext } from '../types';
import { pool } from '../db/db';
import { PinService } from '../services/pinService';
import { eventScope } from '../middleware/organisation';
import { DraftInputError } from '../services/eventDraftValues';
import { logger } from '../utils/logger';

const pins = new PinService(pool);

export async function pinCommand(ctx: BotContext): Promise<void> {
  try {
    const scope = ctx.adminActor ?? eventScope(ctx);
    const match = ctx.message?.text?.match(/^\S+\s+(org|[1-9]\d*)(?:\s+([\s\S]+))?$/);

    if (
      !scope ||
      !ctx.from ||
      !match ||
      (match[1] !== 'org' && !Number.isSafeInteger(Number(match[1])))
    ) {
      throw new DraftInputError(
        '/pins org или /pins ID; настройки: {"registration":true,"announcement":false}. null возвращает наследование.',
      );
    }

    let input: unknown;

    if (match[2]) {
      try {
        input = JSON.parse(match[2]);
      } catch {
        throw new DraftInputError('Нужен корректный JSON.');
      }
    }

    const config = await pins.configure(
      { ...scope, actorId: ctx.from.id },
      match[1] === 'org' ? null : Number(match[1]),
      input,
    );

    await ctx.reply(
      `Закрепление: регистрация — ${config.effective.registration ? 'вкл' : 'выкл'}; анонсы — ${config.effective.announcement ? 'вкл' : 'выкл'}.\nВыключение не открепляет сообщения. Включение применяется к новым публикациям.`,
      { message_thread_id: scope.topicId || undefined },
    );
  } catch (error) {
    logger.warn('Pin configuration rejected or failed', {
      error,
      operation: 'pin_configuration',
      updateId: ctx.update.update_id,
    });
    await ctx.reply(
      error instanceof DraftInputError ? error.message : 'Не удалось изменить закрепление.',
      { message_thread_id: ctx.message?.message_thread_id },
    );
  }
}
