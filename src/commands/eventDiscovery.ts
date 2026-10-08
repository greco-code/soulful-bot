import { splitTelegramText } from '../utils/splitTelegramText';
import { InlineKeyboard } from 'grammy';
import type { Bot, Context } from 'grammy';
import type { BotContext } from '../types';
import { eventScope } from '../middleware/organisation';
import { organisations } from '../services/organisations';
import { eventDiscovery } from '../services/eventDiscovery';
import { eventLabel, historyText } from '../services/eventDiscoveryValues';
import type { DraftActor } from '../services/eventDraftService';
import { DraftInputError } from '../services/eventDraftValues';
import { publications } from '../services/publications';
import { publicationReport } from '../services/publicationValues';
import { logger } from '../utils/logger';

function actor(ctx: BotContext): DraftActor {
  if (ctx.adminActor) {
    return ctx.adminActor;
  }

  const scope = eventScope(ctx);

  if (!scope || !ctx.from) {
    throw new DraftInputError('Используйте настроенный чат/тему администраторов.');
  }

  return { ...scope, actorId: ctx.from.id };
}

async function send(
  ctx: BotContext,
  text: string,
  keyboard?: InlineKeyboard,
  eventId: number | null = null,
  search = '',
): Promise<void> {
  const user = actor(ctx);
  const chunks = splitTelegramText(text);

  for (let i = 0; i < chunks.length; i++) {
    const message = await ctx.reply(chunks[i], {
      message_thread_id: user.topicId || undefined,
      reply_markup:
        i === chunks.length - 1 && keyboard
          ? InlineKeyboard.from(keyboard.inline_keyboard.filter((row) => row.length))
          : undefined,
    });

    await eventDiscovery.saveCard(user, message.message_id, eventId, null, search);
  }
}

export async function showEvents(
  ctx: BotContext,
  past = false,
  page = 0,
  search = '',
): Promise<void> {
  const rows = await eventDiscovery.list(actor(ctx), past, page, search);
  const keyboard = new InlineKeyboard();

  for (const row of rows.slice(0, 10)) {
    keyboard.text(eventLabel(row), `ev:card:${row.id}`).row();
  }

  if (page > 0) {
    keyboard.text('← Назад', `ev:list:${past ? 1 : 0}:${page - 1}`);
  }

  if (rows.length > 10) {
    keyboard.text('Далее →', `ev:list:${past ? 1 : 0}:${page + 1}`);
  }

  keyboard.row().text(past ? 'Предстоящие' : 'Прошедшие', `ev:reset:${past ? 0 : 1}`);
  await send(
    ctx,
    `${search ? `Поиск: ${search}` : past ? 'Прошедшие события' : 'Предстоящие события'} · страница ${page + 1}\n${rows.length ? 'Выберите событие:' : 'Событий нет.'}`,
    keyboard,
    null,
    search,
  );
}

export async function showEvent(ctx: BotContext, id: number): Promise<void> {
  const row = await eventDiscovery.event(actor(ctx), id);

  const keyboard = new InlineKeyboard()
    .text('Статус доставки', `ev:status:${id}`)
    .row()
    .text('История', `ev:history:${id}:0:0`)
    .text('Кто вышел', `ev:history:${id}:1:0`);

  if (ctx.chat?.type === 'private') {
    keyboard
      .row()
      .text('Изменить событие', `ev:edit:${id}`)
      .text('Уведомления', `ev:notifications:${id}`);
  }

  await send(
    ctx,
    `${eventLabel(row)}\nУчастников: ${row.attendance}/${row.max_attendees}\n${row.registration_deleted ? 'Пост регистрации удалён.\n' : ''}ID события: ${row.id}\n\n${row.description}`,
    keyboard,
    id,
  );
}

