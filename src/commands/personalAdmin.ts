import { PinService, pinKinds, parsePins } from '../services/pinService';
import { randomUUID } from 'node:crypto';
import { InlineKeyboard, Keyboard } from 'grammy';
import type { Bot, Context } from 'grammy';
import type { BotContext } from '../types';
import { adminSessions } from '../services/adminSessions';
import type { AdminSession, AdminForm } from '../services/adminSessionService';
import { organisations } from '../services/organisations';
import { eventDrafts } from '../services/eventDrafts';
import type { DraftActor } from '../services/eventDraftService';
import { DraftInputError, object, text } from '../services/eventDraftValues';
import type { Settings } from '../services/eventDraftValues';
import { defaultEventTemplate, defaultAnnouncementTemplate } from '../services/eventPresentation';
import { pool } from '../db/db';
import { NotificationService } from '../services/notificationService';
import {
  notificationKinds,
  notificationPolicy,
  parseNotifications,
} from '../services/notificationSettings';
import { eventDiscovery } from '../services/eventDiscovery';
import { showEvents, showEvent } from './eventDiscovery';
import { publications } from '../services/publications';
import { publicationReport } from '../services/publicationValues';
import { menuMessage } from '../utils/menuMessage';
import { logger } from '../utils/logger';
import { MessageText } from '../const';
import { chatTopic } from '../middleware/organisation';
import {
  formLabels,
  visibleFormLabels,
  settingLabels,
  applyFormInput,
  formHours,
  formFieldHint,
} from './adminFormValues';

import type { NotificationKind } from '../services/notificationSettings';

const pins = new PinService(pool);
const notifications = new NotificationService(pool);

const notificationLabels = {
  announcement: 'Анонсы',
  minimum_reached: 'Минимум набран',
  below_minimum: 'Меньше минимума',
};

function source(ctx: BotContext): { actorId: number; chatId: number; topicId: number } {
  if (
    !ctx.from ||
    !ctx.chat ||
    (ctx.chat.type === 'private'
      ? ctx.chat.id !== ctx.from.id
      : !ctx.destination?.purposes.includes('admin'))
  ) {
    throw new DraftInputError('Используйте личный чат или настроенный чат/тему администраторов.');
  }

  return {
    actorId: ctx.from.id,
    chatId: ctx.chat.id,
    topicId: ctx.chat.type === 'private' ? 0 : (ctx.destination?.topic_id ?? 0),
  };
}

function actor(session: AdminSession): DraftActor {
  if (session.organisation_id === null) {
    throw new DraftInputError('Сначала выберите организацию.');
  }

  return {
    organisationId: session.organisation_id,
    actorId: Number(session.actor_id),
    chatId: Number(session.chat_id),
    topicId: session.topic_id ?? 0,
    privateChat: Number(session.chat_id) > 0,
  };
}

function useSession(ctx: BotContext, session: AdminSession): void {
  ctx.adminSession = session;
  ctx.adminActor = session.organisation_id === null ? undefined : actor(session);
  ctx.eventList = session.event_list ?? null;
}

function button(session: AdminSession, action: string): string {
  return `ui:${session.token}:${action}`;
}

async function panel(
  ctx: BotContext,
  value: string,
  keyboard: InlineKeyboard,
  draftId?: string,
  isHome = false,
): Promise<void> {
  if (
    !isHome &&
    ctx.adminSession &&
    !keyboard.inline_keyboard.flat().some((item) => item.text === 'Меню')
  ) {
    keyboard.row().text('Меню', `ui:${ctx.adminSession?.token}:home`);
  }

  const org = ctx.adminActor
    ? (await organisations.list(ctx.adminActor.actorId)).find(
        (row) => row.id === ctx.adminActor?.organisationId,
      )
    : undefined;
  const body = org && !isHome ? `${org.name}\n\n${value}` : value;

  const labelled =
    ctx.chat?.type !== 'private' && ctx.from
      ? `${ctx.from.first_name} · Панель администратора\n\n${body}`
      : body;
  const ids = await menuMessage(ctx, labelled, keyboard);

  if (ctx.adminActor) {
    for (const id of ids) {
      await eventDiscovery.saveCard(
        ctx.adminActor,
        id,
        null,
        draftId ?? null,
        ctx.eventList?.search ?? '',
        ctx.eventList ?? null,
      );
    }
  }
}

