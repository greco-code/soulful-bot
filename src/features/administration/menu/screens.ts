import { DraftInputError } from '../../../utils/input';
import { pinKinds, parsePins } from '../../delivery/pinService';

import { InlineKeyboard } from 'grammy';

import type { BotContext } from '../../../types/index';
import { adminSessions } from '../adminSessions';
import type { AdminSession } from '../adminSessionService';
import { organisations } from '../../organisations/organisations';
import { eventDrafts } from '../../events/eventDrafts';
import { eventDiscovery } from '../../events/eventDiscovery';
import { eventLabel } from '../../events/eventDiscoveryValues';
import { formTitle, isFormDirty } from '../commands/quickSchedule';

import { notificationKinds, notificationPolicy } from '../../delivery/notificationSettings';

import { actor, button, panel, useSession } from './context';
import { pins } from '../../delivery/pins';
import { notifications } from '../../delivery/notifications';
import { notificationLabels } from '../../delivery/notificationSettings';
import { venueSummary } from '../../events/eventPresentation';
import type { Destination } from '../../organisations/organisationService';
import type { NotificationKind } from '../../delivery/notificationSettings';

export async function choices(ctx: BotContext, session: AdminSession): Promise<void> {
  const list = await organisations.list(Number(session.actor_id));
  const keyboard = new InlineKeyboard();

  for (const org of list) {
    keyboard.text(org.name, button(session, `select:${org.id}`)).row();
  }

  if (await organisations.isAppAdmin(Number(session.actor_id))) {
    keyboard.text('Создать клуб', button(session, 'neworg')).row();
  }

  if (session.organisation_id !== null) {
    keyboard.text('← Назад', button(session, 'home'));
  }

  await panel(
    ctx,
    list.length ? 'Выберите клуб:' : 'Нет доступных клубов.',
    keyboard,
    undefined,
    session.organisation_id === null,
  );
}

export async function home(ctx: BotContext, session: AdminSession): Promise<void> {
  const actorId = Number(session.actor_id);
  const list = await organisations.list(actorId);

  if (session.organisation_id === null) {
    if (list.length === 1 && ctx.chat?.type === 'private') {
      session = await adminSessions.change(session, { organisationId: list[0].id, form: null });
      useSession(ctx, session);
    } else {
      await choices(ctx, session);

      return;
    }
  }

  const org = list.find((row) => row.id === session.organisation_id);

  if (!org) {
    const next = await adminSessions.change(session, { organisationId: null, form: null });

    useSession(ctx, next);

    if (list.length === 1 && ctx.chat?.type === 'private') {
      const selected = await adminSessions.change(next, { organisationId: list[0].id, form: null });

      useSession(ctx, selected);
      await home(ctx, selected);

      return;
    }

    await choices(ctx, next);

    return;
  }

  const isAppAdmin = ctx.chat?.type === 'private' ? await organisations.isAppAdmin(actorId) : false;

  let nextEventLine = '';

  try {
    const upcoming = await eventDiscovery.list(actor(session), false, 0, '');
    const nextEvent = Array.isArray(upcoming) ? upcoming[0] : undefined;

    if (nextEvent) {
      nextEventLine = `Ближайшая игра: ${eventLabel(nextEvent)} (${nextEvent.attendance}/${nextEvent.max_attendees})`;
    }
  } catch {
    // Non-fatal: Admin Home still renders if next-game summary is unavailable.
  }

  const hasDirtyDraft = Boolean(session.form && isFormDirty(session.form));

  const draftLine =
    hasDirtyDraft && session.form ? `📝 Незавершённый черновик: ${formTitle(session.form)}` : '';

  const keyboard = new InlineKeyboard()
    .text('➕ Создать игру', button(session, 'new'))
    .row()
    .text('🗓 Игры', button(session, 'events'))
    .text('📍 Площадки', button(session, 'venues'))
    .row()
    .text('⚙️ Настройки', button(session, 'settings'));

  if (ctx.chat?.type === 'private') {
    keyboard.text('🎭 Режим игрока', 'p:home');
  }

  if (ctx.chat?.type === 'private' && (list.length > 1 || isAppAdmin)) {
    keyboard.row().text('🔁 Сменить клуб', button(session, 'orgs'));
  }

  if (hasDirtyDraft) {
    keyboard.row().text('📝 Продолжить черновик', button(session, 'resume'));
  }

  const lines = [
    `⚙️ ${org.name} · Админ-панель`,
    nextEventLine,
    draftLine,
    'Выберите действие:',
  ].filter(Boolean);

  await panel(ctx, lines.join('\n\n'), keyboard, undefined, true);
}

