import { InlineKeyboard } from 'grammy';
import type { BotContext } from '../../../types/index';
import type { AdminSession, AdminForm } from '../adminSessionService';
import { adminSessions } from '../adminSessions';
import { DraftInputError } from '../../../utils/input';
import { button, panel, useSession } from './context';
import { choices, home } from './screens';
import { showEvent, showEvents } from '../../events/commands/eventDiscovery';
import { replaceForm, showForm, showTimePicker } from './forms';
import { field, preview } from './formActions';
import { eventDrafts } from '../../events/eventDrafts';
import { applyQuickDate, applyQuickTime, formHours } from '../commands/adminFormValues';
import { QUICK_TIME_PRESETS, isFormDirty } from '../commands/quickSchedule';
import { object } from '../../../utils/input';
import { actor } from './context';
import type { AdvancedGroup } from '../adminSessionService';
import { eventMenuAction, confirmEventForm } from '../../events/commands/eventMenu';
import { formatTime12h, formatTimeRange12h } from '../../events/eventPresentation';
import {
  organisationMenuAction,
  confirmOrganisationForm,
  confirmSetupReview,
} from '../../organisations/commands/organisationMenu';
import { confirmBindWizard } from '../../organisations/commands/bindWizard';
import { deliveryMenuAction, confirmDeliveryReview } from '../../delivery/commands/deliveryMenu';

export async function confirm(ctx: BotContext, session: AdminSession): Promise<void> {
  const form = session.form;

  if (!form) {
    throw new DraftInputError('Нет активной формы.');
  }

  ctx.replaceMenu = true;
  ctx.replacedMenuIds = form.messageIds;

  if (form.setupReview || form.deliveryReview) {
    if (!form.reviewed) {
      throw new DraftInputError('Сначала проверьте предпросмотр.');
    }

    if (form.setupReview) {
      await confirmSetupReview(ctx, session, form.setupReview);

      return;
    }

    if (form.deliveryReview) {
      session = await confirmDeliveryReview(ctx, session, form.deliveryReview);
      useSession(ctx, session);
      ctx.freshMenu = true;
      await formParent(ctx, session, form);

      return;
    }
  }

  if (form.kind === 'bind_wizard') {
    session = await confirmBindWizard(ctx, session, form);
  } else if (form.kind === 'org_create' || form.kind === 'admin_add') {
    if (!form.reviewed) {
      throw new DraftInputError('Сначала проверьте изменения.');
    }

    session = await confirmOrganisationForm(session, form);
  } else {
    const next = await confirmEventForm(ctx, session, form);

    if (!next) {
      return;
    }

    session = next;
  }

  ctx.resultNotice ??= '✅ Сохранено';
  useSession(ctx, session);
  ctx.freshMenu = true;
  await formParent(ctx, session, form);
}

export async function formParent(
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
  } else if (parent === 'events') {
    const position = ctx.eventList ?? session.event_list ?? { past: false, page: 0, search: '' };

    await showEvents(ctx, position.past, position.page, position.search);
  } else if (parent === 'orgs') {
    await choices(ctx, session);
  } else {
    await dispatch(ctx, session, parent === 'event' ? 'home' : parent);
  }
}

