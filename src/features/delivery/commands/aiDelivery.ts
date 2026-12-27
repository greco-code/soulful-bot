import { DraftInputError } from '../../../utils/input';
import { InlineKeyboard } from 'grammy';
import type { BotContext } from '../../../types/index';
import { AiError, type EventIntent } from '../../../ai/eventIntent';
import type { EventDraftService } from '../../events/eventDraftService';

import type { EventCard } from '../../events/eventDiscoveryService';
import type { AdminSession } from '../../administration/adminSessionService';
import type { DeliveryReview } from '../deliveryReview';
import {
  notificationKinds,
  notificationPolicy,
  type NotificationSettings,
} from '../notificationSettings';
import { pinKinds } from '../pinService';
import { adminSessions } from '../../administration/adminSessions';
import { publications } from '../publications';
import { publicationReport } from '../publicationValues';
import { eventLabel } from '../../events/eventDiscoveryValues';
import { menuMessage } from '../../../utils/menuMessage';
import { actor, button, useSession } from '../../administration/menu/context';
import { notifications } from '../notifications';
import { pins } from '../pins';
import { notificationLabels } from '../notificationSettings';
import { showForm } from '../../administration/menu/forms';
import {
  showEvent,
  showEvents,
  requirePrivateAttendance,
} from '../../events/commands/eventDiscovery';
import { broadcasts } from '../broadcasts';
import { eventDiscovery } from '../../events/eventDiscovery';
import { extractBroadcastText, hasClubScopeCue } from '../../events/nlEventParser';

type Configuration = Awaited<ReturnType<EventDraftService['configuration']>>;

const actions = [
  'notify_attendees',
  'list_events',
  'show_event',
  'publication_status',
  'publish_event',
  'show_notifications',
  'set_notifications',
  'show_pins',
  'set_pins',
];

async function question(
  ctx: BotContext,
  session: AdminSession,
  request: string,
  text: string,
  eventId?: number,
): Promise<void> {
  const current = await adminSessions.change(session, {
    newForm: !session.form,
    form: { kind: 'defaults', field: null, values: {}, ai: { request } },
  });

  useSession(ctx, current);

  const ids = await menuMessage(
    ctx,
    `${text}\n\nОтветьте на это сообщение.`,
    new InlineKeyboard().text('Отмена', button(current, 'cancel')),
  );

  await adminSessions.rememberAiMessage(current, ids[ids.length - 1]);

  if (eventId !== undefined) {
    await eventDiscovery.saveCard(actor(current), ids[ids.length - 1], eventId);
  }
}

export function notificationChanges(
  intent: EventIntent,
  config: Configuration,
): NotificationSettings {
  const result: NotificationSettings = {};

  for (const kind of notificationKinds) {
    const patch = intent.notificationPatch?.[kind];

    if (!patch) {
      continue;
    }

    const ids = patch.destinationRefs?.map((ref) => {
      const destination = config.destinations.slice(0, 40)[Number(ref.slice(1)) - 1];

      if (
        !destination ||
        !destination.purposes.includes(
          kind === 'announcement' ? 'announcements' : 'notifications',
        ) ||
        (kind !== 'announcement' && !destination.is_private)
      ) {
        throw new DraftInputError(
          'Чат/тема недоступны для этого уведомления. Для уведомлений об участниках нужен закрытый чат.',
        );
      }

      return destination.id;
    });

    result[kind] = {
      ...(patch.enabled === undefined ? {} : { enabled: patch.enabled }),
      ...(ids === undefined ? {} : { destinationIds: ids }),
    };
  }

  return result;
}