export async function showVenues(ctx: BotContext, session: AdminSession): Promise<void> {
  const config = await eventDrafts.configuration(actor(session));
  const keyboard = new InlineKeyboard();

  for (const venue of config.venues) {
    const isDefault = venue.id === config.defaultVenueId;

    keyboard
      .text(`${isDefault ? '⭐ ' : ''}${venue.name}`, button(session, `venueview:${venue.id}`))
      .row();
  }

  await panel(
    ctx,
    config.venues.length
      ? '📍 Сохранённые площадки (⭐ — по умолчанию):'
      : '📍 Сохранённые площадки\n\nПлощадок пока нет.',
    keyboard
      .text('➕ Добавить площадку', button(session, 'newvenue'))
      .row()
      .text('← Назад', button(session, 'home')),
  );
}

export async function showVenueCard(
  ctx: BotContext,
  session: AdminSession,
  venueId: number,
): Promise<void> {
  const config = await eventDrafts.configuration(actor(session));
  const venue = config.venues.find((row) => row.id === venueId);

  if (!venue) {
    throw new DraftInputError('Площадка недоступна.');
  }

  const isDefault = venue.id === config.defaultVenueId;

  const keyboard = new InlineKeyboard().text(
    '✏️ Изменить',
    button(session, `venueform:${venue.id}`),
  );

  if (!isDefault) {
    keyboard
      .row()
      .text('⭐ Сделать по умолчанию', button(session, `venuedef:${venue.id}`))
      .row()
      .text('🗑 Удалить площадку', button(session, `venuedel:${venue.id}`));
  }

  keyboard.row().text('← Назад', button(session, 'venues'));

  await panel(
    ctx,
    `${isDefault ? '⭐ Площадка по умолчанию\n\n' : ''}${venueSummary(venue)}`,
    keyboard,
  );
}

const ADMIN_PAGE_SIZE = 8;

type KnownPerson = { user_id: string; display_name: string; username: string | null };

async function resolveUnknownPeople(
  ctx: BotContext,
  ids: string[],
  people: KnownPerson[],
): Promise<KnownPerson[]> {
  const known = [...people];

  for (const id of ids) {
    if (known.some((row) => row.user_id === id)) {
      continue;
    }

    if (ctx.from && String(ctx.from.id) === id) {
      const displayName = `${ctx.from.first_name} ${ctx.from.last_name || ''}`.trim();

      known.push({ user_id: id, display_name: displayName, username: ctx.from.username ?? null });
      continue;
    }

    try {
      const chat = await ctx.api.getChat(Number(id));

      if (chat.type === 'private') {
        const displayName = `${chat.first_name} ${chat.last_name || ''}`.trim();
        const username = chat.username ?? null;

        known.push({ user_id: id, display_name: displayName, username });
        await adminSessions
          .remember(Number(id), displayName, username ?? undefined)
          .catch(() => {});
      }
    } catch {
      // User has not opened a chat with the bot or is unreachable; fall back cleanly.
    }
  }

  return known;
}

function formatPersonLabel(id: string, people: KnownPerson[], currentActorId?: number): string {
  const person = people.find((row) => row.user_id === id);
  const selfBadge = currentActorId !== undefined && id === String(currentActorId) ? ' (Вы)' : '';

  if (!person) {
    return `Участник (ID ${id} · не открывал бота)${selfBadge}`;
  }

  return `${person.display_name}${person.username ? ` (@${person.username})` : ''}${selfBadge}`;
}