async function choices(ctx: BotContext, session: AdminSession): Promise<void> {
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

async function home(ctx: BotContext, session: AdminSession): Promise<void> {
  if (session.organisation_id === null) {
    await choices(ctx, session);

    return;
  }

  const list = await organisations.list(Number(session.actor_id));

  const org = list.find((row) => row.id === session.organisation_id);

  if (!org) {
    const next = await adminSessions.change(session, { organisationId: null, form: null });

    useSession(ctx, next);
    await choices(ctx, next);

    return;
  }

  const keyboard = new InlineKeyboard()
    .text('События', button(session, 'events'))
    .text('Создать событие', button(session, 'new'))
    .row()
    .text('Площадки', button(session, 'venues'))
    .text('Настройки', button(session, 'settings'))
    .row();

  if (
    ctx.chat?.type === 'private' &&
    (list.length > 1 || (await organisations.isAppAdmin(Number(session.actor_id))))
  ) {
    keyboard.text('Сменить организацию', button(session, 'orgs'));
  }

  if (session.form) {
    keyboard.row().text('Продолжить форму', button(session, 'resume'));
  }

  await panel(
    ctx,
    `${org.name}\n\nУправление событиями\nВыберите действие:`,
    keyboard,
    undefined,
    true,
  );
}

async function showForm(ctx: BotContext, session: AdminSession, notice = ''): Promise<void> {
  const form = session.form;

  if (!form) {
    await home(ctx, session);

    return;
  }

  const keyboard = new InlineKeyboard();

  if (form.field) {
    const hint = formFieldHint(form.field);

    await panel(
      ctx,
      `${notice ? `${notice}\n\n` : ''}Введите: ${formLabels(form)[form.field]}.${hint ? `\n\n${hint}` : ''}`,
      keyboard.text('← Назад', button(session, 'back')).text('Отмена', button(session, 'cancel')),
    );

    if (ctx.chat?.type !== 'private' && ctx.from) {
      const name = ctx.from.first_name;

      const prompt = await ctx.reply(
        `${name}, ответьте на это сообщение: ${formLabels(form)[form.field]}.`,
        {
          message_thread_id: session.topic_id || undefined,
          entities: [{ type: 'text_mention', offset: 0, length: name.length, user: ctx.from }],
          reply_markup: { force_reply: true, selective: true },
        },
      );

      await adminSessions.rememberPrompt(session, prompt.message_id);
      session.input_message_id = prompt.message_id;
    }

    return;
  }

  const values = form.values;
  const settings = object(values[form.kind === 'venue' ? 'defaults' : 'settings'] ?? {});
  const lines: string[] = [];

  const config = ['event', 'edit', 'venue', 'defaults'].includes(form.kind)
    ? await eventDrafts.configuration(actor(session))
    : { defaults: {}, venues: [], destinations: [] };
  const hours = formHours(form, config.defaults, config.venues);

  const shared: Partial<Settings> = {
    template: defaultEventTemplate,
    announcementTemplate: defaultAnnouncementTemplate,
    announcementLink: true,
    ...config.defaults,
  };

  const multipleDestinations =
    config.destinations?.filter((row) => row.purposes.includes('registrations')).length > 1;

  for (const [field, label] of Object.entries(visibleFormLabels(form, multipleDestinations))) {
    const value =
      Object.prototype.hasOwnProperty.call(settingLabels, field) && form.kind !== 'defaults'
        ? settings[field]
        : values[field];

    const inheritedHours = field === 'startTime' || field === 'endTime' ? hours[field] : undefined;

    const inheritedSetting = Object.prototype.hasOwnProperty.call(settingLabels, field)
      ? shared[field as keyof Settings]
      : undefined;

    const displayed =
      value === undefined && (inheritedHours !== undefined || inheritedSetting !== undefined)
        ? `${inheritedHours ?? inheritedSetting} (наследуется)`
        : value === undefined && field === 'endDate' && typeof values.date === 'string'
          ? `${values.date} (тот же день)`
          : value === undefined
            ? 'не задано / наследуется'
            : Array.isArray(value)
              ? value.join(', ')
              : typeof value === 'object'
                ? 'настроено'
                : String(value);

    const compact = displayed.replace(/\s*\n\s*/g, ' ');
    const summary = compact.length > 100 ? `${compact.slice(0, 99)}…` : compact;

    const priceDisplay =
      field === 'price' && (value !== undefined || inheritedSetting !== undefined)
        ? `$${summary}`
        : summary;

    lines.push(`${label}: ${priceDisplay}`);
    keyboard.text(label, button(session, `field:${field}`)).row();
  }

  keyboard.text('Предпросмотр', button(session, 'preview')).row();

  if (!form.advanced && ['event', 'edit', 'defaults'].includes(form.kind)) {
    keyboard.text('Дополнительные настройки', button(session, 'advanced')).row();
  }

  keyboard
    .text('← Назад', button(session, form.advanced ? 'basic' : 'formparent'))
    .text('Отмена', button(session, 'cancel'));

  await panel(
    ctx,
    `${form.advanced ? 'Дополнительные настройки' : form.kind === 'edit' ? 'Изменить событие' : form.kind === 'event' ? 'Новое событие' : form.kind === 'venue' ? 'Площадка' : form.kind === 'defaults' ? 'Настройки организации' : 'Администрирование'}\n\n${lines.join('\n\n')}\n\n${form.kind === 'event' || form.kind === 'edit' ? 'Время в Торонто. Окончание по умолчанию в тот же день.\n' : ''}Форма сохраняется на один час.`,
    keyboard,
  );
}

async function startForm(
  ctx: BotContext,
  session: AdminSession,
  kind: AdminForm['kind'],
  values: Record<string, unknown> = {},
): Promise<void> {
  if (session.form) {
    await showForm(ctx, session);

    return;
  }

  const returnTo =
    kind === 'edit'
      ? 'event'
      : kind === 'venue'
        ? 'venues'
        : kind === 'defaults'
          ? 'settings'
          : kind === 'admin_add'
            ? 'admins'
            : kind === 'org_create'
              ? 'orgs'
              : 'home';

  const next = await adminSessions.change(session, {
    form: { id: randomUUID(), kind, field: null, values, returnTo },
    newForm: true,
  });

  useSession(ctx, next);
  await showForm(ctx, next);
}

async function field(ctx: BotContext, session: AdminSession, name: string): Promise<void> {
  const form = session.form;

  if (!form || !Object.prototype.hasOwnProperty.call(formLabels(form), name)) {
    throw new DraftInputError('Форма недоступна. Откройте /menu.');
  }

  if (name === 'notifications') {
    await formNotifications(ctx, session);

    return;
  }

  if (name === 'pins') {
    await showPins(ctx, session, 'draft');

    return;
  }

  if (name === 'venue' || name === 'registrationId') {
    const config = await eventDrafts.configuration(actor(session));
    const keyboard = new InlineKeyboard();

    if (name === 'venue') {
      for (const venue of config.venues) {
        keyboard.text(venue.name, button(session, `venuepick:${venue.id}`)).row();
      }
    } else {
      for (const destination of config.destinations.filter((d) =>
        d.purposes.includes('registrations'),
      )) {
        keyboard
          .text(
            `${destination.chat_title || ''} ${destination.name}`.trim(),
            button(session, `destpick:${destination.id}`),
          )
          .row();
      }
    }

    keyboard.text('← Назад', button(session, 'back'));
    await panel(
      ctx,
      name === 'venue' ? 'Выберите сохранённую площадку:' : 'Выберите чат/тему регистрации:',
      keyboard,
    );

    return;
  }

  if (name === 'announcementLink') {
    const holder =
      form.kind === 'defaults'
        ? form.values
        : object(form.values[form.kind === 'venue' ? 'defaults' : 'settings'] ?? {});
    const changed = { ...holder, announcementLink: !(holder.announcementLink ?? true) };

    const values =
      form.kind === 'defaults'
        ? changed
        : { ...form.values, [form.kind === 'venue' ? 'defaults' : 'settings']: changed };

    const next = await adminSessions.change(session, {
      form: { ...form, values, draftId: undefined },
    });

    useSession(ctx, next);
    await showForm(ctx, next);

    return;
  }

  const next = await adminSessions.change(session, {
    form: { ...form, field: name, draftId: undefined },
  });

  useSession(ctx, next);
  await showForm(ctx, next);
}

async function showVenues(ctx: BotContext, session: AdminSession): Promise<void> {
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

async function showAdmins(ctx: BotContext, session: AdminSession): Promise<void> {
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
  await panel(
    ctx,
    'Администраторы организации\n\nВыберите администратора или добавьте нового:',
    keyboard,
  );
}

async function showNotifications(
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
        `${notificationLabels[kind]}: ${policy.enabled ? 'вкл' : 'выкл'}`,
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
    `${eventId === null ? 'Уведомления организации' : 'Уведомления события'}\n\nПереключатели применяются сразу.\n«Куда» выбирает чаты и темы для отправки.`,
    keyboard.text(
      '← Назад',
      button(session, eventId === null ? 'settings' : `pinevent:${eventId}`),
    ),
  );
}

async function showPins(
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
        `${kind === 'registration' ? 'Регистрация' : 'Анонсы'}: ${enabled ? 'вкл' : 'выкл'}`,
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
    `Закрепление ${eventId === null ? 'организации' : 'события'}\n\nБез уведомления участникам.\nВыключение не открепляет уже закреплённые посты.`,
    keyboard,
  );
}

