import type { DraftActor } from '../../../types/scope';
import { DraftInputError } from '../../../utils/input';
import { isStaleMenuError, menuMessage, recoverStalePanel } from '../../../utils/menuMessage';
import { InlineKeyboard } from 'grammy';
import type { Bot, Context } from 'grammy';
import type { BotContext } from '../../../types/index';
import { eventScope } from '../../organisations/organisation';
import { organisations } from '../../organisations/organisations';
import { eventDiscovery } from '../eventDiscovery';
import { eventLabel, historyText } from '../eventDiscoveryValues';

import { publications } from '../../delivery/publications';
import { registrationLink, publicationReport } from '../../delivery/publicationValues';
import { logger } from '../../../utils/logger';
import { adminSessions } from '../../administration/adminSessions';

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

  const org =
    ctx.adminSession || user.privateChat
      ? (await organisations.list(user.actorId)).find((row) => row.id === user.organisationId)
      : undefined;
  const titleEnd = text.indexOf('\n\n');

  const body =
    org && /^(✅|⚠️|🎲)/u.test(text) && titleEnd > 0
      ? `${text.slice(0, titleEnd)}\n\n${org.name}\n\n${text.slice(titleEnd + 2)}`
      : org
        ? `${org.name}\n\n${text}`
        : text;

  const labelled =
    ctx.adminSession && ctx.chat?.type !== 'private' && ctx.from
      ? `${ctx.from.first_name} · Панель администратора\n\n${body}`
      : body;

  const ids = await menuMessage(ctx, labelled, keyboard);

  for (const id of ids) {
    await eventDiscovery.saveCard(
      user,
      id,
      eventId,
      null,
      search,
      ctx.eventList ?? ctx.adminSession?.event_list ?? null,
    );
  }
}

export async function showEvents(
  ctx: BotContext,
  past = false,
  page = 0,
  search = '',
): Promise<void> {
  const rows = await eventDiscovery.list(actor(ctx), past, page, search);

  ctx.eventList = { past, page, search };

  if (ctx.adminSession) {
    ctx.adminSession = await adminSessions.change(ctx.adminSession, { eventList: ctx.eventList });
  }

  const keyboard = new InlineKeyboard();

  for (const row of rows.slice(0, 10)) {
    keyboard.text(eventLabel(row), `ev:card:${row.id}`).row();
  }

  if (page > 0) {
    keyboard.text('← Предыдущая', `ev:list:${past ? 1 : 0}:${page - 1}`);
  }

  if (rows.length > 10) {
    keyboard.text('Далее →', `ev:list:${past ? 1 : 0}:${page + 1}`);
  }

  keyboard.row().text(past ? 'Предстоящие' : 'Прошедшие', `ev:reset:${past ? 0 : 1}`);

  if (ctx.adminSession) {
    keyboard.row().text('← Назад', `ui:${ctx.adminSession.token}:home`);
  }

  await send(
    ctx,
    `${search ? `Поиск: ${search}` : past ? 'Прошедшие события' : 'Предстоящие события'}\nСтраница ${page + 1}\n\n${rows.length ? 'Выберите событие:' : 'Событий нет.'}`,
    keyboard,
    null,
    search,
  );
}