export async function showAdmins(ctx: BotContext, session: AdminSession): Promise<void> {
  const user = actor(session);

  const [rawPeople, ids] = await Promise.all([
    adminSessions.people(user),
    organisations.admins(user.actorId, user.organisationId),
  ]);

  const people = await resolveUnknownPeople(ctx, ids, rawPeople);
  const removable = ids.filter((id) => id !== String(user.actorId));

  const lines = ids.map(
    (id, index) => `${index + 1}. ${formatPersonLabel(id, people, user.actorId)}`,
  );

  const keyboard = new InlineKeyboard()
    .text('➕ Добавить админа', button(session, 'admadd:0'))
    .row();

  if (removable.length > 0) {
    keyboard.text('➖ Удалить админа', button(session, 'admrem:0')).row();
  }

  keyboard.text('← Назад', button(session, 'settings'));

  await panel(ctx, `👮 Администраторы клуба\n\n${lines.join('\n') || 'Список пуст.'}`, keyboard);
}

export async function showAdminAddPicker(
  ctx: BotContext,
  session: AdminSession,
  page = 0,
): Promise<void> {
  const user = actor(session);
  const people = await adminSessions.people(user);
  const candidates = people.filter((row) => !row.admin);
  const totalPages = Math.max(1, Math.ceil(candidates.length / ADMIN_PAGE_SIZE));
  const safePage = Math.max(0, Math.min(page, totalPages - 1));

  const slice = candidates.slice(safePage * ADMIN_PAGE_SIZE, (safePage + 1) * ADMIN_PAGE_SIZE);

  const keyboard = new InlineKeyboard();

  for (const person of slice) {
    keyboard
      .text(
        `${person.display_name}${person.username ? ` (@${person.username})` : ''}`,
        button(session, `askadd:${person.user_id}`),
      )
      .row();
  }

  if (safePage > 0) {
    keyboard.text('← Пред.', button(session, `admadd:${safePage - 1}`));
  }

  if (safePage + 1 < totalPages) {
    keyboard.text('След. →', button(session, `admadd:${safePage + 1}`));
  }

  if (safePage > 0 || safePage + 1 < totalPages) {
    keyboard.row();
  }

  keyboard
    .text('🔢 По Telegram ID', button(session, 'externaladmin'))
    .row()
    .text('← Назад', button(session, 'admins'));

  await panel(
    ctx,
    `➕ Добавить администратора${totalPages > 1 ? ` (стр. ${safePage + 1}/${totalPages})` : ''}\n\n${slice.length ? 'Выберите участника клуба или укажите Telegram ID:' : 'Нет доступных участников. Вы можете добавить администратора по Telegram ID.'}`,
    keyboard,
  );
}

export async function showAdminRemovePicker(
  ctx: BotContext,
  session: AdminSession,
  page = 0,
): Promise<void> {
  const user = actor(session);

  const [rawPeople, allIds] = await Promise.all([
    adminSessions.people(user),
    organisations.admins(user.actorId, user.organisationId),
  ]);

  const ids = allIds.filter((id) => id !== String(user.actorId));
  const people = await resolveUnknownPeople(ctx, ids, rawPeople);

  const totalPages = Math.max(1, Math.ceil(ids.length / ADMIN_PAGE_SIZE));
  const safePage = Math.max(0, Math.min(page, totalPages - 1));
  const slice = ids.slice(safePage * ADMIN_PAGE_SIZE, (safePage + 1) * ADMIN_PAGE_SIZE);

  const keyboard = new InlineKeyboard();

  for (const id of slice) {
    keyboard.text(formatPersonLabel(id, people), button(session, `askremove:${id}`)).row();
  }

  if (safePage > 0) {
    keyboard.text('← Пред.', button(session, `admrem:${safePage - 1}`));
  }

  if (safePage + 1 < totalPages) {
    keyboard.text('След. →', button(session, `admrem:${safePage + 1}`));
  }

  if (safePage > 0 || safePage + 1 < totalPages) {
    keyboard.row();
  }

  keyboard.text('← Назад', button(session, 'admins'));

  await panel(
    ctx,
    `➖ Удалить администратора${totalPages > 1 ? ` (стр. ${safePage + 1}/${totalPages})` : ''}\n\n${slice.length ? 'Выберите, кого удалить (удалить самого себя нельзя):' : 'Других администраторов для удаления нет.'}`,
    keyboard,
  );
}

