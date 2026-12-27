import { DraftInputError, text } from '../../../utils/input';
import { isStaleMenuError, recoverStalePanel } from '../../../utils/menuMessage';
import type { Bot, Context } from 'grammy';
import type { BotContext } from '../../../types/index';
import { adminSessions } from '../adminSessions';

import { organisations } from '../../organisations/organisations';
import { eventDrafts } from '../../events/eventDrafts';
import { resolveEventDate } from '../../events/eventDraftValues';

import { notificationKinds, notificationPolicy } from '../../delivery/notificationSettings';
import { eventDiscovery } from '../../events/eventDiscovery';
import { showEvent, showEvents } from '../../events/commands/eventDiscovery';
import { attendance } from '../../attendance/attendance';
import { broadcasts } from '../../delivery/broadcasts';
import { updateAttendeeList } from '../../../utils/updateList';

import { logger } from '../../../utils/logger';
import { MessageText } from '../../../const/index';
import { chatTopic } from '../../organisations/organisation';
import { applyFormInput, formHours } from './adminFormValues';

import { source, actor, useSession } from '../menu/context';
import { notifications } from '../../delivery/notifications';
import { home, showPins, showNotifications } from '../menu/screens';
import { showForm, startForm } from '../menu/forms';
import { dispatch } from '../menu/actions';
import { previewOrganisationForm } from '../../organisations/commands/organisationMenu';

async function failure(
  ctx: BotContext,
  error: unknown,
  correction = false,
  refresh = false,
): Promise<void> {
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

  if (refresh && (error instanceof DraftInputError || known) && ctx.adminSession) {
    try {
      const user = source(ctx);

      const current = await adminSessions.load(
        user.actorId,
        user.chatId,
        ctx.adminSession.token,
        user.topicId,
      );

      if (
        current.organisation_id !== null &&
        (await organisations.canManage(user.actorId, current.organisation_id))
      ) {
        useSession(ctx, current);

        if (current.form) {
          await showForm(ctx, current, error.message);
        } else {
          await ctx.reply(error.message, { message_thread_id: user.topicId || undefined });
          await home(ctx, current);
        }

        return;
      }
    } catch (refreshError) {
      logger.warn('Menu correction was not rendered; current access or session may have changed', {
        error: refreshError,
        operation: 'menu_correction',
        userId: ctx.from?.id,
      });
    }
  }

  if (correction && error instanceof DraftInputError && ctx.adminSession?.form?.field) {
    if (ctx.chat?.type === 'private' && ctx.adminSession.panel_message_id) {
      ctx.replacedMenuIds = [ctx.adminSession.panel_message_id];
    }

    await showForm(ctx, ctx.adminSession, `⚠️ ${error.message}`);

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
  if (ctx.callbackQuery) {
    await ctx.answerCallbackQuery().catch((error) =>
      logger.warn('Personal menu acknowledgement failed', {
        error,
        operation: 'personal_acknowledgement',
      }),
    );
  }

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

    await home(ctx, session);
  } catch (error) {
    await failure(ctx, error);
  }
}

export async function personalCallback(ctx: BotContext): Promise<void> {
  let answered = false;
  let claimed = false;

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

    await ctx.answerCallbackQuery().catch((error) =>
      logger.warn('Personal menu acknowledgement failed', {
        error,
        operation: 'personal_acknowledgement',
      }),
    );
    answered = true;

    // Claim this panel before any side effect; concurrent or replayed buttons become stale.
    session = await adminSessions.change(session, {});
    claimed = true;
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
    if (!claimed && isStaleMenuError(error)) {
      await recoverStalePanel(ctx, answered);

      return;
    }

    if (!answered) {
      await ctx.answerCallbackQuery().catch((ackError) =>
        logger.warn('Personal menu acknowledgement failed', {
          error: ackError,
          operation: 'personal_acknowledgement',
        }),
      );
    }

    await failure(ctx, error, false, claimed);
  }
}

