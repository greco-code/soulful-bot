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
  formatTime12h,
  formatTimeRange12h,
  friendlyDate,
} from '../../events/eventPresentation';

import {
  formLabels,
  visibleFormLabels,
  settingLabels,
  formHours,
  formFieldHint,
  requiresFutureSchedule,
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
      ? formatTimeRange12h(hours.startTime, hours.endTime)
      : 'не задано';
  const keyboard = new InlineKeyboard();

  if (manual) {
    keyboard
      .text('🕐 Начало', button(session, 'field:startTime'))
      .text('🕐 Конец', button(session, 'field:endTime'))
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
      ? formatTime12h(String(settings.startTime))
      : hours.startTime
        ? `${formatTime12h(hours.startTime)} (наследуется)`
        : 'не задано';

  const endText =
    settings.endTime !== undefined
      ? formatTime12h(String(settings.endTime))
      : hours.endTime
        ? `${formatTime12h(hours.endTime)} (наследуется)`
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
    `🕐 Начало: ${startText}`,
    `🕐 Конец: ${endText}`,
    `${priceLine} · ${limitsLine}`,
    multipleDestinations
      ? `💬 Чат регистрации: ${selectedRegistration ? `${selectedRegistration.chat_title ? `${selectedRegistration.chat_title} — ` : ''}${selectedRegistration.name}` : 'не выбран'}`
      : '',
  ].filter(Boolean);

  const keyboard = new InlineKeyboard();

  const [sundayChip] = quickDateChips(new Date(Date.now()), {
    startTime: hours.startTime,
    requireFuture: requiresFutureSchedule(form),
  });

  if (sundayChip) {
    const selected = dateValue === sundayChip.date;

    keyboard.text(
      `${selected ? '✓ ' : ''}${sundayChip.label}`,
      button(session, `dp:${sundayChip.date}`),
    );
  }

  keyboard
    .text('📅 Дата', button(session, 'field:date'))
    .row()
    .text('📍 Площадка', button(session, 'field:venue'))
    .text('🕐 Время', button(session, 'timepick'))
    .row();

  if (multipleDestinations) {
    keyboard.text('💬 Чат регистрации', button(session, 'field:registrationId')).row();
  }

  keyboard
    .text('⚙️ Детали', button(session, 'advanced'))
    .text('👁 Превью', button(session, 'preview'))
    .row()
    .text(form.kind === 'edit' ? '💾 Сохранить' : '📣 Опубликовать', button(session, 'publishnow'))
    .row();

  if (isFormDirty(form)) {
    if (form.kind === 'event') {
      keyboard.text('💾 Черновик', button(session, 'savedraft'));
    } else {
      keyboard.text('← Назад', button(session, 'formparent'));
    }

    keyboard.text('✖ Отмена', button(session, 'cancel'));
  } else {
    keyboard.text('← Назад', button(session, 'cancel'));
  }

  const header =
    form.kind === 'edit' ? '✏️ Редактирование игры · Основное' : '➕ Новая игра · Основное';

  await panel(
    ctx,
    `${notice ? `${notice}\n\n` : ''}${header}\n\n${summaryLines.join('\n')}`,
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
    .text('👁 Превью', button(session, 'preview'))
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
    const isCancel = form.deliveryReview?.kind === 'cancel';
    const isDeleteVenue = form.deliveryReview?.kind === 'delete_venue';
    const keyboard = new InlineKeyboard();

    if (isBroadcast) {
      keyboard
        .text('📨 Опубликовать в чат', button(session, 'confirm'))
        .row()
        .text('✏️ Изменить', button(session, 'field:body'))
        .text('✖ Отмена', button(session, 'cancel'));
    } else if (isCancel) {
      keyboard
        .text('🗑 Отменить игру', button(session, 'confirm'))
        .text('✖ Отмена', button(session, 'cancel'));
    } else if (isDeleteVenue) {
      keyboard
        .text('🗑 Удалить площадку', button(session, 'confirm'))
        .text('✖ Отмена', button(session, 'cancel'));
    } else {
      keyboard
        .text('Сохранить', button(session, 'confirm'))
        .text('✖ Отмена', button(session, 'cancel'));
    }

    const suffix = isBroadcast || isCancel || isDeleteVenue ? '' : '\n\nСохранить изменения?';

    await panel(
      ctx,
      `${notice ? `${notice}\n\n` : ''}${form.deliveryReview?.text ?? form.setupReview?.text}${suffix}`,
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

    if (['template', 'announcementTemplate'].includes(form.field)) {
      keyboard.text('↩️ Сбросить по умолчанию', button(session, `resetfield:${form.field}`)).row();
    }

    if (!isQuickSingleField) {
      keyboard.text('← Назад', button(session, 'back'));
    }

    keyboard.text('✖ Отмена', button(session, 'cancel'));

    let promptBody: string;

    if (form.kind === 'broadcast' && form.field === 'body') {
      const destName =
        typeof form.values.destinationName === 'string' && form.values.destinationName
          ? `«${form.values.destinationName}»`
          : 'чат регистрации';

      const count =
        typeof form.values.recipientCount === 'number' ? form.values.recipientCount : undefined;
      const countPart = count !== undefined ? ` (${count} чел.)` : '';

      promptBody = [
        notice,
        '📣 Сообщение в общий чат с упоминанием участников',
        `⚠️ Внимание: сообщение будет опубликовано ПУБЛИЧНО в ${destName} с упоминанием записанных участников${countPart}, а не отправлено в личные сообщения.`,
        'Введите текст сообщения (перед отправкой вы увидите предпросмотр):',
      ]
        .filter(Boolean)
        .join('\n\n');
    } else {
      promptBody = isGroup
        ? `${notice ? `${notice}\n\n` : ''}Ответьте (Reply) на это сообщение, чтобы ввести «${label}».${hint ? `\n\n${hint}` : ''}`
        : `${notice ? `${notice}\n\n` : ''}Введите: ${label}.${hint ? `\n\n${hint}` : ''}`;
    }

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

  const systemDefaults: Partial<Settings> = {
    template: defaultEventTemplate,
    announcementTemplate: defaultAnnouncementTemplate,
    announcementLink: true,
  };

  const shared: Partial<Settings> = {
    ...systemDefaults,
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

    const rawPayment = paymentValue ? String(paymentValue).replace(/\s*\n\s*/g, ' ') : '';

    const formattedPayment = !rawPayment
      ? 'не задан'
      : rawPayment.length > 100
        ? `${rawPayment.slice(0, 99)}…`
        : rawPayment;

    const defaultsSummary = [
      `💰 Стоимость: ${priceValue !== undefined ? `$${priceValue} ${currencyValue}` : 'не задана'}`,
      `💳 Текст оплаты: ${formattedPayment}`,
      `👥 Минимум / Максимум: ${minValue ?? '—'} / ${maxValue ?? '—'}`,
      `📍 Площадка по умолчанию: ${defaultVenue ? defaultVenue.name : 'не выбрана'}`,
      `🕐 Часы по умолчанию: ${startValue && endValue ? formatTimeRange12h(String(startValue), String(endValue)) : 'не заданы'}`,
    ];

    keyboard
      .text('💰 Стоимость', button(session, 'field:price'))
      .text('💳 Оплата', button(session, 'field:payment'))
      .row()
      .text('👥 Минимум', button(session, 'field:min'))
      .text('👥 Максимум', button(session, 'field:max'))
      .row()
      .text('📍 Площадка по умолчанию', button(session, 'defvenuepick'))
      .row()
      .text('🕐 Часы по умолчанию', button(session, 'timepick'))
      .row()
      .text('📝 Шаблоны постов и анонсов', button(session, 'advanced'))
      .row();

    if (isFormDirty(form)) {
      keyboard
        .text('✅ Проверить и сохранить', button(session, 'preview'))
        .row()
        .text('✖ Отменить изменения', button(session, 'cancel'));
    } else {
      keyboard.text('← Назад', button(session, 'cancel'));
    }

    await panel(
      ctx,
      `${notice ? `${notice}\n\n` : ''}⚙️ Параметры клуба\n\n${defaultsSummary.join('\n\n')}`,
      keyboard,
    );

    return;
  }

  const formatScalar = (field: string, raw: unknown): string => {
    if (typeof raw === 'boolean') {
      return raw ? 'вкл' : 'выкл';
    }

    if ((field === 'startTime' || field === 'endTime') && typeof raw === 'string') {
      return formatTime12h(raw);
    }

    if (
      (field === 'date' || field === 'endDate') &&
      typeof raw === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(raw)
    ) {
      return friendlyDate(raw, true, true);
    }

    return String(raw);
  };

  for (const [field, label] of Object.entries(visibleFormLabels(form, multipleDestinations))) {
    const value =
      Object.prototype.hasOwnProperty.call(settingLabels, field) && form.kind !== 'defaults'
        ? settings[field]
        : values[field];

    const inheritedHours = field === 'startTime' || field === 'endTime' ? hours[field] : undefined;

    const inheritedSetting = Object.prototype.hasOwnProperty.call(settingLabels, field)
      ? form.kind === 'defaults'
        ? systemDefaults[field as keyof Settings]
        : shared[field as keyof Settings]
      : undefined;

    const isUnset = value === undefined || value === null;

    const isInheritableField =
      form.kind !== 'venue' &&
      form.kind !== 'admin_add' &&
      form.kind !== 'org_create' &&
      Object.prototype.hasOwnProperty.call(settingLabels, field);

    const displayed =
      isUnset && (inheritedHours !== undefined || inheritedSetting !== undefined)
        ? `${formatScalar(field, inheritedHours ?? inheritedSetting)} (${form.kind === 'defaults' ? 'по умолчанию' : 'наследуется'})`
        : isUnset && field === 'endDate' && typeof values.date === 'string'
          ? `${friendlyDate(values.date, true, true)} (тот же день)`
          : isUnset
            ? isInheritableField
              ? 'не задано'
              : 'не задано'
            : Array.isArray(value)
              ? value.length
                ? value.join(', ')
                : 'не задано'
              : typeof value === 'object'
                ? 'настроено'
                : formatScalar(field, value);

    const compact = displayed.replace(/\s*\n\s*/g, ' ');
    const summary = compact.length > 100 ? `${compact.slice(0, 99)}…` : compact;

    const priceDisplay =
      field === 'price' && (!isUnset || inheritedSetting !== undefined) ? `$${summary}` : summary;

    lines.push(`${label}: ${priceDisplay}`);
    keyboard.text(label, button(session, `field:${field}`)).row();
  }

  if (form.kind === 'defaults' && form.advanced) {
    if (typeof values.template === 'string') {
      keyboard.text('↩️ Сбросить шаблон игры', button(session, 'resetfield:template')).row();
    }

    if (typeof values.announcementTemplate === 'string') {
      keyboard
        .text('↩️ Сбросить текст анонса', button(session, 'resetfield:announcementTemplate'))
        .row();
    }
  }

  const isDefaultsTemplates = form.kind === 'defaults' && Boolean(form.advanced);
  const dirty = isFormDirty(form);

  if (isDefaultsTemplates) {
    if (dirty) {
      keyboard
        .text('✅ Проверить и сохранить', button(session, 'preview'))
        .row()
        .text('← Назад', button(session, 'basic'))
        .text('✖ Отмена', button(session, 'cancel'));
    } else {
      keyboard.text('← Назад', button(session, 'basic'));
    }
  } else {
    keyboard.text('👁 Превью', button(session, 'preview')).row();

    const backAction =
      form.advanced && (form.kind === 'event' || form.kind === 'edit')
        ? 'adv:menu'
        : form.advanced
          ? 'basic'
          : dirty
            ? 'formparent'
            : 'cancel';

    if (dirty || form.advanced) {
      keyboard
        .text('← Назад', button(session, backAction))
        .text('✖ Отмена', button(session, 'cancel'));
    } else {
      keyboard.text('← Назад', button(session, backAction));
    }
  }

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

  await panel(ctx, `${notice ? `${notice}\n\n` : ''}${title}\n\n${lines.join('\n\n')}`, keyboard);
}

export async function replaceForm(
  ctx: BotContext,
  session: AdminSession,
  kind: AdminFormKind,
  values: Record<string, unknown> = {},
  initialField: string | null = null,
  options?: { requireFuture?: boolean },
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
      ...(options?.requireFuture !== undefined ? { requireFuture: options.requireFuture } : {}),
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
  options?: { requireFuture?: boolean },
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

  await replaceForm(ctx, session, kind, values, initialField, options);
}
