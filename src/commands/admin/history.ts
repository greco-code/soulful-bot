import { logger } from '../../utils/logger';
import { BotContext } from '../../types';
import { attendance } from '../../services/attendance';
import { positiveId } from '../../services/organisationService';
import { organisations } from '../../services/organisations';
import { eventScope } from '../../middleware/organisation';
import { EventService } from '../../services';

export async function eventIdCommand(ctx: BotContext): Promise<void> {
  const scope = eventScope(ctx);

  if (!scope || !ctx.eventMessageId) {
    return;
  }

  const event = await EventService.getEventByMessageId(ctx.eventMessageId, scope);

  await ctx.reply(event ? `ID события: ${event.id}` : 'Событие не найдено.', {
    message_thread_id: ctx.message?.message_thread_id,
  });
}

export async function attendanceHistoryCommand(ctx: BotContext): Promise<void> {
  const destination = ctx.destination;

  if (
    !ctx.from ||
    !ctx.chat ||
    !destination?.is_private ||
    !destination.purposes.includes('admin')
  ) {
    await ctx.reply('История доступна в настроенном приватном чате/теме администраторов.', {
      message_thread_id: ctx.message?.message_thread_id,
    });

    return;
  }

  try {
    if (!(await organisations.canManage(ctx.from.id, destination.organisation_id))) {
      throw new Error('Access denied');
    }

    // A private group may have become public since binding. Check before reading history.
    const chat = await ctx.api.getChat(ctx.chat.id);

    if (
      chat.type !== 'private' &&
      (('username' in chat && chat.username) ||
        ('active_usernames' in chat && chat.active_usernames?.length))
    ) {
      throw new Error('Chat is public');
    }

    const [command, id, cursor] = ctx.message?.text?.trim().split(/\s+/) || [];
    const eventId = positiveId(id || '');
    const afterId = cursor ? positiveId(cursor) : 0;
    const cancellationsOnly = command.split('@')[0] === '/cancellations';

    const rows = await attendance.history(
      destination.organisation_id,
      eventId,
      ctx.from.id,
      { chatId: ctx.chat.id, topicId: destination.topic_id },
      cancellationsOnly,
      afterId,
    );

    const labels: Record<string, string> = {
      register: 'самостоятельная запись',
      unregister: 'отмена записи',
      add_guest: 'добавление гостя',
      remove_guest: 'удаление гостя',
      manual_add: 'добавлен администратором',
      manual_remove: 'удалён администратором',
    };

    const lines = rows.map(
      (row) =>
        `${row.id}. ${row.occurred_at.toLocaleString('ru-CA', { timeZone: 'America/Toronto' })}: ${JSON.stringify(row.name)}; ${labels[row.action] || row.change_type}; инициатор ${row.actor_id}`,
    );
    // Each name is bounded at input; split replies so no audit entry is silently truncated.
    let text = `История события ${eventId} (Toronto). Данные доступны только с момента включения истории.\n`;

    for (const line of lines) {
      if (text.length + line.length > 3500) {
        await ctx.reply(text, { message_thread_id: ctx.message?.message_thread_id });
        text = '';
      }

      text += `${line}\n`;
    }

    if (!rows.length) {
      text += 'Записей нет.';
    }

    if (rows.length === 20) {
      text += `Продолжить: ${cancellationsOnly ? '/cancellations' : '/attendance_history'} ${eventId} ${rows[rows.length - 1].id}`;
    }

    await ctx.reply(text, { message_thread_id: ctx.message?.message_thread_id });
  } catch (error) {
    logger.warn('Attendance history request rejected or failed', {
      error,
      operation: 'attendance_history',
      updateId: ctx.update.update_id,
      organisationId: destination.organisation_id,
    });
    await ctx.reply('Не удалось получить историю. Проверьте доступ и ID события.', {
      message_thread_id: ctx.message?.message_thread_id,
    });
  }
}
