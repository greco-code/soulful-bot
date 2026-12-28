import type { DraftActor } from '../../../types/scope';
import { DraftInputError } from '../../../utils/input';
import {
  RECOVERY_HOME_CALLBACK,
  isStaleMenuError,
  menuMessage,
  recoverStalePanel,
} from '../../../utils/menuMessage';
import { InlineKeyboard } from 'grammy';
import type { Bot, Context } from 'grammy';
import type { BotContext } from '../../../types/index';
import { eventScope } from '../../organisations/organisation';
import { organisations } from '../../organisations/organisations';
import { eventDiscovery } from '../eventDiscovery';
import { eventDrafts } from '../eventDrafts';
import { eventLabel, historyText, isEventEnded } from '../eventDiscoveryValues';
import { normalizeLegacyScheduleHeader } from '../eventPresentation';
import { attendance } from '../../attendance/attendance';
import { updateAttendeeList } from '../../../utils/updateList';
import { escapeHtml } from '../../../utils/escapeHtml';

import { publications } from '../../delivery/publications';
import {
  canRetryPublication,
  registrationLink,
  publicationReport,
} from '../../delivery/publicationValues';
import { logger } from '../../../utils/logger';
import { adminSessions } from '../../administration/adminSessions';
import { useSession } from '../../administration/menu/context';
import { conversationMemory } from '../../../ai/conversationMemory';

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
      ? `Панель администратора (${ctx.from.first_name})\n\n${body}`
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
    keyboard.text('← Пред.', `ev:list:${past ? 1 : 0}:${page - 1}`);
  }

  if (rows.length > 10) {
    keyboard.text('Далее →', `ev:list:${past ? 1 : 0}:${page + 1}`);
  }

  keyboard
    .row()
    .text(past ? 'Предстоящие' : 'Прошедшие', `ev:reset:${past ? 0 : 1}`)
    .text('🔍 Поиск', 'ev:search');

  if (search) {
    keyboard.row().text('✖ Сбросить поиск', `ev:reset:${past ? 1 : 0}`);
  }

  if (ctx.adminSession) {
    keyboard.row().text('← Назад', `ui:${ctx.adminSession.token}:home`);
  }

  await send(
    ctx,
    `${search ? `🔍 Поиск: ${search}` : past ? '🗓 Прошедшие игры' : '🗓 Предстоящие игры'}\nСтраница ${page + 1}\n\n${rows.length ? 'Выберите игру:' : 'Игр нет.'}`,
    keyboard,
    null,
    search,
  );
}

export async function showEvent(ctx: BotContext, id: number, result?: string): Promise<void> {
  const row = await eventDiscovery.event(actor(ctx), id);

  const menuTarget = ctx.adminSession
    ? `ui:${ctx.adminSession.token}:home`
    : RECOVERY_HOME_CALLBACK;

  const cancelled = Boolean(row.cancelled);
  const ended = !cancelled && isEventEnded(row);
  const keyboard = new InlineKeyboard();

  if (cancelled || ended) {
    keyboard
      .text('👥 Состав', `ev:roster:${id}:0`)
      .text('📡 Публикации', `ev:status:${id}`)
      .row()
      .text('📜 История', `ev:history:${id}:0:0`)
      .text('🚪 Кто вышел', `ev:history:${id}:1:0`);
  } else {
    keyboard
      .text('👥 Состав', `ev:roster:${id}:0`)
      .text('➕ Игрок', `ev:addp:${id}`)
      .text('➖ Игрок', `ev:rmp:${id}:0`)
      .row()
      .text('📣 Пост в чат', `ev:bcast:${id}`)
      .text('📡 Публикации', `ev:status:${id}`)
      .row()
      .text('📜 История', `ev:history:${id}:0:0`)
      .text('🚪 Кто вышел', `ev:history:${id}:1:0`);

    if (ctx.adminSession || ctx.chat?.type === 'private') {
      keyboard
        .row()
        .text('✏️ Изменить', `ev:edit:${id}`)
        .text('🔔 Уведомления', `ev:notifications:${id}`)
        .row()
        .text('📌 Закрепления', `ev:pins:${id}`)
        .text('🗑 Отменить', `ev:cancel:${id}`);
    }
  }

  keyboard.row().text('← К играм', 'ev:return').text('🏠 Меню', menuTarget);

  const link =
    row.chat_id && row.message_id && !row.registration_deleted && !cancelled
      ? registrationLink(row.chat_id, row.topic_id ?? 0, Number(row.message_id))
      : null;

  const hasBreakdown =
    row.registered !== undefined && row.guests !== undefined && row.manual !== undefined;
  const players = hasBreakdown ? (row.registered ?? 0) + (row.manual ?? 0) : undefined;

  const minPart =
    row.minimum !== undefined && row.minimum !== null
      ? ` · минимум ${row.minimum} ${row.attendance >= row.minimum ? '✅' : '⏳'}`
      : '';

  const attendanceLine = hasBreakdown
    ? `👥 ${row.attendance}/${row.max_attendees} (игроков: ${players}, гостей: ${row.guests}${minPart})`
    : `👥 ${row.attendance}/${row.max_attendees}`;

  const statusLine = cancelled
    ? '🚫 Игра отменена'
    : ended
      ? '🏁 Игра завершена · запись закрыта'
      : row.registration_deleted
        ? '⚠️ Пост регистрации удалён'
        : link
          ? `🔗 Пост регистрации\n${link}`
          : '';

  const body = [
    result ?? ctx.resultNotice ?? '🎲 Игра',
    eventLabel(row, true),
    [attendanceLine, statusLine, `ID события: ${row.id}`].filter(Boolean).join('\n'),
  ].join('\n\n');

  await send(ctx, body, keyboard, id);
}