async function formNotifications(
  ctx: BotContext,
  session: AdminSession,
  kind?: NotificationKind,
): Promise<void> {
  const form = session.form;

  if (!form || form.kind !== 'event') {
    throw new DraftInputError('Форма события недоступна.');
  }

  const config = await notifications.configure(actor(session), null);
  const overrides = parseNotifications(form.values.notifications ?? {});
  const keyboard = new InlineKeyboard();

  if (kind) {
    const policy = notificationPolicy(config.defaults, overrides, kind);

    const available = (await eventDrafts.configuration(actor(session))).destinations.filter(
      (row) =>
        row.purposes.includes(kind === 'announcement' ? 'announcements' : 'notifications') &&
        (kind === 'announcement' || row.is_private),
    );

    for (const row of available) {
      keyboard
        .text(
          `${!policy.destinationIds || policy.destinationIds.includes(row.id) ? '✓ ' : ''}${row.name}`,
          button(session, `fnd:${kind}:${row.id}`),
        )
        .row();
    }

    keyboard.text('← Назад', button(session, 'field:notifications'));
  } else {
    for (const type of notificationKinds) {
      const policy = notificationPolicy(config.defaults, overrides, type);

      keyboard
        .text(
          `${notificationLabels[type]}: ${policy.enabled ? 'вкл' : 'выкл'}`,
          button(session, `fnt:${type}`),
        )
        .text('Куда', button(session, `fnwhere:${type}`))
        .row();
    }

    keyboard.text('← Назад', button(session, 'back'));
  }

  await panel(
    ctx,
    'Уведомления нового события. Изменения применятся после подтверждения публикации.',
    keyboard,
  );
}

