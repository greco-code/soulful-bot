import { object } from '../../../utils/input';
import { randomUUID } from 'node:crypto';
import { InlineKeyboard } from 'grammy';

import type { BotContext } from '../../../types/index';
import { adminSessions } from '../adminSessions';
import type { AdminSession, AdminForm, AdminFormKind } from '../adminSessionService';

import { eventDrafts } from '../../events/eventDrafts';

import type { Settings } from '../../events/eventDraftValues';
import {
  defaultEventTemplate,
  defaultAnnouncementTemplate,
  friendlyDate,
} from '../../events/eventPresentation';

import {
  formLabels,
  visibleFormLabels,
  settingLabels,
  formHours,
  formFieldHint,
} from '../commands/adminFormValues';
import {
  QUICK_TIME_PRESETS,
  formTitle,
  isFormDirty,
  quickDateChips,
} from '../commands/quickSchedule';

import { actor, button, panel, useSession } from './context';
import { home } from './screens';
import { showBindWizard } from '../../organisations/commands/bindWizard';

function formReturnTo(kind: AdminFormKind): NonNullable<AdminForm['returnTo']> {
  switch (kind) {
    case 'edit':
    case 'player_add':
    case 'broadcast':
      return 'event';
    case 'event_search':
      return 'events';
    case 'venue':
      return 'venues';
    case 'defaults':
      return 'settings';
    case 'admin_add':
      return 'admins';
    case 'org_create':
      return 'orgs';
    case 'bind_wizard':
      return 'chats';
    default:
      return 'home';
  }
}

export async function showDraftSwitch(ctx: BotContext, session: AdminSession): Promise<void> {
  const form = session.form;

  if (!form) {
    await home(ctx, session);

    return;
  }

  await panel(
    ctx,
    `У вас есть незавершённый черновик «${formTitle(form)}». Что сделать?`,
    new InlineKeyboard()
      .text('Продолжить черновик', button(session, 'swkeep'))
      .row()
      .text('Начать заново', button(session, 'swnew'))
      .row()
      .text('← Назад', button(session, 'swback')),
  );
}

export async function showTimePicker(
  ctx: BotContext,
  session: AdminSession,
  manual = false,
): Promise<void> {
  const form = session.form;

  if (!form || !['event', 'edit', 'venue', 'defaults'].includes(form.kind)) {
    await home(ctx, session);

    return;
  }

  const config = await eventDrafts.configuration(actor(session));
  const hours = formHours(form, config.defaults, config.venues);

  const current =
    hours.startTime && hours.endTime
      ? `${hours.startTime}–${hours.endTime} (Toronto)`
      : 'не задано';
  const keyboard = new InlineKeyboard();

  if (manual) {
    keyboard
      .text('🕐 Начало (HH:mm)', button(session, 'field:startTime'))
      .text('🕐 Конец (HH:mm)', button(session, 'field:endTime'))
      .row();

    if (form.kind === 'event' || form.kind === 'edit') {
      keyboard.text('🗓 Дата окончания', button(session, 'field:endDate')).row();
    }

    keyboard.text('← Назад', button(session, 'timepick'));

    await panel(
      ctx,
      `🕐 Ввод времени вручную\n\nСейчас: ${current}\n\nВыберите, какое поле изменить:`,
      keyboard,
    );

    return;
  }

  for (const preset of QUICK_TIME_PRESETS) {
    const active = hours.startTime === preset.startTime && hours.endTime === preset.endTime;

    keyboard.text(`${active ? '✓ ' : ''}${preset.label}`, button(session, `tp:${preset.id}`)).row();
  }

  keyboard
    .text('✏️ Ввести вручную', button(session, 'timemanual'))
    .row()
    .text('← Назад', button(session, 'back'));

  await panel(ctx, `🕐 Выберите время игры\n\nСейчас: ${current}`, keyboard);
}