export async function personalEventCallback(ctx: BotContext): Promise<void> {
  let answered = false;
  let claimed = false;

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

    if (action !== 'search' && mapping.event_id !== Number(id)) {
      throw new DraftInputError('Событие недоступно.');
    }

    if (action === 'bcast' && ctx.chat?.type !== 'private') {
      await ctx
        .answerCallbackQuery({
          text: 'Отправка сообщения участникам доступна только в личном чате с ботом.',
          show_alert: true,
        })
        .catch(() => {});
      answered = true;

      return;
    }

    if (action === 'addp') {
      const event = await eventDiscovery.event(actor(session), Number(id));

      if (event.cancelled || event.registration_deleted || !event.chat_id || !event.message_id) {
        await ctx
          .answerCallbackQuery({
            text: event.cancelled ? 'Игра отменена.' : 'Пост регистрации недоступен или удалён.',
            show_alert: true,
          })
          .catch(() => {});
        answered = true;

        return;
      }

      if (event.attendance >= event.max_attendees) {
        await ctx
          .answerCallbackQuery({
            text: `Места закончились (${event.attendance}/${event.max_attendees}). Увеличьте максимум или удалите участника.`,
            show_alert: true,
          })
          .catch(() => {});
        answered = true;

        return;
      }
    }

    if (action === 'bcast') {
      const event = await eventDiscovery.event(actor(session), Number(id));

      if (event.cancelled || event.registration_deleted || !event.chat_id || !event.message_id) {
        await ctx
          .answerCallbackQuery({
            text: event.cancelled ? 'Игра отменена.' : 'Пост регистрации недоступен или удалён.',
            show_alert: true,
          })
          .catch(() => {});
        answered = true;

        return;
      }

      if ((event.registered ?? 0) === 0) {
        await ctx
          .answerCallbackQuery({
            text: 'В этой игре пока нет записанных игроков Telegram — упоминать некого.',
            show_alert: true,
          })
          .catch(() => {});
        answered = true;

        return;
      }
    }

    await ctx.answerCallbackQuery().catch((error) =>
      logger.warn('Personal menu acknowledgement failed', {
        error,
        operation: 'personal_acknowledgement',
      }),
    );
    answered = true;

    session = await adminSessions.change(session, {
      eventList: mapping.list_position ?? session.event_list ?? null,
    });
    claimed = true;
    useSession(ctx, session);

    if (action === 'search') {
      const past = Boolean(mapping.list_position?.past ?? session.event_list?.past);

      await startForm(ctx, session, 'event_search', { past }, 'query');
    } else if (action === 'addp') {
      await startForm(ctx, session, 'player_add', { eventId: Number(id) }, 'playerName');
    } else if (action === 'bcast') {
      const event = await eventDiscovery.event(actor(session), Number(id));

      await startForm(
        ctx,
        session,
        'broadcast',
        {
          eventId: Number(id),
          destinationName: event.destination_name ?? '',
          recipientCount: event.registered ?? 0,
        },
        'body',
      );
    } else if (action === 'pins') {
      await showPins(ctx, session, Number(id));
    } else if (action === 'edit') {
      const [event, editable] = await Promise.all([
        Promise.resolve(eventDiscovery.event(actor(session), Number(id))).catch(() => null),
        eventDrafts.editable(actor(session), Number(id)),
      ]);
      const requireFuture = event?.starts_at ? event.starts_at.getTime() > Date.now() : true;

      await startForm(ctx, session, 'edit', editable, null, { requireFuture });
    } else {
      await showNotifications(ctx, session, Number(id));
    }
  } catch (error) {
    if (!claimed && isStaleMenuError(error)) {
      await recoverStalePanel(ctx, answered);

      return;
    }

    if (!answered) {
      await ctx.answerCallbackQuery().catch((ackError) =>
        logger.warn('Personal menu acknowledgement failed', {
          error: ackError,
          operation: 'personal_acknowledgement',
        }),
      );
    }

    await failure(ctx, error, false, claimed);
  }
}

