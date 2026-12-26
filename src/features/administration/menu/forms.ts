import { object } from '../../../utils/input';
import { randomUUID } from 'node:crypto';
import { InlineKeyboard } from 'grammy';

import type { BotContext } from '../../../types/index';
import { adminSessions } from '../adminSessions';
import type { AdminSession, AdminForm } from '../adminSessionService';

import { eventDrafts } from '../../events/eventDrafts';

import type { Settings } from '../../events/eventDraftValues';
import { defaultEventTemplate, defaultAnnouncementTemplate } from '../../events/eventPresentation';

import {
  formLabels,
  visibleFormLabels,
  settingLabels,
  formHours,
  formFieldHint,
} from '../commands/adminFormValues';

import { actor, button, panel, useSession } from './context';
import { home } from './screens';

export async function showForm(ctx: BotContext, session: AdminSession, notice = ''): Promise<void> {
  const form = session.form;

  if (!form) {
    await home(ctx, session);

    return;
  }

  if (form.deliveryReview || form.setupReview) {
    await panel(
      ctx,
      `${notice ? `${notice}\n\n` : ''}${form.deliveryReview?.text ?? form.setupReview?.text}\n\nСохранить изменения?`,
      new InlineKeyboard()
        .text('Сохранить', button(session, 'confirm'))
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
    `${notice ? `${notice}\n\n` : ''}${form.advanced ? 'Дополнительные настройки' : form.kind === 'edit' ? 'Изменить событие' : form.kind === 'event' ? 'Новое событие' : form.kind === 'venue' ? 'Площадка' : form.kind === 'defaults' ? 'Настройки организации' : 'Администрирование'}\n\n${lines.join('\n\n')}\n\n${form.kind === 'event' || form.kind === 'edit' ? 'Время по Торонто.' : ''}`,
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