async function changeFormNotification(
  ctx: BotContext,
  session: AdminSession,
  action: string,
  raw?: string,
  destination?: string,
): Promise<void> {
  const kind = notificationKinds.find((value) => value === raw);
  const form = session.form;

  if (!kind || !form || form.kind !== 'event') {
    throw new DraftInputError('Форма уведомлений недоступна.');
  }

  if (action === 'fnwhere') {
    await formNotifications(ctx, session, kind);

    return;
  }

  const config = await notifications.configure(actor(session), null);
  const overrides = parseNotifications(form.values.notifications ?? {});
  const policy = notificationPolicy(config.defaults, overrides, kind);

  if (action === 'fnt') {
    overrides[kind] = { ...overrides[kind], enabled: !policy.enabled };
  } else {
    const available = (await eventDrafts.configuration(actor(session))).destinations.filter(
      (row) =>
        row.purposes.includes(kind === 'announcement' ? 'announcements' : 'notifications') &&
        (kind === 'announcement' || row.is_private),
    );
    const id = Number(destination);

    if (!available.some((row) => row.id === id)) {
      throw new DraftInputError('Назначение недоступно.');
    }

    const ids = policy.destinationIds ?? available.map((row) => row.id);

    overrides[kind] = {
      ...overrides[kind],
      destinationIds: ids.includes(id) ? ids.filter((value) => value !== id) : [...ids, id],
    };
  }

  session = await adminSessions.change(session, {
    form: { ...form, values: { ...form.values, notifications: overrides }, draftId: undefined },
  });
  useSession(ctx, session);
  await formNotifications(ctx, session, action === 'fnd' ? kind : undefined);
}

async function preview(ctx: BotContext, session: AdminSession): Promise<void> {
  const form = session.form;

  if (!form) {
    throw new DraftInputError('Нет активной формы.');
  }

  if (form.kind === 'admin_add' || form.kind === 'org_create') {
    const userId = Number(form.kind === 'admin_add' ? form.values.userId : form.values.adminId);

    const known =
      session.organisation_id === null
        ? undefined
        : (await adminSessions.people(actor(session))).find(
            (person) => Number(person.user_id) === userId,
          );

    const labelName = known
      ? `${known.display_name}${known.username ? ` (@${known.username})` : ''}`
      : userId === ctx.from?.id
        ? `${ctx.from.first_name} ${ctx.from.last_name || ''}`.trim()
        : `Telegram ID ${userId}`;

    const label =
      form.kind === 'admin_add'
        ? `Добавить администратора: ${labelName}`
        : `Создать организацию: ${text(form.values.name, 'название', 100)}\nПервый администратор: ${labelName}`;

    session = await adminSessions.change(session, { form: { ...form, reviewed: true } });
    useSession(ctx, session);
    await panel(
      ctx,
      label,
      new InlineKeyboard()
        .text('Подтвердить', button(session, 'confirm'))
        .text('← Назад', button(session, 'back')),
    );

    return;
  }

  const result = await eventDrafts.prepare(actor(session), form.kind, form.values);

  const next = await adminSessions.change(session, {
    form: { ...form, field: null, draftId: result.id },
  });

  useSession(ctx, next);
  await panel(
    ctx,
    result.text,
    new InlineKeyboard()
      .text(form.kind === 'event' ? 'Опубликовать' : 'Сохранить', button(next, 'confirm'))
      .row()
      .text('← Назад', button(next, 'back'))
      .text('Отмена', button(next, 'cancel')),
    result.id,
  );
}