async function showEventBasicForm(
  ctx: BotContext,
  session: AdminSession,
  form: AdminForm,
  notice: string,
): Promise<void> {
  const values = form.values;
  const settings = object(values.settings ?? {});
  const config = await eventDrafts.configuration(actor(session));
  const hours = formHours(form, config.defaults, config.venues);

  const shared: Partial<Settings> = {
    template: defaultEventTemplate,
    announcementTemplate: defaultAnnouncementTemplate,
    announcementLink: true,
    ...config.defaults,
  };

  const venueName = typeof values.venue === 'string' && values.venue ? values.venue : 'не выбрана';
  const dateValue = typeof values.date === 'string' ? values.date : undefined;
  const endDateValue = typeof values.endDate === 'string' ? values.endDate : undefined;

  const dateDisplay = dateValue
    ? endDateValue && endDateValue !== dateValue
      ? `${friendlyDate(dateValue, true, true)} — ${friendlyDate(endDateValue, true, true)}`
      : friendlyDate(dateValue, true, true)
    : 'не выбрана';

  const startText =
    settings.startTime !== undefined
      ? String(settings.startTime)
      : hours.startTime
        ? `${hours.startTime} (наследуется)`
        : 'не задано';

  const endText =
    settings.endTime !== undefined
      ? String(settings.endTime)
      : hours.endTime
        ? `${hours.endTime} (наследуется)`
        : 'не задано';

  const effectivePrice = settings.price ?? shared.price;
  const effectiveCurrency = settings.currency ?? shared.currency ?? 'CAD';
  const effectiveMin = settings.min ?? shared.min;
  const effectiveMax = settings.max ?? shared.max;

  const priceLine =
    effectivePrice !== undefined
      ? `💰 $${effectivePrice} ${effectiveCurrency}`
      : '💰 Стоимость: не задана';

  const limitsLine =
    effectiveMin !== undefined || effectiveMax !== undefined
      ? `👥 ${effectiveMin ?? '—'}–${effectiveMax ?? '—'}`
      : '👥 Лимиты: не заданы';

  const registrations = config.destinations.filter((row) => row.purposes.includes('registrations'));
  const multipleDestinations = form.kind === 'event' && registrations.length > 1;

  const selectedRegistration =
    typeof values.registrationId === 'number'
      ? registrations.find((row) => row.id === values.registrationId)
      : registrations.length === 1
        ? registrations[0]
        : undefined;

  const summaryLines = [
    `📍 Площадка: ${venueName}`,
    `🗓 Дата: ${dateDisplay}`,
    `🕐 Начало (HH:mm): ${startText}`,
    `🕐 Конец (HH:mm): ${endText}`,
    `${priceLine} · ${limitsLine}`,
    multipleDestinations
      ? `💬 Чат регистрации: ${selectedRegistration ? `${selectedRegistration.chat_title ? `${selectedRegistration.chat_title} — ` : ''}${selectedRegistration.name}` : 'не выбран'}`
      : '',
  ].filter(Boolean);

  const keyboard = new InlineKeyboard();

  const chips = quickDateChips(new Date(Date.now()), {
    startTime: hours.startTime,
    requireFuture: form.kind === 'event',
  });

  for (let index = 0; index < chips.length; index++) {
    const chip = chips[index];
    const selected = dateValue === chip.date;

    keyboard.text(`${selected ? '✓ ' : ''}${chip.label}`, button(session, `dp:${chip.date}`));

    if (index % 2 === 1 || index === chips.length - 1) {
      keyboard.row();
    }
  }

  keyboard
    .text('🗓 Другая дата', button(session, 'field:date'))
    .row()
    .text('📍 Сменить площадку', button(session, 'field:venue'))
    .text('🕐 Изменить время', button(session, 'timepick'))
    .row();

  if (multipleDestinations) {
    keyboard.text('💬 Чат регистрации', button(session, 'field:registrationId')).row();
  }

  keyboard
    .text('⚙️ Дополнительно', button(session, 'advanced'))
    .text('👁 Предпросмотр', button(session, 'preview'))
    .row()
    .text('← Назад', button(session, 'formparent'))
    .text('✖ Отмена', button(session, 'cancel'));

  const header =
    form.kind === 'edit' ? '✏️ Редактирование игры · Основное' : '➕ Новая игра · Основное';

  await panel(
    ctx,
    `${notice ? `${notice}\n\n` : ''}${header}\n\n${summaryLines.join('\n')}\n\nВремя по Торонто.`,
    keyboard,
  );
}

async function showEventAdvancedMenu(
  ctx: BotContext,
  session: AdminSession,
  form: AdminForm,
  notice: string,
): Promise<void> {
  const keyboard = new InlineKeyboard()
    .text('💰 Цена и оплата', button(session, 'adv:pricing'))
    .row()
    .text('👥 Лимиты и текст', button(session, 'adv:limits'))
    .row()
    .text('🔔 Анонсы и закрепления', button(session, 'adv:delivery'))
    .row()
    .text('👁 Предпросмотр', button(session, 'preview'))
    .row()
    .text('← Назад', button(session, 'basic'))
    .text('✖ Отмена', button(session, 'cancel'));

  await panel(
    ctx,
    `${notice ? `${notice}\n\n` : ''}⚙️ Дополнительные настройки · ${formTitle(form)}\n\nВыберите раздел:`,
    keyboard,
  );
}

