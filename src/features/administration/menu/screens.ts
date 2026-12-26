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
import { formTitle } from '../commands/quickSchedule';

import { notificationKinds, notificationPolicy } from '../../delivery/notificationSettings';

import { actor, button, panel, useSession } from './context';
import { pins } from '../../delivery/pins';
import { notifications } from '../../delivery/notifications';
import { notificationLabels } from '../../delivery/notificationSettings';

export async function choices(ctx: BotContext, session: AdminSession): Promise<void> {
  const list = await organisations.list(Number(session.actor_id));
  const keyboard = new InlineKeyboard();

  for (const org of list) {
    keyboard.text(org.name, button(session, `select:${org.id}`)).row();
  }

  if (await organisations.isAppAdmin(Number(session.actor_id))) {
    keyboard.text('Создать организацию', button(session, 'neworg')).row();
  }

  if (session.organisation_id !== null) {
    keyboard.text('← Назад', button(session, 'home'));
  }

  await panel(
    ctx,
    list.length ? 'Выберите организацию:' : 'Нет доступных организаций.',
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

  const draftLine = session.form ? `📝 Незавершённый черновик: ${formTitle(session.form)}` : '';

  const keyboard = new InlineKeyboard()
    .text('➕ Создать игру', button(session, 'new'))
    .row()
    .text('🗓 Игры', button(session, 'events'))
    .text('📍 Площадки', button(session, 'venues'))
    .row()
    .text('⚙️ Настройки', button(session, 'settings'));

  if (ctx.chat?.type === 'private') {
    keyboard.text('🎭 Мой профиль', 'p:home');
  }

  if (ctx.chat?.type === 'private' && (list.length > 1 || isAppAdmin)) {
    keyboard.row().text('🔁 Сменить клуб', button(session, 'orgs'));
  }

  if (session.form) {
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
    keyboard.text(venue.name, button(session, `venueform:${venue.id}`)).row();
  }

  await panel(
    ctx,
    'Сохранённые площадки:',
    keyboard
      .text('Добавить', button(session, 'newvenue'))
      .row()
      .text('← Назад', button(session, 'home')),
  );
}

export async function showAdmins(ctx: BotContext, session: AdminSession): Promise<void> {
  const user = actor(session);
  const people = await adminSessions.people(user);
  const ids = await organisations.admins(user.actorId, user.organisationId);
  const keyboard = new InlineKeyboard();

  for (const id of ids) {
    const person = people.find((row) => row.user_id === id);

    keyboard
      .text(
        `Удалить: ${person?.display_name || `Telegram ID ${id}`}`,
        button(session, `askremove:${id}`),
      )
      .row();
  }

  for (const person of people.filter((row) => !row.admin)) {
    keyboard
      .text(
        `Добавить: ${person.display_name}${person.username ? ` (@${person.username})` : ''}`,
        button(session, `askadd:${person.user_id}`),
      )
      .row();
  }

  keyboard
    .text('Добавить по Telegram ID', button(session, 'externaladmin'))
    .row()
    .text('← Назад', button(session, 'settings'));
  await panel(ctx, 'Админы\n\nКого меняем?', keyboard);
}

export async function showNotifications(
  ctx: BotContext,
  session: AdminSession,
  eventId: number | null,
): Promise<void> {
  const user = actor(session);
  const config = await notifications.configure(user, eventId);
  const keyboard = new InlineKeyboard();

  for (const kind of notificationKinds) {
    const policy = notificationPolicy(config.defaults, config.overrides, kind);

    keyboard
      .text(
        `${policy.enabled ? '✅' : '🔕'} ${notificationLabels[kind]}`,
        button(session, `toggle:${eventId ?? 0}:${kind}`),
      )
      .text('Куда', button(session, `notifydest:${eventId ?? 0}:${kind}`))
      .row();
  }

  if (eventId !== null) {
    keyboard.text('Как в организации', button(session, `inherit:${eventId}`)).row();
  }

  await panel(
    ctx,
    `${eventId === null ? 'Уведомления организации' : 'Уведомления события'}\n\nМинимум — порог участников в настройках игры.\n«Куда» — чат или тема для уведомления.`,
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
    keyboard.text('Как в организации', button(session, `pinreset:${eventId}`)).row();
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
    `Закрепление ${eventId === null ? 'организации' : 'события'}\n\nТолько новые посты. Старые останутся как есть.`,
    keyboard,
  );
}