export async function showEvent(ctx: BotContext, id: number, result?: string): Promise<void> {
  const row = await eventDiscovery.event(actor(ctx), id);

  const keyboard = new InlineKeyboard()
    .text('Публикации', `ev:status:${id}`)
    .text('Состав', `ev:roster:${id}:0`)
    .row()
    .text('История', `ev:history:${id}:0:0`)
    .text('Кто вышел', `ev:history:${id}:1:0`);

  if (ctx.adminSession || ctx.chat?.type === 'private') {
    keyboard
      .row()
      .text('Изменить', `ev:edit:${id}`)
      .text('Уведомления', `ev:notifications:${id}`)
      .row()
      .text('Закрепления', `ev:pins:${id}`);
  }

  keyboard.row().text('← Назад', 'ev:return');

  const link =
    row.chat_id && row.message_id && !row.registration_deleted
      ? registrationLink(row.chat_id, row.topic_id ?? 0, Number(row.message_id))
      : null;

  await send(
    ctx,
    `${result ?? ctx.resultNotice ?? '🎲 Событие'}\n\n${eventLabel(row, true)}\n\n👥 Участников: ${row.attendance}/${row.max_attendees}\n${row.registration_deleted ? 'Пост регистрации удалён.\n' : ''}ID события: ${row.id}${link ? `\n\n🔗 Пост регистрации\n${link}` : ''}`,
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
  await requirePrivateAttendance(ctx);
  const user = actor(ctx);

  const event = await eventDiscovery.event(user, id);
  const rows = await eventDiscovery.history(user, id, cancellations, page);
  const keyboard = new InlineKeyboard();

  if (page > 0) {
    keyboard.text('← Предыдущая', `ev:history:${id}:${cancellations ? 1 : 0}:${page - 1}`);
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
    .row()
    .text('← Назад', `ev:card:${id}`);
  await send(
    ctx,
    `${cancellations ? 'Кто вышел' : 'История записей'}\nСтраница ${page + 1}\n\n${eventLabel(event, true)}\n\n${historyText(rows.slice(0, 10))}\n\nДанные доступны с момента включения истории.`,
    keyboard,
    id,
  );
}

export async function requirePrivateAttendance(ctx: BotContext): Promise<void> {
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
    chat.id !== user.chatId ||
    (user.privateChat ? chat.type !== 'private' : !['group', 'supergroup'].includes(chat.type))
  ) {
    throw new DraftInputError(
      'Не удалось подтвердить приватность чата. Используйте личный чат с ботом.',
    );
  }

  if (
    chat.type !== 'private' &&
    (('username' in chat && chat.username) ||
      ('active_usernames' in chat && chat.active_usernames?.length))
  ) {
    throw new DraftInputError('История недоступна в публичной группе.');
  }
}

export async function showAttendanceSummary(ctx: BotContext, id: number): Promise<void> {
  const row = await eventDiscovery.attendanceSummary(actor(ctx), id);

  const minimum =
    row.minimum === null
      ? 'Минимум участников для этого события не сохранён.'
      : `Минимум: ${row.minimum} — ${row.attendance >= row.minimum ? 'набрано ✅' : 'пока не набрано'}.`;

  await send(
    ctx,
    `${eventLabel(row, true)}\n\n👥 Всего: ${row.attendance}/${row.max_attendees}\nИгроков: ${row.registered + row.manual}\nГостей (+1): ${row.guests}\nДобавлено вручную: ${row.manual}\nСвободных мест: ${Math.max(0, row.max_attendees - row.attendance)}\n\n${minimum}`,
    new InlineKeyboard().text('Состав', `ev:roster:${id}:0`).row().text('← Назад', `ev:card:${id}`),
    id,
  );
}

export async function showRoster(ctx: BotContext, id: number, page = 0): Promise<void> {
  await requirePrivateAttendance(ctx);
  const user = actor(ctx);
  const event = await eventDiscovery.event(user, id);
  const rows = await eventDiscovery.roster(user, id, page);
  const keyboard = new InlineKeyboard();

  if (page > 0) {
    keyboard.text('← Предыдущая', `ev:roster:${id}:${page - 1}`);
  }

  if (rows.length > 10) {
    keyboard.text('Далее →', `ev:roster:${id}:${page + 1}`);
  }

  keyboard.row().text('← Назад', `ev:card:${id}`);

  const names = rows
    .slice(0, 10)
    .map((row, index) => `${row.guest ? '   ↳' : `${page * 10 + index + 1}.`} ${row.name}`)
    .join('\n');

  await send(
    ctx,
    `Текущий состав\nСтраница ${page + 1}\n\n${eventLabel(event, true)}\n\n${names || 'Записей на этой странице нет.'}${rows[0] ? `\n\nВсего участников: ${rows[0].total}` : ''}`,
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
  let answered = false;

  try {
    const user = actor(ctx);
    const messageId = ctx.callbackQuery?.message?.message_id;
    const mapping = messageId ? await eventDiscovery.mapping(user, messageId, true) : null;

    if (!mapping) {
      throw new DraftInputError(
        'Эта карточка принадлежит другому администратору или больше недоступна. Используйте /events.',
      );
    }

    if (ctx.adminSession?.panel_message_id && messageId !== ctx.adminSession.panel_message_id) {
      throw new DraftInputError('Меню устарело. Откройте /menu.');
    }

    await ctx.answerCallbackQuery().catch((error) =>
      logger.warn('Event discovery acknowledgement failed', {
        error,
        operation: 'discovery_acknowledgement',
      }),
    );
    answered = true;

    ctx.eventList = mapping.list_position ??
      ctx.adminSession?.event_list ?? { past: false, page: 0, search: mapping.search };

    const data = ctx.callbackQuery?.data || '';

    if (data === 'ev:return') {
      const position = ctx.eventList;

      await showEvents(ctx, position.past, position.page, position.search);
    } else if (/^ev:reset:[01]$/.test(data)) {
      await showEvents(ctx, data.endsWith(':1'));
    } else if (/^ev:list:[01]:\d+$/.test(data)) {
      const [, , past, page] = data.split(':');

      await showEvents(ctx, past === '1', Number(page), mapping.search);
    } else if (/^ev:(card|status):[1-9]\d*$/.test(data)) {
      const [, kind, id] = data.split(':');

      if (kind === 'status' && mapping.event_id !== Number(id)) {
        throw new DraftInputError('Событие недоступно.');
      }

      if (kind === 'card') {
        await showEvent(ctx, Number(id));
      } else {
        await send(
          ctx,
          publicationReport(await publications.status(user, Number(id)), true),
          new InlineKeyboard().text('← Назад', `ev:card:${id}`),
          Number(id),
        );
      }
    } else if (/^ev:history:[1-9]\d*:[01]:\d+$/.test(data)) {
      const [, , id, cancellations, page] = data.split(':');

      if (mapping.event_id !== Number(id)) {
        throw new DraftInputError('Событие недоступно.');
      }

      await showHistory(ctx, Number(id), cancellations === '1', Number(page));
    } else if (/^ev:roster:[1-9]\d*:\d+$/.test(data)) {
      const [, , id, page] = data.split(':');

      if (mapping.event_id !== Number(id)) {
        throw new DraftInputError('Событие недоступно.');
      }

      await showRoster(ctx, Number(id), Number(page));
    } else {
      throw new DraftInputError('Некорректное действие.');
    }
  } catch (error) {
    if (!answered && isStaleMenuError(error)) {
      await recoverStalePanel(ctx);

      return;
    }

    if (!answered) {
      await ctx.answerCallbackQuery().catch((ackError) =>
        logger.warn('Event discovery acknowledgement failed', {
          error: ackError,
          operation: 'discovery_acknowledgement',
        }),
      );
    }

    await discoveryFailure(ctx, error);
  }
}

export function setupEventDiscovery(bot: Bot<Context>): void {
  bot.command('events', eventsCommand);
  bot.callbackQuery(/^ev:/, discoveryCallback);
}