export async function personalText(ctx: BotContext, next: () => Promise<void>): Promise<void> {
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
    const activeForm = ctx.adminSession.form;

    useSession(ctx, ctx.adminSession);

    if (activeForm.kind === 'event_search') {
      correction = true;
      const raw = text(ctx.message.text, 'поиск', 100);

      const query = /^(\d{1,2}[./-]\d{1,2}([./-](20\d{2}|2100))?|(20\d{2}|2100)-\d{2}-\d{2})$/.test(
        raw,
      )
        ? resolveEventDate(raw)
        : raw;
      const past = Boolean(activeForm.values.past);
      const cleared = await adminSessions.change(ctx.adminSession, { form: null });

      useSession(ctx, cleared);
      await showEvents(ctx, past, 0, query);

      return;
    }

    if (activeForm.kind === 'player_add') {
      correction = true;
      const eventId = Number(activeForm.values.eventId);
      const name = text(ctx.message.text, 'имя игрока', 100);
      const user = actor(ctx.adminSession);
      const event = await eventDiscovery.event(user, eventId);

      if (event.registration_deleted || !event.chat_id || !event.message_id) {
        throw new DraftInputError('Пост регистрации недоступен или удалён.');
      }

      const actorName = ctx.from
        ? `${ctx.from.first_name} ${ctx.from.last_name || ''}`.trim()
        : undefined;

      const result = await attendance.change({
        organisationId: user.organisationId,
        eventId,
        actorId: user.actorId,
        actorName,
        actorUsername: ctx.from?.username,
        requestKey: `menu-add:${ctx.me.id}:${ctx.update.update_id}`,
        source: {
          chatId: Number(event.chat_id),
          topicId: event.topic_id ?? 0,
          messageId: Number(event.message_id),
        },
        action: { kind: 'manual_add', name },
      });

      if (result.status === 'already_present') {
        throw new DraftInputError(`Игрок «${name}» уже в списке.`);
      }

      if (result.status === 'full') {
        throw new DraftInputError(
          `Места закончились (${result.before}/${result.maxAttendees ?? result.before}).`,
        );
      }

      if (result.status === 'changed') {
        await updateAttendeeList(
          ctx,
          eventId,
          Number(event.chat_id),
          Number(event.message_id),
          user.organisationId,
        );
      }

      const cleared = await adminSessions.change(ctx.adminSession, { form: null });

      useSession(ctx, cleared);
      await showEvent(ctx, eventId, `✅ Игрок «${name}» добавлен`);

      return;
    }

    if (activeForm.kind === 'broadcast') {
      correction = true;
      const trimmedInput = ctx.message.text.trim();

      if (/^(?:отмена|cancel)[.!]?$/i.test(trimmedInput)) {
        const cleared = await adminSessions.change(ctx.adminSession, { form: null });

        useSession(ctx, cleared);
        await ctx.reply('Отправка сообщения отменена.', {
          message_thread_id: ctx.destination?.topic_id || undefined,
        });

        return;
      }

      const eventId = Number(activeForm.values.eventId);
      const body = text(trimmedInput, 'текст сообщения', 1500);
      const user = actor(ctx.adminSession);
      let prepared: { id: string; destination: string; count: number };

      try {
        prepared = await broadcasts.prepare(user, eventId, body);
      } catch (error) {
        if (error instanceof DraftInputError && !error.message.includes('слишком длинное')) {
          const cleared = await adminSessions.change(ctx.adminSession, { form: null });

          useSession(ctx, cleared);
          await ctx.reply(`⚠️ ${error.message}`, {
            message_thread_id: ctx.destination?.topic_id || undefined,
          });

          return;
        }

        throw error;
      }

      const previewText = `📣 Предпросмотр сообщения в общий чат\n\n⚠️ Будет опубликовано ПУБЛИЧНО в чат (не в ЛС) с упоминанием участников.\nКуда: ${prepared.destination}\nУпоминаний: ${prepared.count}\n\n────────────\n${body}\n────────────`;

      const updated = await adminSessions.change(ctx.adminSession, {
        form: {
          ...activeForm,
          field: null,
          values: { ...activeForm.values, body },
          deliveryReview: {
            kind: 'broadcast',
            eventId,
            id: prepared.id,
            text: previewText,
            settingsRevision: 0,
            eventRevision: null,
          },
          reviewed: true,
          dirty: true,
        },
      });

      useSession(ctx, updated);
      await showForm(ctx, updated);

      return;
    }

    const config =
      activeForm.kind === 'event' || activeForm.kind === 'edit' || activeForm.kind === 'defaults'
        ? await eventDrafts.configuration(actor(ctx.adminSession))
        : { defaults: {}, venues: [] };

    const hours = formHours(activeForm, config.defaults, config.venues);

    correction = true;
    const form = applyFormInput(activeForm, ctx.message.text, hours, undefined, config.defaults);
    const session = await adminSessions.change(ctx.adminSession, { form });

    useSession(ctx, session);

    if (form.kind === 'admin_add' && typeof form.values.userId === 'number') {
      await previewOrganisationForm(ctx, session, form);

      return;
    }

    await showForm(ctx, session);
  } catch (error) {
    await failure(ctx, error, correction);
  }
}

export function setupPersonalAdministration(bot: Bot<Context>): void {
  bot.callbackQuery(/^ui:/, personalCallback);
  bot.callbackQuery('profile:menu', personalMenu);
  bot.callbackQuery(
    /^ev:(edit|notifications|pins|addp|bcast|search)(?::|$)/,
    personalEventCallback,
  );
}
