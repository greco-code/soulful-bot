import { InlineKeyboard } from 'grammy';
import type { BotContext } from '../../../types/index';
import type { AdminSession, AdminForm } from '../../administration/adminSessionService';
import { adminSessions } from '../../administration/adminSessions';
import { DraftInputError } from '../../../utils/input';
import { actor, button, panel, useSession } from '../../administration/menu/context';
import { pinKinds, parsePins } from '../pinService';
import { notificationKinds, notificationPolicy, parseNotifications } from '../notificationSettings';
import type { NotificationKind } from '../notificationSettings';
import { eventDrafts } from '../../events/eventDrafts';
import { broadcasts } from '../broadcasts';
import { publications } from '../publications';
import { publicationReport } from '../publicationValues';
import {
  cancelEventAndNotify,
  requirePrivateAttendance,
} from '../../events/commands/eventDiscovery';
import { pins } from '../pins';
import { notifications } from '../notifications';
import { notificationLabels } from '../notificationSettings';
import { showPins, showNotifications } from '../../administration/menu/screens';

export async function deliveryMenuAction(
  ctx: BotContext,
  session: AdminSession,
  action: string,
  value?: string,
  extra?: string,
): Promise<void> {
  switch (action) {
    case 'pins':
    case 'pin':

    case 'pinreset': {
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
              dirty: true,
            },
          });
          useSession(ctx, session);
        } else {
          await pins.configure(actor(session), id, patch);
        }
      }

      await showPins(ctx, session, id);

      return;
    }

    case 'fnt':
    case 'fnd':

    case 'fnwhere': {
      await changeFormNotification(ctx, session, action, value, extra);

      return;
    }

    case 'notifications': {
      await showNotifications(ctx, session, Number(value) || null);

      return;
    }

    case 'toggle':

    case 'notifydest': {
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

      return;
    }

    case 'inherit': {
      await notifications.configure(
        actor(session),
        Number(value),
        Object.fromEntries(notificationKinds.map((kind) => [kind, {}])),
      );
      await showNotifications(ctx, session, Number(value));

      return;
    }

    default:
      throw new DraftInputError('Некорректное действие.');
  }
}

export async function confirmDeliveryReview(
  ctx: BotContext,
  session: AdminSession,
  review: NonNullable<AdminForm['deliveryReview']>,
): Promise<AdminSession> {
  const user = actor(session);

  if (review.kind === 'broadcast') {
    await requirePrivateAttendance(ctx);
    const state = await broadcasts.send(user, review.id, ctx.api);

    ctx.resultNotice =
      state === 'sent'
        ? '✅ Отправлено'
        : state === 'failed'
          ? '⚠️ Не отправлено. Проверьте права бота и создайте новое превью.'
          : '⚠️ Результат неизвестен. Проверьте чат регистрации; повтор заблокирован.';
  } else if (review.kind === 'notifications') {
    await notifications.configure(user, review.eventId, review.patch, review);
    ctx.resultNotice = '✅ Сохранено';
  } else if (review.kind === 'pins') {
    await pins.configure(user, review.eventId, review.patch, review);
    ctx.resultNotice = '✅ Сохранено';
  } else if (review.kind === 'cancel') {
    ctx.resultNotice = await cancelEventAndNotify(ctx, user, review.eventId);
  } else if (review.kind === 'delete_venue') {
    await eventDrafts.deleteVenue(user, review.venueId);
    ctx.resultNotice = '✅ Площадка удалена';
  } else {
    ctx.resultNotice = publicationReport(
      await publications.publish(user, review.eventId, ctx.api, review),
      false,
      false,
    );
  }

  session = await adminSessions.change(session, { form: null });

  return session;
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
  const orgConfig = await eventDrafts.configuration(actor(session));
  const destinations = orgConfig?.destinations ?? [];
  const overrides = parseNotifications(form.values.notifications ?? {});
  const keyboard = new InlineKeyboard();

  if (kind) {
    const policy = notificationPolicy(config.defaults, overrides, kind);

    const available = destinations.filter(
      (row) =>
        row.purposes.includes(kind === 'announcement' ? 'announcements' : 'notifications') &&
        (kind === 'announcement' || row.is_private),
    );

    for (const row of available) {
      keyboard
        .text(
          `${!policy.destinationIds || policy.destinationIds.includes(row.id) ? '✓ ' : ''}${row.chat_title ? `${row.chat_title} — ` : ''}${row.name}`,
          button(session, `fnd:${kind}:${row.id}`),
        )
        .row();
    }

    keyboard.text('← Назад', button(session, 'field:notifications'));

    await panel(ctx, `📍 Куда отправлять: ${notificationLabels[kind]}`, keyboard);

    return;
  }

  const targetSummary = (targetKind: NotificationKind, ids?: number[]) => {
    const eligible = destinations.filter(
      (row) =>
        row.purposes.includes(targetKind === 'announcement' ? 'announcements' : 'notifications') &&
        (targetKind === 'announcement' || row.is_private),
    );
    const active = ids ? eligible.filter((row) => ids.includes(row.id)) : eligible;

    return active.length
      ? active
          .map((row) => (row.chat_title ? `${row.chat_title} — ${row.name}` : row.name))
          .join(', ')
      : 'не подключены';
  };

  for (const type of notificationKinds) {
    const policy = notificationPolicy(config.defaults, overrides, type);

    const badge =
      type === 'announcement' ? 'Анонс' : type === 'minimum_reached' ? 'Минимум' : '< минимума';

    keyboard
      .text(`${policy.enabled ? '✅' : '🔕'} ${badge}`, button(session, `fnt:${type}`))
      .text('📍 Куда', button(session, `fnwhere:${type}`))
      .row();
  }

  keyboard.text('← Назад', button(session, 'back'));

  const annPolicy = notificationPolicy(config.defaults, overrides, 'announcement');
  const minPolicy = notificationPolicy(config.defaults, overrides, 'minimum_reached');
  const belowPolicy = notificationPolicy(config.defaults, overrides, 'below_minimum');

  await panel(
    ctx,
    [
      '🔔 Анонсы и алерты новой игры',
      `📣 Публичные анонсы:\n• ${notificationLabels.announcement}: ${annPolicy.enabled ? 'вкл' : 'выкл'} → ${targetSummary('announcement', annPolicy.destinationIds)}`,
      `🔔 Приватные алерты админам:\n• ${notificationLabels.minimum_reached}: ${minPolicy.enabled ? 'вкл' : 'выкл'} → ${targetSummary('minimum_reached', minPolicy.destinationIds)}\n• ${notificationLabels.below_minimum}: ${belowPolicy.enabled ? 'вкл' : 'выкл'} → ${targetSummary('below_minimum', belowPolicy.destinationIds)}`,
      'Изменения применятся после подтверждения публикации.',
    ].join('\n\n'),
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
    form: {
      ...form,
      values: { ...form.values, notifications: overrides },
      draftId: undefined,
      dirty: true,
    },
  });
  useSession(ctx, session);
  await formNotifications(ctx, session, action === 'fnd' ? kind : undefined);
}
