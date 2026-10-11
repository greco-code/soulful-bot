import { randomUUID } from 'node:crypto';
import { InlineKeyboard } from 'grammy';

import type { BotContext } from '../../types';
import { adminSessions } from '../../services/adminSessions';
import type { AdminSession, AdminForm } from '../../services/adminSessionService';

import { eventDrafts } from '../../services/eventDrafts';

import { DraftInputError, object, text } from '../../services/eventDraftValues';
import type { Settings } from '../../services/eventDraftValues';
import {
  defaultEventTemplate,
  defaultAnnouncementTemplate,
} from '../../services/eventPresentation';

import {
  notificationKinds,
  notificationPolicy,
  parseNotifications,
} from '../../services/notificationSettings';

import {
  formLabels,
  visibleFormLabels,
  settingLabels,
  formHours,
  formFieldHint,
} from '../adminFormValues';

import type { NotificationKind } from '../../services/notificationSettings';

import { actor, button, panel, useSession, notifications, notificationLabels } from './context';
import { home, showPins } from './screens';

export async function showForm(ctx: BotContext, session: AdminSession, notice = ''): Promise<void> {
  const form = session.form;

  if (!form) {
    await home(ctx, session);

    return;
  }

  if (form.deliveryReview || form.setupReview) {
    await panel(
      ctx,
      `${notice ? `${notice}\n\n` : ''}${form.deliveryReview?.text ?? form.setupReview?.text}\n\nОтветьте на этот предпросмотр «да», чтобы подтвердить, или «нет», чтобы отменить.`,
      new InlineKeyboard()
        .text('Подтвердить', button(session, 'confirm'))
        .text('Отмена', button(session, 'cancel')),
    );

    if (ctx.adminSession?.panel_message_id) {
      await adminSessions.rememberAiMessage(session, ctx.adminSession.panel_message_id);
    }

    return;
  }

  const keyboard = new InlineKeyboard();

  if (form.ai?.connectTarget) {
    await panel(
      ctx,
      `Подключение чата/темы\n\n${form.ai.connectTarget.title}\n\n${form.ai.request}\n\nОтветьте новыми данными или «продолжить», чтобы подготовить предпросмотр.`,
      keyboard.text('Отмена', button(session, 'cancel')),
    );

    if (ctx.adminSession?.panel_message_id) {
      await adminSessions.rememberAiMessage(session, ctx.adminSession.panel_message_id);
    }

    return;
  }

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
    `${notice ? `${notice}\n\n` : ''}${form.advanced ? 'Дополнительные настройки' : form.kind === 'edit' ? 'Изменить событие' : form.kind === 'event' ? 'Новое событие' : form.kind === 'venue' ? 'Площадка' : form.kind === 'defaults' ? 'Настройки организации' : 'Администрирование'}\n\n${lines.join('\n\n')}\n\n${form.kind === 'event' || form.kind === 'edit' ? 'Время в Торонто. Окончание по умолчанию в тот же день.\n' : ''}Форма сохраняется на один час.`,
    keyboard,
  );
}

export async function startForm(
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

export async function field(ctx: BotContext, session: AdminSession, name: string): Promise<void> {
  const form = session.form;

  if (
    !form ||
    form.deliveryReview ||
    form.setupReview ||
    form.ai?.connectTarget ||
    !Object.prototype.hasOwnProperty.call(formLabels(form), name)
  ) {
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

export async function formNotifications(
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

export async function changeFormNotification(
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

export async function preview(ctx: BotContext, session: AdminSession): Promise<void> {
  const form = session.form;

  if (!form) {
    throw new DraftInputError('Нет активной формы.');
  }

  if (form.deliveryReview || form.setupReview || form.ai?.connectTarget) {
    await showForm(ctx, session);

    return;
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