async function confirm(ctx: BotContext, session: AdminSession): Promise<void> {
  const form = session.form;

  if (!form) {
    throw new DraftInputError('Нет активной формы.');
  }

  if ((form.kind === 'org_create' || form.kind === 'admin_add') && !form.reviewed) {
    throw new DraftInputError('Сначала проверьте изменения.');
  }

  if (form.kind === 'org_create') {
    if (!form.id) {
      throw new DraftInputError('Форма недоступна. Начните создание заново.');
    }

    const id = await organisations.create(
      Number(session.actor_id),
      text(form.values.name, 'название', 100),
      Number(form.values.adminId),
      form.id,
    );

    session = await adminSessions.change(session, { organisationId: id, form: null });
  } else if (form.kind === 'admin_add') {
    const user = actor(session);

    await organisations.setAdmin(
      user.actorId,
      user.organisationId,
      Number(form.values.userId),
      true,
    );
    session = await adminSessions.change(session, { form: null });
  } else {
    if (!form.draftId) {
      throw new DraftInputError('Сначала откройте предпросмотр.');
    }

    const user = actor(session);
    const result = await eventDrafts.confirm(user, form.draftId);

    session = await adminSessions.change(session, { form: null });
    useSession(ctx, session);

    if (result.eventId !== null) {
      if (form.kind === 'event') {
        await ctx.reply(
          publicationReport(await publications.publish(user, result.eventId, ctx.api)),
          { message_thread_id: session.topic_id || undefined },
        );
      } else {
        await ctx.reply('Изменения сохранены. Обновление поста поставлено в очередь.', {
          message_thread_id: session.topic_id || undefined,
        });
      }

      ctx.freshMenu = true;

      await showEvent(ctx, result.eventId);

      return;
    } else {
      await ctx.reply('Настройки сохранены.', { message_thread_id: session.topic_id || undefined });
    }
  }

  useSession(ctx, session);
  ctx.freshMenu = true;
  await formParent(ctx, session, form);
}

async function formParent(
  ctx: BotContext,
  session: AdminSession,
  form?: AdminForm | null,
): Promise<void> {
  const parent =
    form?.returnTo ??
    (form?.kind === 'edit'
      ? 'event'
      : form?.kind === 'venue'
        ? 'venues'
        : form?.kind === 'defaults'
          ? 'settings'
          : form?.kind === 'admin_add'
            ? 'admins'
            : form?.kind === 'org_create'
              ? 'orgs'
              : 'home');

  if (parent === 'event' && typeof form?.values.eventId === 'number') {
    await showEvent(ctx, form.values.eventId);
  } else if (parent === 'orgs') {
    await choices(ctx, session);
  } else {
    await dispatch(ctx, session, parent === 'event' ? 'home' : parent);
  }
}

