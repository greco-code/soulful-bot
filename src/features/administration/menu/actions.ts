import { InlineKeyboard } from 'grammy';
import type { BotContext } from '../../../types/index';
import type { AdminSession, AdminForm } from '../adminSessionService';
import { adminSessions } from '../adminSessions';
import { DraftInputError } from '../../../utils/input';
import { button, panel, useSession } from './context';
import { choices, home } from './screens';
import { showEvent } from '../../events/commands/eventDiscovery';
import { showForm } from './forms';
import { field, preview } from './formActions';
import { eventMenuAction, confirmEventForm } from '../../events/commands/eventMenu';
import {
  organisationMenuAction,
  confirmOrganisationForm,
  confirmSetupReview,
} from '../../organisations/commands/organisationMenu';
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

  if (form.kind === 'org_create' || form.kind === 'admin_add') {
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
      await home(ctx, session);

      return;
    }

    case 'cancel': {
      session = await adminSessions.change(session, { form: null });
      useSession(ctx, session);
      await formParent(ctx, session, form);

      return;
    }

    case 'formparent': {
      await formParent(ctx, session, form);

      return;
    }

    case 'resume': {
      await showForm(ctx, session);

      return;
    }

    case 'advanced':

    case 'basic': {
      if (!form || !['event', 'edit', 'defaults'].includes(form.kind)) {
        throw new DraftInputError('Форма недоступна.');
      }

      session = await adminSessions.change(session, {
        form: { ...form, field: null, advanced: action === 'advanced' },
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

    case 'confirm': {
      await confirm(ctx, session);

      return;
    }

    case 'events':
    case 'new':
    case 'newvenue':
    case 'venues':
    case 'venueform':
    case 'pinevent':
    case 'defaults':
    case 'venuepick':
    case 'destpick':
      await eventMenuAction(ctx, session, action, value);

      return;
    case 'neworg':
    case 'admins':
    case 'externaladmin':
    case 'askadd':
    case 'askremove':
    case 'remove':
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