export async function showCancelEventConfirm(ctx: BotContext, id: number): Promise<void> {
  const user = actor(ctx);
  const event = await eventDiscovery.event(user, id);

  if (event.cancelled) {
    throw new DraftInputError('Эта игра уже отменена.');
  }

  if (isEventEnded(event)) {
    throw new DraftInputError('Эта игра уже завершилась.');
  }

  const registeredCount = event.registered ?? 0;

  const notifyNote =
    registeredCount > 0
      ? `Записанные игроки (${registeredCount}) получат уведомление об отмене в личные сообщения (если у них открыт диалог с ботом).`
      : 'Записанных игроков для уведомления в ЛС нет.';

  await send(
    ctx,
    [
      '🗑 Отменить игру?',
      eventLabel(event, true),
      `Пост регистрации в группе будет обновлён с пометкой «Игра отменена», а кнопки записи будут удалены.\n\n${notifyNote}`,
    ].join('\n\n'),
    new InlineKeyboard()
      .text('🗑 Отменить игру', `ev:cancelok:${id}`)
      .text('← Назад', `ev:card:${id}`),
    id,
  );
}

export async function cancelEventAndNotify(
  ctx: BotContext,
  user: DraftActor,
  id: number,
): Promise<string> {
  const event = await eventDiscovery.event(user, id);
  const cancelled = await eventDrafts.cancelEvent(user, id);

  if (cancelled.chatId && cancelled.messageId) {
    const cancelledPost = `🚫 <b>Игра отменена</b>\n\n${escapeHtml(normalizeLegacyScheduleHeader(cancelled.description))}`;

    await ctx.api
      .editMessageText(Number(cancelled.chatId), Number(cancelled.messageId), cancelledPost, {
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: [] },
      })
      .catch((error) =>
        logger.warn('Could not update registration post after event cancellation', {
          error,
          eventId: id,
          operation: 'cancel_event_post',
        }),
      );
  }

  let notified = 0;

  if (cancelled.attendeeUserIds.length > 0) {
    const dmText = `🚫 Игра отменена:\n\n${eventLabel(event, true)}\n\nЕсли у вас есть вопросы, напишите организатору клуба.`;

    for (const userId of cancelled.attendeeUserIds) {
      try {
        await ctx.api.sendMessage(Number(userId), dmText);
        notified++;
      } catch (dmError) {
        logger.warn('Could not DM attendee about event cancellation', {
          error: dmError,
          eventId: id,
          userId,
          operation: 'cancel_event_dm',
        });
      }
    }
  }

  return cancelled.attendeeUserIds.length > 0
    ? `✅ Игра отменена (уведомлено игроков в ЛС: ${notified} из ${cancelled.attendeeUserIds.length})`
    : '✅ Игра отменена';
}

export async function executeCancelEvent(ctx: BotContext, id: number): Promise<void> {
  const user = actor(ctx);
  const notice = await cancelEventAndNotify(ctx, user, id);

  await showEvent(ctx, id, notice);
}

export async function showPublicationStatus(
  ctx: BotContext,
  id: number,
  status?: import('../../delivery/publicationService').PublicationStatus,
  notice?: string,
): Promise<void> {
  const user = actor(ctx);
  const current = status ?? (await publications.status(user, id));
  const keyboard = new InlineKeyboard();

  if (canRetryPublication(current)) {
    keyboard.text('🔄 Повторить отправку', `ev:retry:${id}`).row();
  }

  keyboard.text('← Назад', `ev:card:${id}`);

  const report = publicationReport(current, true);

  await send(ctx, notice ? `${notice}\n\n${report}` : report, keyboard, id);
}