async function dispatch(
  ctx: BotContext,
  session: AdminSession,
  action: string,
  value?: string,
  extra?: string,
): Promise<void> {
  useSession(ctx, session);
  const form = session.form;

  if (ctx.chat?.type !== 'private' && ['orgs', 'select', 'neworg'].includes(action)) {
    throw new DraftInputError('Управление организациями доступно в личном чате с ботом.');
  }

  if (action === 'home') {
    await home(ctx, session);
  } else if (action === 'cancel') {
    session = await adminSessions.change(session, { form: null });
    useSession(ctx, session);
    await formParent(ctx, session, form);
  } else if (action === 'formparent') {
    await formParent(ctx, session, form);
  } else if (action === 'resume') {
    await showForm(ctx, session);
  } else if (action === 'advanced' || action === 'basic') {
    if (!form || !['event', 'edit', 'defaults'].includes(form.kind)) {
      throw new DraftInputError('Форма недоступна.');
    }

    session = await adminSessions.change(session, {
      form: { ...form, field: null, advanced: action === 'advanced' },
    });
    useSession(ctx, session);
    await showForm(ctx, session);
  } else if (action === 'orgs') {
    await choices(ctx, session);
  } else if (action === 'select') {
    session = await adminSessions.change(session, { organisationId: Number(value), form: null });
    useSession(ctx, session);
    await home(ctx, session);
  } else if (action === 'events') {
    await showEvents(ctx);
  } else if (action === 'new') {
    await startForm(ctx, session, 'event');
  } else if (action === 'neworg') {
    if (!(await organisations.isAppAdmin(Number(session.actor_id)))) {
      throw new DraftInputError('Нет доступа.');
    }

    await startForm(ctx, session, 'org_create', { adminId: Number(session.actor_id) });
  } else if (action === 'newvenue') {
    await startForm(ctx, session, 'venue', { aliases: [], parking: '', contact: '', defaults: {} });
  } else if (action === 'venues') {
    await showVenues(ctx, session);
  } else if (action === 'venueform') {
    const venue = (await eventDrafts.configuration(actor(session))).venues.find(
      (row) => row.id === Number(value),
    );

    if (!venue) {
      throw new DraftInputError('Площадка недоступна.');
    }

    const { id: _id, ...values } = venue;

    await startForm(ctx, session, 'venue', values);
  } else if (action === 'settings') {
    await panel(
      ctx,
      'Настройки организации:',
      new InlineKeyboard()
        .text('Параметры событий', button(session, 'defaults'))
        .row()
        .text('Закрепление', button(session, 'pins:0'))
        .row()
        .text('Уведомления', button(session, 'notifications:0'))
        .row()
        .text('Администраторы', button(session, 'admins'))
        .row()
        .text('Подключить чат/тему', button(session, 'connect'))
        .row()
        .text('← Назад', button(session, 'home')),
    );
  } else if (action === 'pins' || action === 'pin' || action === 'pinreset') {
    const id = value === 'draft' ? 'draft' : Number(value) || null;

    if (action !== 'pins') {
      const kind = pinKinds.find((kind) => kind === extra);

      if (action === 'pin' && !kind) {
        throw new DraftInputError('Некорректный тип закрепления.');
      }

      const config = await pins.configure(actor(session), id === 'draft' ? null : id);

      const overrides =
        id === 'draft' ? parsePins(session.form?.values.pins ?? {}) : config.overrides;

      const patch =
        action === 'pinreset'
          ? { registration: null, announcement: null }
          : kind
            ? { [kind]: !(overrides[kind] ?? config.defaults[kind] ?? false) }
            : {};

      if (id === 'draft') {
        if (session.form?.kind !== 'event') {
          throw new DraftInputError('Форма события недоступна.');
        }

        session = await adminSessions.change(session, {
          form: {
            ...session.form,
            values: {
              ...session.form.values,
              pins: action === 'pinreset' ? {} : { ...overrides, ...patch },
            },
            draftId: undefined,
          },
        });
        useSession(ctx, session);
      } else {
        await pins.configure(actor(session), id, patch);
      }
    }

    await showPins(ctx, session, id);
  } else if (action === 'pinevent') {
    await showEvent(ctx, Number(value));
  } else if (action === 'defaults') {
    await startForm(ctx, session, 'defaults', {
      ...(await eventDrafts.configuration(actor(session))).defaults,
    });
  } else if (action === 'fnt' || action === 'fnd' || action === 'fnwhere') {
    await changeFormNotification(ctx, session, action, value, extra);
  } else if (action === 'field') {
    await field(ctx, session, value || '');
  } else if (action === 'back') {
    if (!form) {
      await home(ctx, session);
    } else {
      session = await adminSessions.change(session, {
        form: { ...form, field: null, draftId: undefined, reviewed: false },
      });
      useSession(ctx, session);
      await showForm(ctx, session);
    }
  } else if (action === 'preview') {
    await preview(ctx, session);
  } else if (action === 'confirm') {
    await confirm(ctx, session);
  } else if (action === 'venuepick' || action === 'destpick') {
    if (!form) {
      throw new DraftInputError('Нет активной формы.');
    }

    const config = await eventDrafts.configuration(actor(session));
    const values = { ...form.values };

    if (action === 'venuepick') {
      const venue = config.venues.find((row) => row.id === Number(value));

      if (!venue) {
        throw new DraftInputError('Площадка недоступна.');
      }

      values.venue = venue.name;
      values.venueId = venue.id;
    } else {
      if (
        !config.destinations.some(
          (row) => row.id === Number(value) && row.purposes.includes('registrations'),
        )
      ) {
        throw new DraftInputError('Назначение недоступно.');
      }

      values.registrationId = Number(value);
    }

    session = await adminSessions.change(session, {
      form: { ...form, values, field: null, draftId: undefined, reviewed: false },
    });
    useSession(ctx, session);
    await showForm(ctx, session);
  } else if (action === 'admins') {
    await showAdmins(ctx, session);
  } else if (action === 'externaladmin') {
    await startForm(ctx, session, 'admin_add');
  } else if (action === 'askadd') {
    const people = await adminSessions.people(actor(session));

    if (!people.some((row) => row.user_id === value)) {
      throw new DraftInputError('Пользователь недоступен.');
    }

    await startForm(ctx, session, 'admin_add', { userId: Number(value) });
  } else if (action === 'askremove') {
    const user = actor(session);

    if (!(await organisations.admins(user.actorId, user.organisationId)).includes(value || '')) {
      throw new DraftInputError('Администратор недоступен.');
    }

    const name =
      (await adminSessions.people(user)).find((row) => row.user_id === value)?.display_name ||
      `Telegram ID ${value}`;

    await panel(
      ctx,
      `Удалить администратора ${name}?`,
      new InlineKeyboard()
        .text('Удалить', button(session, `remove:${value}`))
        .text('← Назад', button(session, 'admins')),
    );
  } else if (action === 'remove') {
    const user = actor(session);

    await organisations.setAdmin(user.actorId, user.organisationId, Number(value), false);
    await ctx.reply('Администратор удалён.', { message_thread_id: session.topic_id || undefined });
    ctx.freshMenu = true;

    if (!(await organisations.canManage(user.actorId, user.organisationId))) {
      if (ctx.chat?.type !== 'private') {
        return;
      }

      session = await adminSessions.change(session, { organisationId: null, form: null });
      useSession(ctx, session);
      await choices(ctx, session);
    } else {
      await showAdmins(ctx, session);
    }
  } else if (action === 'connect') {
    await panel(
      ctx,
      `Перейдите в нужную группу и тему. Добавьте бота администратором и выполните:\n\n/destination_bind ${session.organisation_id} private|public registrations,announcements,admin,notifications Название\nВыберите нужные роли через запятую. Для notifications требуется приватная группа. Команда проверит ваши права и права бота.`,
      new InlineKeyboard().text('← Назад', button(session, 'settings')),
    );
  } else if (action === 'notifications') {
    await showNotifications(ctx, session, Number(value) || null);
  } else if (action === 'toggle' || action === 'notifydest') {
    const eventId = Number(value) || null;

    const kind = notificationKinds.find((kind) => kind === extra);

    if (!kind) {
      throw new DraftInputError('Некорректный тип уведомления.');
    }

    const config = await notifications.configure(actor(session), eventId);
    const policy = notificationPolicy(config.defaults, config.overrides, kind);

    if (action === 'toggle') {
      await notifications.configure(actor(session), eventId, {
        [kind]: { enabled: !policy.enabled },
      });
      await showNotifications(ctx, session, eventId);
    } else {
      const destinations = (await eventDrafts.configuration(actor(session))).destinations.filter(
        (row) =>
          row.purposes.includes(kind === 'announcement' ? 'announcements' : 'notifications') &&
          (kind === 'announcement' || row.is_private),
      );
      const keyboard = new InlineKeyboard();

      for (const row of destinations) {
        keyboard
          .text(
            `${!policy.destinationIds || policy.destinationIds.includes(row.id) ? '✓ ' : ''}${row.name}`,
            button(session, `nd:${value}:${kind}:${row.id}`),
          )
          .row();
      }

      await panel(
        ctx,
        `Куда отправлять: ${notificationLabels[kind]}`,
        keyboard.text('← Назад', button(session, `notifications:${value}`)),
      );
    }
  } else if (action === 'inherit') {
    await notifications.configure(
      actor(session),
      Number(value),
      Object.fromEntries(notificationKinds.map((kind) => [kind, {}])),
    );
    await showNotifications(ctx, session, Number(value));
  } else {
    throw new DraftInputError('Некорректное действие.');
  }
}