export async function handleAiDelivery(
  ctx: BotContext,
  session: AdminSession,
  intent: EventIntent,
  config: Configuration,
  events: EventCard[],
  request: string,
): Promise<boolean> {
  if (!actions.includes(intent.action)) {
    return false;
  }

  if (
    intent.venueRef ||
    intent.settingsPatch ||
    intent.venuePatch ||
    intent.date ||
    intent.endDate ||
    intent.startTime ||
    intent.endTime ||
    (intent.action !== 'set_notifications' && intent.notificationPatch) ||
    (intent.action !== 'set_pins' && intent.pinPatch) ||
    (intent.action !== 'list_events' && intent.discovery)
  ) {
    throw new AiError('ai_invalid_response');
  }

  const owner = actor(session);
  const selected = intent.eventRef ? events[Number(intent.eventRef.slice(1)) - 1] : undefined;

  if (intent.eventRef && !selected) {
    throw new DraftInputError(
      'Событие не найдено. Укажите дату и площадку или ответьте на карточку события.',
    );
  }

  if (intent.action === 'list_events') {
    if (intent.eventRef || intent.deliveryScope) {
      throw new AiError('ai_invalid_response');
    }

    await showEvents(
      ctx,
      intent.discovery?.past ?? false,
      intent.discovery?.page ?? 0,
      intent.discovery?.search ?? '',
    );

    return true;
  }

  const settingsAction = [
    'show_notifications',
    'set_notifications',
    'show_pins',
    'set_pins',
  ].includes(intent.action);

  const isReadOnlySettings =
    intent.action === 'show_notifications' || intent.action === 'show_pins';

  let resolvedScope = intent.deliveryScope;

  if (settingsAction && !resolvedScope) {
    if (selected) {
      resolvedScope = 'event';
    } else if (isReadOnlySettings || hasClubScopeCue(request)) {
      resolvedScope = 'org';
    }
  }

  if (settingsAction && (!resolvedScope || (resolvedScope === 'event' && !selected))) {
    await question(
      ctx,
      session,
      request,
      !resolvedScope
        ? 'Изменить/показать настройки всей организации или отдельного события? Для события укажите дату и площадку.'
        : 'Какое событие? Укажите дату и площадку или ответьте на его карточку.',
    );

    return true;
  }

  if (!settingsAction && (!selected || intent.deliveryScope)) {
    if (intent.deliveryScope) {
      throw new AiError('ai_invalid_response');
    }

    await question(
      ctx,
      session,
      request,
      'Какое событие? Укажите дату и площадку или ответьте на его карточку.',
    );

    return true;
  }

  if (settingsAction && resolvedScope === 'org' && selected) {
    throw new AiError('ai_invalid_response');
  }

  const eventId = settingsAction && resolvedScope === 'org' ? null : selected!.id;

  if (intent.action === 'show_event') {
    const current = await adminSessions.change(session, {});

    useSession(ctx, current);
    await showEvent(ctx, eventId!);

    return true;
  }

  if (intent.action === 'publication_status') {
    const status = await publications.status(owner, eventId!);
    const current = await adminSessions.change(session, {});

    useSession(ctx, current);
    await menuMessage(
      ctx,
      `${eventLabel(selected!, true)}\n\n${publicationReport(status, true)}`,
      new InlineKeyboard().text('Меню', button(current, 'home')),
    );

    return true;
  }

  const expected = {
    settingsRevision: config.revision,
    eventRevision: eventId === null ? null : selected!.revision,
  };
  const label = eventId === null ? 'Настройки организации' : eventLabel(selected!, true);
  let review: DeliveryReview | undefined;
  let text: string;

  if (intent.action === 'notify_attendees') {
    await requirePrivateAttendance(ctx);

    const requestLower = request.toLocaleLowerCase('ru-RU');
    const modelText = intent.broadcast?.text?.trim();

    const groundedModelText =
      modelText && requestLower.includes(modelText.toLocaleLowerCase('ru-RU')) ? modelText : null;
    const broadcastText = groundedModelText ?? extractBroadcastText(request);

    if (!broadcastText) {
      let recipientCount: number;

      if (selected!.attendance === 0) {
        recipientCount = 0;
      } else if (typeof selected!.registered === 'number') {
        recipientCount = selected!.registered;
      } else {
        const fullEvent =
          typeof eventDiscovery.event === 'function'
            ? await Promise.resolve(eventDiscovery.event(owner, eventId!)).catch(() => undefined)
            : undefined;

        recipientCount =
          typeof fullEvent?.registered === 'number' ? fullEvent.registered : selected!.attendance;
      }

      if (recipientCount === 0) {
        if (session.form) {
          const cleared = await adminSessions.change(session, { form: null });

          useSession(ctx, cleared);
        }

        await ctx.reply(
          `⚠️ ${label}\n\nНет зарегистрированных участников с аккаунтами Telegram — рассылка невозможна.`,
          {
            message_thread_id: ctx.adminActor?.topicId || ctx.destination?.topic_id || undefined,
          },
        );

        return true;
      }

      const current = await adminSessions.change(session, {
        newForm: !session.form,
        form: {
          kind: 'broadcast',
          field: 'body',
          values: {
            eventId: eventId!,
            destinationName: selected?.destination_name ?? '',
            recipientCount,
          },
          returnTo: 'event',
          ai: { request },
        },
      });

      useSession(ctx, current);

      const promptHint =
        ctx.chat?.type === 'private'
          ? 'Пришлите точный текст сообщения участникам.'
          : 'Пришлите точный текст сообщения участникам.\n\nОтветьте на это сообщение.';

      const ids = await menuMessage(
        ctx,
        promptHint,
        new InlineKeyboard().text('Отмена', button(current, 'cancel')),
      );

      const lastId = ids[ids.length - 1];

      await adminSessions.rememberPrompt(current, lastId);
      await adminSessions.rememberAiMessage(current, lastId);
      await eventDiscovery.saveCard(actor(current), lastId, eventId!);

      return true;
    }

    const prepared = await broadcasts.prepare(owner, eventId!, broadcastText);

    text = `${label}\n\n📣 Сообщение участникам\nКуда: ${prepared.destination}\nУпоминаний: ${prepared.count}\n\n────────────\n${broadcastText}\n────────────`;
    review = { kind: 'broadcast', id: prepared.id, eventId: eventId!, ...expected, text };
  } else if (intent.action === 'set_notifications' || intent.action === 'show_notifications') {
    const patch =
      intent.action === 'set_notifications' ? notificationChanges(intent, config) : undefined;

    if (patch && !Object.keys(patch).length) {
      await question(
        ctx,
        session,
        request,
        'Какие уведомления изменить: открытие регистрации, минимум набран или участников меньше минимума? Включить, выключить или выбрать чат/тему?',
      );

      return true;
    }

    const current = await notifications.configure(owner, eventId, undefined, expected);
    const next = { ...(eventId === null ? current.defaults : current.overrides) };

    for (const kind of notificationKinds) {
      if (patch?.[kind]) {
        next[kind] = Object.keys(patch[kind]).length ? { ...next[kind], ...patch[kind] } : {};
      }
    }

    text = `${label}\n\nУведомления:\n\n${notificationKinds
      .map((kind) => {
        const policy = notificationPolicy(eventId === null ? {} : current.defaults, next, kind);

        const destinations = config.destinations.filter(
          (destination) =>
            destination.purposes.includes(
              kind === 'announcement' ? 'announcements' : 'notifications',
            ) &&
            (kind === 'announcement' || destination.is_private) &&
            (!policy.destinationIds || policy.destinationIds.includes(destination.id)),
        );

        return `${policy.enabled ? '✅' : '🔕'} ${notificationLabels[kind]}${patch?.[kind]?.destinationIds ? `\nКуда: ${destinations.map((d) => d.name).join(', ') || 'чат не выбран'}` : ''}`;
      })
      .join('\n\n')}`;

    if (patch) {
      review = { kind: 'notifications', eventId, patch, ...expected, text };
    }
  } else if (intent.action === 'set_pins' || intent.action === 'show_pins') {
    const patch = intent.action === 'set_pins' ? (intent.pinPatch ?? {}) : undefined;

    if (patch && !Object.keys(patch).length) {
      await question(
        ctx,
        session,
        request,
        'Изменить закрепление регистрации или анонсов? Включить, выключить или вернуть настройки организации?',
      );

      return true;
    }

    const current = await pins.configure(owner, eventId, undefined, expected);
    const next = { ...(eventId === null ? current.defaults : current.overrides) };

    for (const kind of pinKinds) {
      if (patch?.[kind] === null) {
        delete next[kind];
      } else if (patch?.[kind] !== undefined) {
        next[kind] = patch[kind];
      }
    }

    const effective = {
      registration: false,
      announcement: false,
      ...(eventId === null ? {} : current.defaults),
      ...next,
    };

    text = `${label}\n\nЗакрепление:\nРегистрация: ${effective.registration ? 'вкл' : 'выкл'}\nАнонсы: ${effective.announcement ? 'вкл' : 'выкл'}\n\nДля новых постов. Старые останутся как есть.`;

    if (patch) {
      review = { kind: 'pins', eventId, patch, ...expected, text };
    }
  } else {
    const status = await publications.status(owner, eventId!);

    text = `${label}\n\nПовторить допустимые публикации и неудачные закрепления?\n\n${publicationReport(status, true)}\n\nОтправленные сообщения не дублируются. Отправки с неизвестным результатом не повторяются; удалённые посты не восстанавливаются. Ограничения Telegram сохраняются.`;
    review = { kind: 'publish', eventId: eventId!, ...expected, text };
  }

  if (review) {
    const current = await adminSessions.change(session, {
      newForm: !session.form,
      form: {
        kind: eventId === null ? 'defaults' : 'edit',
        field: null,
        values: eventId === null ? {} : { eventId },
        reviewed: true,
        deliveryReview: review,
        returnTo: eventId === null ? 'settings' : 'event',
        ai: { request },
      },
    });

    useSession(ctx, current);
    await showForm(ctx, current);
  } else {
    const current = await adminSessions.change(session, {});

    useSession(ctx, current);
    await menuMessage(ctx, text, new InlineKeyboard().text('Меню', button(current, 'home')));
  }

  return true;
}