export async function showRemovePlayerPicker(ctx: BotContext, id: number, page = 0): Promise<void> {
  const user = actor(ctx);
  const event = await eventDiscovery.event(user, id);

  if (event.registration_deleted || !event.chat_id || !event.message_id) {
    throw new DraftInputError('Пост регистрации недоступен или удалён.');
  }

  const rows = await eventDiscovery.removableAttendees(user, id, page);
  const keyboard = new InlineKeyboard();

  for (const entry of rows.slice(0, 8)) {
    const label = `${entry.name}${entry.guests > 0 ? ` (+${entry.guests})` : ''}`;

    keyboard.text(label, `ev:rmc:${id}:${entry.id}`).row();
  }

  if (page > 0) {
    keyboard.text('← Пред.', `ev:rmp:${id}:${page - 1}`);
  }

  if (rows.length > 8) {
    keyboard.text('Далее →', `ev:rmp:${id}:${page + 1}`);
  }

  keyboard.row().text('← К игре', `ev:card:${id}`);

  await send(
    ctx,
    `➖ Удалить игрока\nСтраница ${page + 1}\n\n${eventLabel(event, true)}\n\n${rows.length ? 'Выберите участника для удаления:' : 'Список участников пуст.'}`,
    keyboard,
    id,
  );
}

export async function showRemovePlayerConfirm(
  ctx: BotContext,
  id: number,
  attendeeId: number,
): Promise<void> {
  const user = actor(ctx);
  const entry = await eventDiscovery.attendeeById(user, id, attendeeId);

  if (!entry) {
    throw new DraftInputError('Участник уже удалён или не найден.');
  }

  const guestNote = entry.guests > 0 ? ` и его гостей (+${entry.guests})` : '';

  await send(
    ctx,
    `Удалить «${entry.name}»${guestNote} из списка участников?`,
    new InlineKeyboard()
      .text('🗑 Удалить', `ev:rmok:${id}:${attendeeId}`)
      .text('← Назад', `ev:rmp:${id}:0`),
    id,
  );
}

export async function executeRemovePlayer(
  ctx: BotContext,
  id: number,
  attendeeId: number,
): Promise<void> {
  const user = actor(ctx);

  const [event, entry] = await Promise.all([
    eventDiscovery.event(user, id),
    eventDiscovery.attendeeById(user, id, attendeeId),
  ]);

  if (!entry) {
    throw new DraftInputError('Участник уже удалён или не найден.');
  }

  if (event.registration_deleted || !event.chat_id || !event.message_id) {
    throw new DraftInputError('Пост регистрации недоступен или удалён.');
  }

  const actorName = ctx.from
    ? `${ctx.from.first_name} ${ctx.from.last_name || ''}`.trim()
    : undefined;

  const result = await attendance.change({
    organisationId: user.organisationId,
    eventId: id,
    actorId: user.actorId,
    actorName,
    actorUsername: ctx.from?.username,
    requestKey: `menu-remove:${ctx.me.id}:${ctx.update.update_id}`,
    source: {
      chatId: Number(event.chat_id),
      topicId: event.topic_id ?? 0,
      messageId: Number(event.message_id),
    },
    action: { kind: 'manual_remove', name: entry.name, attendeeId: entry.id },
  });

  if (result.status === 'changed') {
    await updateAttendeeList(
      ctx,
      id,
      Number(event.chat_id),
      Number(event.message_id),
      user.organisationId,
    );
  }

  await showEvent(
    ctx,
    id,
    result.status === 'changed' ? '✅ Участник удалён' : '⚠️ Участник уже был удалён',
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
    keyboard.text('← Пред.', `ev:history:${id}:${cancellations ? 1 : 0}:${page - 1}`);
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
    `${cancellations ? '🚪 Кто вышел' : '📜 История записей'}\nСтраница ${page + 1}\n\n${eventLabel(event, true)}\n\n${historyText(rows.slice(0, 10))}\n\nДанные доступны с момента включения истории.`,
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
    new InlineKeyboard()
      .text('👥 Состав', `ev:roster:${id}:0`)
      .row()
      .text('← Назад', `ev:card:${id}`),
    id,
  );
}