async function failure(ctx: BotContext, error: unknown, correction = false): Promise<void> {
  const known =
    error instanceof Error &&
    [
      'Нельзя удалить последнего администратора организации',
      'Нет доступа',
      'Некорректный ID',
    ].includes(error.message);

  (error instanceof DraftInputError || known ? logger.warn : logger.error)(
    'Personal administration request rejected or failed',
    {
      error,
      operation: 'personal_administration',
      updateId: ctx.update.update_id,
      organisationId: ctx.adminActor?.organisationId,
      userId: ctx.from?.id,
    },
  );

  if (correction && error instanceof DraftInputError && ctx.adminSession?.form?.field) {
    await showForm(ctx, ctx.adminSession, error.message);

    return;
  }

  await ctx.reply(
    error instanceof DraftInputError || known
      ? error.message
      : 'Не удалось выполнить действие. Откройте /menu и проверьте состояние.',
    { message_thread_id: ctx.destination?.topic_id || undefined },
  );
}

export async function personalMenu(ctx: BotContext): Promise<void> {
  if (ctx.chat?.type !== 'private' && !ctx.destination?.purposes.includes('admin')) {
    await ctx.reply(MessageText.Welcome, { message_thread_id: ctx.message?.message_thread_id });

    return;
  }

  try {
    const user = source(ctx);
    let session = await adminSessions.load(user.actorId, user.chatId, undefined, user.topicId);

    if (
      session.organisation_id !== null &&
      !(await organisations.canManage(user.actorId, session.organisation_id))
    ) {
      if (ctx.chat?.type !== 'private') {
        throw new DraftInputError('Нет доступа: нужны права администратора организации.');
      }

      session = await adminSessions.change(session, { organisationId: null, form: null });
    }

    session = await adminSessions.change(session, {});
    useSession(ctx, session);

    if (
      ctx.chat?.type === 'private' &&
      ctx.message?.text !== 'Меню' &&
      ((await organisations.list(user.actorId)).length ||
        (await organisations.isAppAdmin(user.actorId)))
    ) {
      await ctx.reply('Меню всегда доступно кнопкой рядом с полем ввода.', {
        reply_markup: new Keyboard().text('Меню').resized().persistent(),
      });
      ctx.freshMenu = true;
    }

    await home(ctx, session);
  } catch (error) {
    await failure(ctx, error);
  }
}