export async function showForm(ctx: BotContext, session: AdminSession, notice = ''): Promise<void> {
  const form = session.form;

  if (!form) {
    await home(ctx, session);

    return;
  }

  if (form.deliveryReview || form.setupReview) {
    const isBroadcast = form.deliveryReview?.kind === 'broadcast';
    const keyboard = new InlineKeyboard();

    if (isBroadcast) {
      keyboard
        .text('📨 Отправить', button(session, 'confirm'))
        .row()
        .text('✏️ Изменить', button(session, 'field:body'))
        .text('✖ Отмена', button(session, 'cancel'));
    } else {
      keyboard
        .text('Сохранить', button(session, 'confirm'))
        .text('✖ Отмена', button(session, 'cancel'));
    }

    await panel(
      ctx,
      `${notice ? `${notice}\n\n` : ''}${form.deliveryReview?.text ?? form.setupReview?.text}${isBroadcast ? '' : '\n\nСохранить изменения?'}`,
      keyboard,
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
      keyboard.text('✖ Отмена', button(session, 'cancel')),
    );

    if (ctx.adminSession?.panel_message_id) {
      await adminSessions.rememberAiMessage(session, ctx.adminSession.panel_message_id);
    }

    return;
  }

  if (form.field) {
    const hint = formFieldHint(form.field);
    const label = formLabels(form)[form.field] ?? form.field;
    const isGroup = ctx.chat?.type !== 'private';
    const isQuickSingleField = ['event_search', 'player_add', 'broadcast'].includes(form.kind);

    if (!isQuickSingleField) {
      keyboard.text('← Назад', button(session, 'back'));
    }

    keyboard.text('✖ Отмена', button(session, 'cancel'));

    const promptBody = isGroup
      ? `${notice ? `${notice}\n\n` : ''}Ответьте (Reply) на это сообщение, чтобы ввести «${label}».${hint ? `\n\n${hint}` : ''}`
      : `${notice ? `${notice}\n\n` : ''}Введите: ${label}.${hint ? `\n\n${hint}` : ''}`;

    await panel(ctx, promptBody, keyboard);

    if (isGroup && ctx.adminSession?.panel_message_id) {
      await adminSessions.rememberPrompt(session, ctx.adminSession.panel_message_id);
      session.input_message_id = ctx.adminSession.panel_message_id;
    }

    return;
  }

  if (form.kind === 'bind_wizard') {
    await showBindWizard(ctx, session, notice);

    return;
  }

  if (form.kind === 'event' || form.kind === 'edit') {
    if (!form.advanced) {
      await showEventBasicForm(ctx, session, form, notice);

      return;
    }

    if (!form.advancedGroup || form.advancedGroup === 'menu') {
      await showEventAdvancedMenu(ctx, session, form, notice);

      return;
    }
  }

  const values = form.values;
  const settings = object(values[form.kind === 'venue' ? 'defaults' : 'settings'] ?? {});
  const lines: string[] = [];

  const config = ['event', 'edit', 'venue', 'defaults'].includes(form.kind)
    ? await eventDrafts.configuration(actor(session))
    : { defaults: {}, venues: [], destinations: [], defaultVenueId: undefined };
  const hours = formHours(form, config.defaults, config.venues);

  const shared: Partial<Settings> = {
    template: defaultEventTemplate,
    announcementTemplate: defaultAnnouncementTemplate,
    announcementLink: true,
    ...config.defaults,
  };

  const multipleDestinations =
    config.destinations?.filter((row) => row.purposes.includes('registrations')).length > 1;

  if (form.kind === 'defaults' && !form.advanced) {
    const defaultVenue = config.venues.find((row) => row.id === config.defaultVenueId);
    const priceValue = values.price ?? shared.price;
    const currencyValue = values.currency ?? shared.currency ?? 'CAD';
    const paymentValue = values.payment ?? shared.payment;
    const minValue = values.min ?? shared.min;
    const maxValue = values.max ?? shared.max;
    const startValue = values.startTime ?? shared.startTime;
    const endValue = values.endTime ?? shared.endTime;

    const defaultsSummary = [
      `💰 Стоимость: ${priceValue !== undefined ? `$${priceValue} ${currencyValue}` : 'не задана'}`,
      `💳 Текст оплаты: ${
        paymentValue
          ? String(paymentValue)
              .replace(/\s*\n\s*/g, ' ')
              .slice(0, 100)
          : 'не задан'
      }`,
      `👥 Минимум / Максимум: ${minValue ?? '—'} / ${maxValue ?? '—'}`,
      `📍 Площадка по умолчанию: ${defaultVenue ? defaultVenue.name : 'не выбрана'}`,
      `🕐 Часы по умолчанию: ${startValue && endValue ? `${startValue}–${endValue}` : 'не заданы'}`,
    ];

    keyboard
      .text('💰 Стоимость', button(session, 'field:price'))
      .text('💳 Текст оплаты', button(session, 'field:payment'))
      .row()
      .text('👥 Минимум', button(session, 'field:min'))
      .text('👥 Максимум', button(session, 'field:max'))
      .row()
      .text('📍 Площадка по умолчанию', button(session, 'defvenuepick'))
      .row()
      .text('🕐 Часы по умолчанию', button(session, 'timepick'))
      .row()
      .text('📝 Шаблоны постов и анонсов', button(session, 'advanced'))
      .row()
      .text('👁 Предпросмотр', button(session, 'preview'))
      .row()
      .text('← Назад', button(session, 'formparent'))
      .text('✖ Отмена', button(session, 'cancel'));

    await panel(
      ctx,
      `${notice ? `${notice}\n\n` : ''}⚙️ Параметры клуба\n\n${defaultsSummary.join('\n\n')}`,
      keyboard,
    );

    return;
  }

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

  keyboard.text('👁 Предпросмотр', button(session, 'preview')).row();

  const backAction =
    form.advanced && (form.kind === 'event' || form.kind === 'edit')
      ? 'adv:menu'
      : form.advanced
        ? 'basic'
        : 'formparent';

  keyboard.text('← Назад', button(session, backAction)).text('✖ Отмена', button(session, 'cancel'));

  const groupTitles: Record<'pricing' | 'limits' | 'delivery', string> = {
    pricing: '💰 Цена и оплата',
    limits: '👥 Лимиты и текст',
    delivery: '🔔 Анонсы и закрепления',
  };

  const title =
    form.advanced && form.kind === 'defaults'
      ? '📝 Шаблоны постов и анонсов'
      : form.advanced && form.advancedGroup && form.advancedGroup !== 'menu'
        ? groupTitles[form.advancedGroup]
        : form.kind === 'venue'
          ? '📍 Площадка'
          : form.kind === 'defaults'
            ? '⚙️ Параметры клуба'
            : formTitle(form);

  await panel(
    ctx,
    `${notice ? `${notice}\n\n` : ''}${title}\n\n${lines.join('\n\n')}${form.kind === 'event' || form.kind === 'edit' ? '\n\nВремя по Торонто.' : ''}`,
    keyboard,
  );
}