export async function showRoster(
  ctx: BotContext,
  id: number,
  page = 0,
  notice?: string,
): Promise<void> {
  await requirePrivateAttendance(ctx);
  const user = actor(ctx);
  const event = await eventDiscovery.event(user, id);
  const rows = await eventDiscovery.roster(user, id, page);
  const keyboard = new InlineKeyboard();

  if (page > 0) {
    keyboard.text('← Пред.', `ev:roster:${id}:${page - 1}`);
  }

  if (rows.length > 10) {
    keyboard.text('Далее →', `ev:roster:${id}:${page + 1}`);
  }

  if (
    !event.cancelled &&
    !event.registration_deleted &&
    event.attendance < event.max_attendees &&
    rows.length > 0
  ) {
    keyboard.row().text('➕ +1 к участнику', `ev:gpick:${id}:0`);
  }

  keyboard.row().text('← Назад', `ev:card:${id}`);

  const names = rows
    .slice(0, 10)
    .map(
      (row, index) =>
        `${row.guest ? '   ↳' : `${row.playerNumber ?? page * 10 + index + 1}.`} ${row.name}`,
    )
    .join('\n');

  await send(
    ctx,
    `${notice ? `${notice}\n\n` : ''}👥 Текущий состав\nСтраница ${page + 1}\n\n${eventLabel(event, true)}\n\n${names || 'Записей на этой странице нет.'}${rows[0] ? `\n\nВсего участников: ${rows[0].total}/${event.max_attendees}` : ''}`,
    keyboard,
    id,
  );
}

export async function showAddGuestPicker(ctx: BotContext, id: number, page = 0): Promise<void> {
  const user = actor(ctx);
  const event = await eventDiscovery.event(user, id);

  if (event.cancelled || event.registration_deleted || !event.chat_id || !event.message_id) {
    throw new DraftInputError('Пост регистрации недоступен или удалён.');
  }

  if (event.attendance >= event.max_attendees) {
    throw new DraftInputError(`Места закончились (${event.attendance}/${event.max_attendees}).`);
  }

  const rows = await eventDiscovery.removableAttendees(user, id, page);
  const keyboard = new InlineKeyboard();

  for (const entry of rows.slice(0, 8)) {
    keyboard.text(`+1 к ${entry.name}`, `ev:gadd:${id}:${entry.id}`).row();
  }

  if (page > 0) {
    keyboard.text('← Пред.', `ev:gpick:${id}:${page - 1}`);
  }

  if (rows.length > 8) {
    keyboard.text('Далее →', `ev:gpick:${id}:${page + 1}`);
  }

  keyboard.row().text('← К составу', `ev:roster:${id}:0`);

  await send(
    ctx,
    `➕ Добавить гостя (+1)\nСтраница ${page + 1}\n\n${eventLabel(event, true)}\n\n${rows.length ? 'Выберите участника, к которому добавить +1:' : 'Список участников пуст.'}`,
    keyboard,
    id,
  );
}