function targetChatNames(
  destinations: Destination[],
  kind: NotificationKind,
  destinationIds?: number[],
): string {
  const eligible = destinations.filter(
    (row) =>
      row.purposes.includes(kind === 'announcement' ? 'announcements' : 'notifications') &&
      (kind === 'announcement' || row.is_private),
  );

  const active = destinationIds
    ? eligible.filter((row) => destinationIds.includes(row.id))
    : eligible;

  if (!active.length) {
    return 'не подключены';
  }

  return active
    .map((row) => (row.chat_title ? `${row.chat_title} — ${row.name}` : row.name))
    .join(', ');
}

export async function showNotifications(
  ctx: BotContext,
  session: AdminSession,
  eventId: number | null,
): Promise<void> {
  const user = actor(session);

  const [config, orgConfig] = await Promise.all([
    notifications.configure(user, eventId),
    eventDrafts.configuration(user),
  ]);
  const destinations = orgConfig?.destinations ?? [];
  const keyboard = new InlineKeyboard();

  const annPolicy = notificationPolicy(config.defaults, config.overrides, 'announcement');
  const minPolicy = notificationPolicy(config.defaults, config.overrides, 'minimum_reached');
  const belowPolicy = notificationPolicy(config.defaults, config.overrides, 'below_minimum');

  for (const kind of notificationKinds) {
    const policy = notificationPolicy(config.defaults, config.overrides, kind);

    const kindBadge =
      kind === 'announcement'
        ? '📣 Анонс'
        : kind === 'minimum_reached'
          ? '🟢 Минимум набран'
          : '🔴 Меньше минимума';

    keyboard
      .text(
        `${policy.enabled ? '✅' : '🔕'} ${kindBadge}`,
        button(session, `toggle:${eventId ?? 0}:${kind}`),
      )
      .text('📍 Куда', button(session, `notifydest:${eventId ?? 0}:${kind}`))
      .row();
  }

  if (eventId !== null) {
    keyboard.text('Как в клубе', button(session, `inherit:${eventId}`)).row();
  }

  const lines = [
    `🔔 ${eventId === null ? 'Анонсы и алерты клуба' : 'Анонсы и алерты игры'}`,
    `📣 Публичные анонсы:\n• ${notificationLabels.announcement}: ${annPolicy.enabled ? 'вкл' : 'выкл'} → ${targetChatNames(destinations, 'announcement', annPolicy.destinationIds)}`,
    `🔔 Приватные алерты админам:\n• ${notificationLabels.minimum_reached}: ${minPolicy.enabled ? 'вкл' : 'выкл'} → ${targetChatNames(destinations, 'minimum_reached', minPolicy.destinationIds)}\n• ${notificationLabels.below_minimum}: ${belowPolicy.enabled ? 'вкл' : 'выкл'} → ${targetChatNames(destinations, 'below_minimum', belowPolicy.destinationIds)}`,
  ];

  await panel(
    ctx,
    lines.join('\n\n'),
    keyboard.text(
      '← Назад',
      button(session, eventId === null ? 'settings' : `pinevent:${eventId}`),
    ),
  );
}

export async function showPins(
  ctx: BotContext,
  session: AdminSession,
  eventId: number | null | 'draft',
): Promise<void> {
  if (eventId === 'draft' && session.form?.kind !== 'event') {
    throw new DraftInputError('Форма события недоступна.');
  }

  const config = await pins.configure(actor(session), eventId === 'draft' ? null : eventId);

  const overrides =
    eventId === 'draft' ? parsePins(session.form?.values.pins ?? {}) : config.overrides;
  const keyboard = new InlineKeyboard();

  for (const kind of pinKinds) {
    const enabled = overrides[kind] ?? config.defaults[kind] ?? false;

    keyboard
      .text(
        `${enabled ? '📌' : '➖'} ${kind === 'registration' ? 'Пост регистрации' : 'Анонс'}`,
        button(session, `pin:${eventId ?? 0}:${kind}`),
      )
      .row();
  }

  if (eventId !== null) {
    keyboard.text('Как в клубе', button(session, `pinreset:${eventId}`)).row();
  }

  keyboard.text(
    '← Назад',
    button(
      session,
      eventId === 'draft' ? 'back' : eventId === null ? 'settings' : `pinevent:${eventId}`,
    ),
  );
  await panel(
    ctx,
    `📌 Закрепление постов (${eventId === null ? 'клуб' : 'игра'})\n\nТолько новые посты. Старые останутся как есть.`,
    keyboard,
  );
}