export async function dispatch(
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

  switch (action) {
    case 'home': {
      if (form && !isFormDirty(form)) {
        session = await adminSessions.change(session, { form: null });
        useSession(ctx, session);
      }

      await home(ctx, session);

      return;
    }

    case 'cancel': {
      session = await adminSessions.change(session, { form: null });
      useSession(ctx, session);
      await formParent(ctx, session, form);

      return;
    }

    case 'savedraft': {
      if (!form) {
        await home(ctx, session);

        return;
      }

      session = await adminSessions.change(session, {
        form: { ...form, field: null, draftId: undefined, reviewed: false, dirty: true },
      });
      useSession(ctx, session);
      ctx.resultNotice =
        '💾 Черновик сохранён. Вернитесь к нему в любое время через «📝 Продолжить черновик».';
      await home(ctx, session);

      return;
    }

    case 'resetfield': {
      if (
        !form ||
        !value ||
        !['template', 'announcementTemplate', 'announcementLink'].includes(value)
      ) {
        throw new DraftInputError('Сброс недоступен для этого поля.');
      }

      const values = { ...form.values };

      if (form.kind === 'defaults') {
        values[value] = null;
      } else {
        const holder = form.kind === 'venue' ? 'defaults' : 'settings';
        const nextHolder = { ...object(values[holder] ?? {}) };

        delete nextHolder[value];
        values[holder] = nextHolder;
      }

      session = await adminSessions.change(session, {
        form: { ...form, field: null, values, draftId: undefined, reviewed: false, dirty: true },
      });
      useSession(ctx, session);
      await showForm(ctx, session, '↩️ Значение сброшено по умолчанию');

      return;
    }

    case 'formparent': {
      if (form && !isFormDirty(form)) {
        session = await adminSessions.change(session, { form: null });
        useSession(ctx, session);
      }

      await formParent(ctx, session, form);

      return;
    }

    case 'resume': {
      await showForm(ctx, session);

      return;
    }

    case 'swkeep': {
      if (!form) {
        await home(ctx, session);

        return;
      }

      const { pendingSwitch: _ignored, ...rest } = form;

      session = await adminSessions.change(session, { form: rest });
      useSession(ctx, session);
      await showForm(ctx, session);

      return;
    }

    case 'swnew': {
      const pending = form?.pendingSwitch;

      if (!pending) {
        await home(ctx, session);

        return;
      }

      const initialField =
        pending.kind === 'event_search'
          ? 'query'
          : pending.kind === 'player_add'
            ? 'playerName'
            : pending.kind === 'broadcast'
              ? 'body'
              : null;

      await replaceForm(ctx, session, pending.kind, pending.values, initialField);

      return;
    }

    case 'swback': {
      if (form?.pendingSwitch) {
        const { pendingSwitch: _ignored, ...rest } = form;

        session = await adminSessions.change(session, { form: rest });
        useSession(ctx, session);
      }

      await home(ctx, session);

      return;
    }

    case 'dp': {
      if (!form || !['event', 'edit'].includes(form.kind) || !value) {
        throw new DraftInputError('Форма недоступна.');
      }

      const config = await eventDrafts.configuration(actor(session));
      const hours = formHours(form, config.defaults, config.venues);
      const updated = applyQuickDate(form, value, hours);

      const updatedSettings =
        typeof updated.values.settings === 'object' && updated.values.settings !== null
          ? (updated.values.settings as Record<string, unknown>)
          : {};

      const adjustedNotice =
        typeof updatedSettings.startTime === 'string' &&
        typeof updatedSettings.endTime === 'string' &&
        hours.startTime &&
        updatedSettings.startTime !== hours.startTime
          ? `🕐 Время сдвинуто на ${formatTimeRange12h(updatedSettings.startTime, updatedSettings.endTime)}, так как ${formatTime12h(hours.startTime)} сегодня уже прошло.`
          : '';

      session = await adminSessions.change(session, { form: updated });
      useSession(ctx, session);
      await showForm(ctx, session, adjustedNotice);

      return;
    }

    case 'timepick':

    case 'timemanual': {
      if (!form || !['event', 'edit', 'venue', 'defaults'].includes(form.kind)) {
        throw new DraftInputError('Форма недоступна.');
      }

      await showTimePicker(ctx, session, action === 'timemanual');

      return;
    }

    case 'tp': {
      if (!form || !['event', 'edit', 'venue', 'defaults'].includes(form.kind)) {
        throw new DraftInputError('Форма недоступна.');
      }

      const preset = QUICK_TIME_PRESETS.find((item) => item.id === value);

      if (!preset) {
        throw new DraftInputError('Некорректный интервал времени.');
      }

      const updated = applyQuickTime(form, preset.startTime, preset.endTime);

      session = await adminSessions.change(session, { form: updated });
      useSession(ctx, session);
      await showForm(ctx, session);

      return;
    }

    case 'adv': {
      if (!form || !['event', 'edit'].includes(form.kind)) {
        throw new DraftInputError('Форма недоступна.');
      }

      const group = (
        ['menu', 'pricing', 'limits', 'delivery'].includes(value || '') ? value : 'menu'
      ) as AdvancedGroup;

      session = await adminSessions.change(session, {
        form: { ...form, field: null, advanced: true, advancedGroup: group },
      });
      useSession(ctx, session);
      await showForm(ctx, session);

      return;
    }

    case 'advanced':

    case 'basic': {
      if (!form || !['event', 'edit', 'defaults'].includes(form.kind)) {
        throw new DraftInputError('Форма недоступна.');
      }

      session = await adminSessions.change(session, {
        form: {
          ...form,
          field: null,
          advanced: action === 'advanced',
          advancedGroup:
            action === 'advanced' && (form.kind === 'event' || form.kind === 'edit')
              ? 'menu'
              : undefined,
        },
      });
      useSession(ctx, session);
      await showForm(ctx, session);

      return;
    }

    case 'orgs': {
      await choices(ctx, session);

      return;
    }

    case 'select': {
      session = await adminSessions.change(session, { organisationId: Number(value), form: null });
      useSession(ctx, session);
      await home(ctx, session);

      return;
    }

    case 'settings': {
      if (form && !isFormDirty(form)) {
        session = await adminSessions.change(session, { form: null });
        useSession(ctx, session);
      }

      await panel(
        ctx,
        '⚙️ Настройки клуба:',
        new InlineKeyboard()
          .text('⚙️ Параметры клуба', button(session, 'defaults'))
          .row()
          .text('💬 Чаты и темы', button(session, 'chats'))
          .row()
          .text('🔔 Анонсы и алерты', button(session, 'notifications:0'))
          .row()
          .text('📌 Закрепления', button(session, 'pins:0'))
          .row()
          .text('👮 Администраторы', button(session, 'admins'))
          .row()
          .text('← Назад', button(session, 'home')),
      );

      return;
    }

    case 'field': {
      await field(ctx, session, value || '');

      return;
    }

    case 'back': {
      if (form?.deliveryReview || form?.setupReview) {
        await showForm(ctx, session);
      } else if (!form) {
        await home(ctx, session);
      } else {
        session = await adminSessions.change(session, {
          form: { ...form, field: null, draftId: undefined, reviewed: false },
        });
        useSession(ctx, session);
        await showForm(ctx, session);
      }

      return;
    }

    case 'preview': {
      await preview(ctx, session);

      return;
    }

    case 'publishnow': {
      if (!form || !['event', 'edit'].includes(form.kind)) {
        throw new DraftInputError('Форма события недоступна.');
      }

      const kind = form.kind === 'edit' ? 'edit' : 'event';
      const prepared = await eventDrafts.prepare(actor(session), kind, form.values);

      session = await adminSessions.change(session, {
        form: { ...form, field: null, draftId: prepared.id },
      });
      useSession(ctx, session);

      await confirm(ctx, session);

      return;
    }

    case 'confirm': {
      await confirm(ctx, session);

      return;
    }

    case 'events':
    case 'new':
    case 'newvenue':
    case 'venues':
    case 'venueview':
    case 'venuedef':
    case 'venuedel':
    case 'venuedelok':
    case 'venueform':
    case 'defvenuepick':
    case 'defvenueset':
    case 'pinevent':
    case 'defaults':
    case 'venuepick':
    case 'destpick':
      await eventMenuAction(ctx, session, action, value);

      return;
    case 'neworg':
    case 'admins':
    case 'admadd':
    case 'admrem':
    case 'externaladmin':
    case 'askadd':
    case 'askremove':
    case 'remove':
    case 'chats':
    case 'chatview':
    case 'chatdel':
    case 'chatdelok':
    case 'bt':
    case 'connect':
      await organisationMenuAction(ctx, session, action, value);

      return;
    case 'pins':
    case 'pin':
    case 'pinreset':
    case 'fnt':
    case 'fnd':
    case 'fnwhere':
    case 'notifications':
    case 'toggle':
    case 'notifydest':
    case 'inherit':
      await deliveryMenuAction(ctx, session, action, value, extra);

      return;
    default:
      throw new DraftInputError('Некорректное действие.');
  }
}