export async function executeAddGuestToAttendee(
  ctx: BotContext,
  id: number,
  attendeeId: number,
): Promise<void> {
  const user = actor(ctx);

  const [event, entry] = await Promise.all([
    eventDiscovery.event(user, id),
    eventDiscovery.attendeeById(user, id, attendeeId),
  ]);

  if (!entry) {
    throw new DraftInputError('Участник не найден.');
  }

  if (event.cancelled || event.registration_deleted || !event.chat_id || !event.message_id) {
    throw new DraftInputError('Пост регистрации недоступен или удалён.');
  }

  const actorName = ctx.from
    ? `${ctx.from.first_name} ${ctx.from.last_name || ''}`.trim()
    : undefined;

  let suffix = 1;
  let guestName = `${entry.name} (+1)`;
  let result = await attendance.change({
    organisationId: user.organisationId,
    eventId: id,
    actorId: user.actorId,
    actorName,
    actorUsername: ctx.from?.username,
    requestKey: `menu-guest:${ctx.me.id}:${ctx.update.update_id}:${suffix}`,
    source: {
      chatId: Number(event.chat_id),
      topicId: event.topic_id ?? 0,
      messageId: Number(event.message_id),
    },
    action: { kind: 'manual_add', name: guestName },
  });

  while (result.status === 'already_present' && suffix < 10) {
    suffix++;
    guestName = `${entry.name} (+1 #${suffix})`;
    result = await attendance.change({
      organisationId: user.organisationId,
      eventId: id,
      actorId: user.actorId,
      actorName,
      actorUsername: ctx.from?.username,
      requestKey: `menu-guest:${ctx.me.id}:${ctx.update.update_id}:${suffix}`,
      source: {
        chatId: Number(event.chat_id),
        topicId: event.topic_id ?? 0,
        messageId: Number(event.message_id),
      },
      action: { kind: 'manual_add', name: guestName },
    });
  }

  if (result.status === 'full') {
    throw new DraftInputError(
      `Места закончились (${result.before}/${result.maxAttendees ?? result.before}).`,
    );
  }

  if (result.status === 'changed') {
    await updateAttendeeList(
      ctx,
      id,
      Number(event.chat_id),
      Number(event.message_id),
      user.organisationId,
    );
  }

  await showRoster(ctx, id, 0, `✅ Гость «${guestName}» добавлен`);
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
    } else if (/^ev:(card|status|retry):[1-9]\d*$/.test(data)) {
      const [, kind, id] = data.split(':');

      if ((kind === 'status' || kind === 'retry') && mapping.event_id !== Number(id)) {
        throw new DraftInputError('Событие недоступно.');
      }

      if (kind === 'card') {
        await showEvent(ctx, Number(id));
      } else if (kind === 'status') {
        await showPublicationStatus(ctx, Number(id));
      } else {
        const retried = await publications.publish(user, Number(id), ctx.api);

        await showPublicationStatus(ctx, Number(id), retried);
      }
    } else if (/^ev:rmp:[1-9]\d*:\d+$/.test(data)) {
      const [, , id, page] = data.split(':');

      if (mapping.event_id !== Number(id)) {
        throw new DraftInputError('Событие недоступно.');
      }

      await showRemovePlayerPicker(ctx, Number(id), Number(page));
    } else if (/^ev:rmc:[1-9]\d*:[1-9]\d*$/.test(data)) {
      const [, , id, attendeeId] = data.split(':');

      if (mapping.event_id !== Number(id)) {
        throw new DraftInputError('Событие недоступно.');
      }

      await showRemovePlayerConfirm(ctx, Number(id), Number(attendeeId));
    } else if (/^ev:rmok:[1-9]\d*:[1-9]\d*$/.test(data)) {
      const [, , id, attendeeId] = data.split(':');

      if (mapping.event_id !== Number(id)) {
        throw new DraftInputError('Событие недоступно.');
      }

      await executeRemovePlayer(ctx, Number(id), Number(attendeeId));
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
    } else if (/^ev:qpick:[rshc]:[1-9]\d*$/.test(data)) {
      const [, , kindCode, id] = data.split(':');
      const eventId = Number(id);

      if (ctx.adminSession?.form?.ai) {
        const cleared = await adminSessions.change(ctx.adminSession, { form: null });

        useSession(ctx, cleared);
      }

      const kindMap = {
        r: 'roster',
        s: 'summary',
        h: 'history',
        c: 'cancellations',
      } as const;
      const fullKind = kindMap[kindCode as keyof typeof kindMap];

      if (fullKind === 'summary') {
        await showAttendanceSummary(ctx, eventId);
      } else if (fullKind === 'roster') {
        await showRoster(ctx, eventId, 0);
      } else {
        await showHistory(ctx, eventId, fullKind === 'cancellations', 0);
      }

      if (ctx.chat && ctx.from) {
        conversationMemory.record(ctx.chat.id, ctx.from.id, {
          user: 'выбор игры',
          botAction: `attendance_query:${fullKind}`,
          eventRefHint: `id:${eventId}`,
        });
      }
    } else if (/^ev:cancel:[1-9]\d*$/.test(data)) {
      const [, , id] = data.split(':');

      if (mapping.event_id !== Number(id)) {
        throw new DraftInputError('Событие недоступно.');
      }

      await showCancelEventConfirm(ctx, Number(id));
    } else if (/^ev:cancelok:[1-9]\d*$/.test(data)) {
      const [, , id] = data.split(':');

      if (mapping.event_id !== Number(id)) {
        throw new DraftInputError('Событие недоступно.');
      }

      await executeCancelEvent(ctx, Number(id));
    } else if (/^ev:gpick:[1-9]\d*:\d+$/.test(data)) {
      const [, , id, page] = data.split(':');

      if (mapping.event_id !== Number(id)) {
        throw new DraftInputError('Событие недоступно.');
      }

      await showAddGuestPicker(ctx, Number(id), Number(page));
    } else if (/^ev:gadd:[1-9]\d*:[1-9]\d*$/.test(data)) {
      const [, , id, attendeeId] = data.split(':');

      if (mapping.event_id !== Number(id)) {
        throw new DraftInputError('Событие недоступно.');
      }

      await executeAddGuestToAttendee(ctx, Number(id), Number(attendeeId));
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
  bot.callbackQuery(/^ev:/, discoveryCallback);
}