export async function personalCallback(ctx: BotContext): Promise<void> {
  await ctx.answerCallbackQuery().catch((error) =>
    logger.warn('Personal menu acknowledgement failed', {
      error,
      operation: 'personal_acknowledgement',
    }),
  );

  try {
    const user = source(ctx);
    const [, token, action, value, extra, last] = ctx.callbackQuery?.data?.split(':') || [];
    let session = await adminSessions.load(user.actorId, user.chatId, token, user.topicId);

    if (
      session.panel_message_id &&
      session.panel_message_id !== ctx.callbackQuery?.message?.message_id
    ) {
      throw new DraftInputError('Меню устарело. Откройте /menu.');
    }

    // Claim this panel before any side effect; concurrent or replayed buttons become stale.
    session = await adminSessions.change(session, {});
    useSession(ctx, session);

    if (action === 'nd') {
      const kind = notificationKinds.find((kind) => kind === extra);

      if (!kind || !last) {
        throw new DraftInputError('Некорректный тип уведомления или назначение.');
      }

      const eventId = Number(value) || null;
      const config = await notifications.configure(actor(session), eventId);
      const policy = notificationPolicy(config.defaults, config.overrides, kind);

      const available = (await eventDrafts.configuration(actor(session))).destinations.filter(
        (row) =>
          row.purposes.includes(kind === 'announcement' ? 'announcements' : 'notifications') &&
          (kind === 'announcement' || row.is_private),
      );
      const id = Number(last);

      if (!available.some((row) => row.id === id)) {
        throw new DraftInputError('Назначение недоступно.');
      }

      const ids = policy.destinationIds ?? available.map((row) => row.id);

      await notifications.configure(actor(session), eventId, {
        [kind]: {
          destinationIds: ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id],
        },
      });
      await dispatch(ctx, session, 'notifydest', value, kind);
    } else {
      await dispatch(ctx, session, action, value, extra);
    }
  } catch (error) {
    await failure(ctx, error);
  }
}

export async function personalEventCallback(ctx: BotContext): Promise<void> {
  await ctx.answerCallbackQuery().catch((error) =>
    logger.warn('Personal menu acknowledgement failed', {
      error,
      operation: 'personal_acknowledgement',
    }),
  );

  try {
    const user = source(ctx);
    let session = await adminSessions.load(user.actorId, user.chatId, undefined, user.topicId);

    useSession(ctx, session);

    const mapping = await eventDiscovery.mapping(
      actor(session),
      ctx.callbackQuery?.message?.message_id || 0,
      true,
    );

    if (
      !mapping ||
      (session.panel_message_id &&
        session.panel_message_id !== ctx.callbackQuery?.message?.message_id)
    ) {
      throw new DraftInputError('Карточка недоступна. Откройте /events.');
    }

    const [, action, id] = ctx.callbackQuery?.data?.split(':') || [];

    if (mapping.event_id !== Number(id)) {
      throw new DraftInputError('Событие недоступно.');
    }

    session = await adminSessions.change(session, {
      eventList: mapping.list_position ?? session.event_list ?? null,
    });
    useSession(ctx, session);

    if (action === 'pins') {
      await showPins(ctx, session, Number(id));
    } else if (action === 'edit') {
      await startForm(ctx, session, 'edit', await eventDrafts.editable(actor(session), Number(id)));
    } else {
      await showNotifications(ctx, session, Number(id));
    }
  } catch (error) {
    await failure(ctx, error);
  }
}

export async function personalText(ctx: BotContext, next: () => Promise<void>): Promise<void> {
  if (ctx.chat?.type === 'private' && ctx.message?.text === 'Меню') {
    await personalMenu(ctx);

    return;
  }

  if (!ctx.adminSession?.form?.field || !ctx.message?.text || ctx.message.text.startsWith('/')) {
    await next();

    return;
  }

  if (
    ctx.chat?.type !== 'private' &&
    (!ctx.destination?.purposes.includes('admin') ||
      ctx.adminSession.actor_id !== String(ctx.from?.id) ||
      ctx.adminSession.chat_id !== String(ctx.chat?.id) ||
      (ctx.adminSession.topic_id ?? 0) !== chatTopic(ctx) ||
      !ctx.adminSession.input_message_id ||
      ctx.message.reply_to_message?.message_id !== ctx.adminSession.input_message_id ||
      ctx.message.reply_to_message.from?.id !== ctx.me.id)
  ) {
    await next();

    return;
  }

  let correction = false;

  try {
    const config =
      ctx.adminSession.form.kind === 'event' || ctx.adminSession.form.kind === 'edit'
        ? await eventDrafts.configuration(actor(ctx.adminSession))
        : { defaults: {}, venues: [] };

    useSession(ctx, ctx.adminSession);
    const hours = formHours(ctx.adminSession.form, config.defaults, config.venues);

    correction = true;
    const form = applyFormInput(ctx.adminSession.form, ctx.message.text, hours);
    const session = await adminSessions.change(ctx.adminSession, { form });

    useSession(ctx, session);
    await showForm(ctx, session);
  } catch (error) {
    await failure(ctx, error, correction);
  }
}

export function setupPersonalAdministration(bot: Bot<Context>): void {
  bot.command(['start', 'menu'], personalMenu);
  bot.callbackQuery(/^ui:/, personalCallback);
  bot.callbackQuery(/^ev:(edit|notifications|pins):/, personalEventCallback);
  bot.on('message:text', personalText);
}
