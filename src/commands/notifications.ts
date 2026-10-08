import { logger } from '../utils/logger';
import type { BotContext } from '../types';
import { pool } from '../db/db';
import { NotificationService } from '../services/notificationService';
import { DraftInputError } from '../services/eventDraftValues';
import { eventScope } from '../middleware/organisation';

const notifications = new NotificationService(pool);

export async function notificationCommand(ctx: BotContext): Promise<void> {
  try {
    const scope = ctx.adminActor ?? eventScope(ctx);

    if (!scope || !ctx.from) {
      throw new DraftInputError('Используйте настроенный чат/тему admin.');
    }

    const match = ctx.message?.text?.match(/^\S+\s+(org|[1-9]\d*)(?:\s+([\s\S]+))?$/);

    if (!match || (match[1] !== 'org' && !Number.isSafeInteger(Number(match[1])))) {
      throw new DraftInputError(
        '/notifications org или /notifications ID; для изменения добавьте JSON, например {"minimum_reached":{"enabled":true,"destinationIds":[1]}}. Пустой объект типа сбрасывает его настройки.',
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

    const result = await notifications.configure(
      { ...scope, actorId: ctx.from.id },
      match[1] === 'org' ? null : Number(match[1]),
      input,
    );
    const text = `${input === undefined ? 'Настройки' : 'Сохранено'}:\n${JSON.stringify(result, null, 2)}`;

    for (let offset = 0; offset < text.length; offset += 3500) {
      await ctx.reply(text.slice(offset, offset + 3500), {
        message_thread_id: scope.topicId || undefined,
      });
    }
  } catch (error) {
    logger.warn('Notification configuration rejected or failed', {
      error,
      operation: 'notification_configuration',
      updateId: ctx.update.update_id,
      organisationId: ctx.destination?.organisation_id,
    });
    await ctx.reply(
      error instanceof DraftInputError
        ? error.message
        : 'Не удалось получить или изменить настройки.',
      { message_thread_id: ctx.message?.message_thread_id },
    );
  }
}