export async function showHistory(
  ctx: BotContext,
  id: number,
  cancellations = false,
  page = 0,
): Promise<void> {
  const user = actor(ctx);

  if (
    (!user.privateChat &&
      (!ctx.destination?.is_private || !ctx.destination.purposes.includes('admin'))) ||
    !(await organisations.canManage(user.actorId, user.organisationId))
  ) {
    throw new DraftInputError(
      'История доступна в настроенном приватном чате/теме администраторов.',
    );
  }

  // Recheck Telegram visibility before loading sensitive history; a topic cannot be private by itself.
  const chat = await ctx.api.getChat(user.chatId);

  if (
    chat.type !== 'private' &&
    (('username' in chat && chat.username) ||
      ('active_usernames' in chat && chat.active_usernames?.length))
  ) {
    throw new DraftInputError('История недоступна в публичной группе.');
  }

  const event = await eventDiscovery.event(user, id);
  const rows = await eventDiscovery.history(user, id, cancellations, page);
  const keyboard = new InlineKeyboard();

  if (page > 0) {
    keyboard.text('← Назад', `ev:history:${id}:${cancellations ? 1 : 0}:${page - 1}`);
  }

  if (rows.length > 10) {
    keyboard.text('Далее →', `ev:history:${id}:${cancellations ? 1 : 0}:${page + 1}`);
  }

  keyboard
    .row()
    .text(
      cancellations ? 'Все изменения' : 'Только выходы',
      `ev:history:${id}:${cancellations ? 0 : 1}:0`,
    )
    .text('Событие', `ev:card:${id}`);
  await send(
    ctx,
    `${eventLabel(event)}\n${cancellations ? 'Выходы' : 'История'} · страница ${page + 1}\nДанные доступны с момента включения истории.\n\n${historyText(rows.slice(0, 10))}`,
    keyboard,
    id,
  );
}

export async function discoveryFailure(ctx: BotContext, error: unknown): Promise<void> {
  const log = error instanceof DraftInputError ? logger.warn : logger.error;

  log('Event discovery request rejected or failed', {
    error,
    operation: 'event_discovery',
    updateId: ctx.update.update_id,
  });
  const user = eventScope(ctx);

  await ctx.reply(
    error instanceof DraftInputError
      ? error.message
      : 'Не удалось получить событие. Попробуйте снова.',
    { message_thread_id: user?.topicId || undefined },
  );
}

export async function eventsCommand(ctx: BotContext): Promise<void> {
  try {
    let search = ctx.message?.text?.replace(/^\S+\s*/, '').trim() || '';
    const past = search === 'past';

    if (past) {
      search = '';
    }

    await showEvents(ctx, past, 0, search);
  } catch (error) {
    await discoveryFailure(ctx, error);
  }
}

export async function discoveryCallback(ctx: BotContext): Promise<void> {
  try {
    const user = actor(ctx);
    const messageId = ctx.callbackQuery?.message?.message_id;
    const mapping = messageId ? await eventDiscovery.mapping(user, messageId, true) : null;

    if (!mapping) {
      throw new DraftInputError(
        'Эта карточка принадлежит другому администратору или больше недоступна. Используйте /events.',
      );
    }

    const data = ctx.callbackQuery?.data || '';

    if (/^ev:reset:[01]$/.test(data)) {
      await showEvents(ctx, data.endsWith(':1'));
    } else if (/^ev:list:[01]:\d+$/.test(data)) {
      const [, , past, page] = data.split(':');

      await showEvents(ctx, past === '1', Number(page), mapping.search);
    } else if (/^ev:(card|status):[1-9]\d*$/.test(data)) {
      const [, kind, id] = data.split(':');

      if (kind === 'card') {
        await showEvent(ctx, Number(id));
      } else {
        await send(
          ctx,
          publicationReport(await publications.status(user, Number(id)), true),
          new InlineKeyboard().text('Событие', `ev:card:${id}`),
          Number(id),
        );
      }
    } else if (/^ev:history:[1-9]\d*:[01]:\d+$/.test(data)) {
      const [, , id, cancellations, page] = data.split(':');

      await showHistory(ctx, Number(id), cancellations === '1', Number(page));
    } else {
      throw new DraftInputError('Некорректное действие.');
    }
  } catch (error) {
    await discoveryFailure(ctx, error);
  } finally {
    await ctx.answerCallbackQuery().catch((error) =>
      logger.warn('Event discovery acknowledgement failed', {
        error,
        operation: 'discovery_acknowledgement',
      }),
    );
  }
}

export function setupEventDiscovery(bot: Bot<Context>): void {
  bot.command('events', eventsCommand);
  bot.callbackQuery(/^ev:/, discoveryCallback);
}