export async function replaceForm(
  ctx: BotContext,
  session: AdminSession,
  kind: AdminFormKind,
  values: Record<string, unknown> = {},
  initialField: string | null = null,
): Promise<void> {
  if (
    kind === 'event' &&
    values.venue === undefined &&
    values.venueId === undefined &&
    values.oneOffVenue === undefined
  ) {
    const config = await eventDrafts.configuration(actor(session));
    const venue = config.venues.find((row) => row.id === config.defaultVenueId);

    if (venue) {
      values = { ...values, venueId: venue.id, venue: venue.name };
    }
  }

  const next = await adminSessions.change(session, {
    form: {
      id: randomUUID(),
      kind,
      field: initialField,
      values,
      returnTo: formReturnTo(kind),
      dirty: false,
    },
    newForm: true,
  });

  useSession(ctx, next);
  await showForm(ctx, next);
}

export async function startForm(
  ctx: BotContext,
  session: AdminSession,
  kind: AdminFormKind,
  values: Record<string, unknown> = {},
  initialField: string | null = null,
): Promise<void> {
  if (session.form) {
    if (isFormDirty(session.form)) {
      const next = await adminSessions.change(session, {
        form: {
          ...session.form,
          pendingSwitch: { kind, values },
        },
      });

      useSession(ctx, next);
      await showDraftSwitch(ctx, next);

      return;
    }
  }

  await replaceForm(ctx, session, kind, values, initialField);
}
