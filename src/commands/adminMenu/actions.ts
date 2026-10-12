import { pinKinds, parsePins } from '../../services/pinService';
import { checkTelegramBinding } from '../../services/telegramBinding';

import { InlineKeyboard } from 'grammy';

import type { BotContext } from '../../types';
import { adminSessions } from '../../services/adminSessions';
import type { AdminSession, AdminForm } from '../../services/adminSessionService';
import { organisations } from '../../services/organisations';
import { eventDrafts } from '../../services/eventDrafts';

import { DraftInputError, text } from '../../services/eventDraftValues';

import { notificationKinds, notificationPolicy } from '../../services/notificationSettings';

import { showEvents, showEvent, requirePrivateAttendance } from '../eventDiscovery';
import { broadcasts } from '../../services/broadcasts';
import { publications } from '../../services/publications';
import { publicationReport } from '../../services/publicationValues';

import {
  actor,
  button,
  panel,
  useSession,
  pins,
  notifications,
  notificationLabels,
} from './context';
import { choices, home, showVenues, showAdmins, showNotifications, showPins } from './screens';
import { showForm, startForm, field, changeFormNotification, preview } from './forms';

export async function confirm(ctx: BotContext, session: AdminSession): Promise<void> {
  const form = session.form;

  if (!form) {
    throw new DraftInputError('Нет активной формы.');
  }

  if (form.setupReview) {
    if (!form.reviewed) {
      throw new DraftInputError('Сначала проверьте предпросмотр.');
    }

    const user = actor(session);
    const review = form.setupReview;

    if (review.kind === 'bind') {
      await checkTelegramBinding(ctx.api, user.actorId, ctx.me.id, review.target, review.isPrivate);
    }

    // Removing this actor/source can revoke menu access. Consume the review first.
    session = await adminSessions.change(session, { form: null });
    useSession(ctx, session);

    if (review.kind === 'admin') {
      await organisations.setAdmin(
        user.actorId,
        user.organisationId,
        review.userId,
        review.enabled,
        review.revision,
      );
    } else if (review.kind === 'bind') {
      await organisations.bind(
        user.actorId,
        user.organisationId,
        review.target.chatId,
        review.target.topicId,
        review.name,
        review.purposes,
        review.isPrivate,
        review.revision,
      );
      await organisations.recordChatTitle(
        review.target.chatId,
        review.target.topicId,
        review.target.title,
      );
    } else {
      await organisations.unbind(
        user.actorId,
        user.organisationId,
        review.destinationId,
        review.revision,
      );
    }

    await ctx.reply('Настройка организации сохранена.', {
      message_thread_id: session.topic_id || undefined,
    });

    return;
  }

  if (form.deliveryReview) {
    if (!form.reviewed) {
      throw new DraftInputError('Сначала проверьте предпросмотр.');
    }

    const user = actor(session);
    const review = form.deliveryReview;

    if (review.kind === 'broadcast') {
      await requirePrivateAttendance(ctx);
      const state = await broadcasts.send(user, review.id, ctx.api);

      await ctx.reply(
        state === 'sent'
          ? 'Сообщение участникам отправлено.'
          : state === 'failed'
            ? 'Telegram отклонил отправку. Создайте новый предпросмотр после проверки прав бота.'
            : 'Результат отправки неизвестен. Проверьте чат регистрации; повторная отправка заблокирована.',
        { message_thread_id: session.topic_id || undefined },
      );
    } else if (review.kind === 'notifications') {
      await notifications.configure(user, review.eventId, review.patch, review);
      await ctx.reply('Уведомления сохранены.', {
        message_thread_id: session.topic_id || undefined,
      });
    } else if (review.kind === 'pins') {
      await pins.configure(user, review.eventId, review.patch, review);
      await ctx.reply('Настройки закрепления сохранены.', {
        message_thread_id: session.topic_id || undefined,
      });
    } else {
      await ctx.reply(
        publicationReport(await publications.publish(user, review.eventId, ctx.api, review), true),
        { message_thread_id: session.topic_id || undefined },
      );
    }

    session = await adminSessions.change(session, { form: null });
    useSession(ctx, session);
    ctx.freshMenu = true;
    await formParent(ctx, session, form);

    return;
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
