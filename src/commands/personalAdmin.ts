import { Keyboard } from 'grammy';
import type { Bot, Context } from 'grammy';
import type { BotContext } from '../types';
import { adminSessions } from '../services/adminSessions';

import { organisations } from '../services/organisations';
import { eventDrafts } from '../services/eventDrafts';

import { DraftInputError } from '../services/eventDraftValues';

import { notificationKinds, notificationPolicy } from '../services/notificationSettings';
import { eventDiscovery } from '../services/eventDiscovery';

import { logger } from '../utils/logger';
import { MessageText } from '../const';
import { chatTopic } from '../middleware/organisation';
import { applyFormInput, formHours } from './adminFormValues';

import { source, actor, useSession, notifications } from './adminMenu/context';
import { home, showPins, showNotifications } from './adminMenu/screens';
import { showForm, startForm } from './adminMenu/forms';
import { dispatch } from './adminMenu/actions';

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
    await showForm(ctx, ctx.adminSession, error.message);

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

    if (
      ctx.chat?.type === 'private' &&
      ctx.message?.text !== 'Меню' &&
      ((await organisations.list(user.actorId)).length ||
        (await organisations.isAppAdmin(user.actorId)))
    ) {
      await ctx.reply('Меню всегда доступно кнопкой рядом с полем ввода.', {
        reply_markup: new Keyboard().text('Меню').resized().persistent(),
      });
      ctx.freshMenu = true;
    }

    await home(ctx, session);
  } catch (error) {
    await failure(ctx, error);
  }
}

export async function personalCallback(ctx: BotContext): Promise<void> {
  await ctx.answerCallbackQuery().catch((error) =>
    logger.warn('Personal menu acknowledgement failed', {
      error,
      operation: 'personal_acknowledgement',
    }),
  );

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
    await failure(ctx, error, false, claimed);
  }
}

export async function personalEventCallback(ctx: BotContext): Promise<void> {
  await ctx.answerCallbackQuery().catch((error) =>
    logger.warn('Personal menu acknowledgement failed', {
      error,
      operation: 'personal_acknowledgement',
    }),
  );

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

    if (mapping.event_id !== Number(id)) {
      throw new DraftInputError('Событие недоступно.');
    }

    session = await adminSessions.change(session, {
      eventList: mapping.list_position ?? session.event_list ?? null,
    });
    claimed = true;
    useSession(ctx, session);

    if (action === 'pins') {
      await showPins(ctx, session, Number(id));
    } else if (action === 'edit') {
      await startForm(ctx, session, 'edit', await eventDrafts.editable(actor(session), Number(id)));
    } else {
      await showNotifications(ctx, session, Number(id));
    }
  } catch (error) {
    await failure(ctx, error, false, claimed);
  }
}

export async function personalText(ctx: BotContext, next: () => Promise<void>): Promise<void> {
  if (ctx.chat?.type === 'private' && ctx.message?.text === 'Меню') {
    await personalMenu(ctx);

    return;
  }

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
    const config =
      ctx.adminSession.form.kind === 'event' || ctx.adminSession.form.kind === 'edit'
        ? await eventDrafts.configuration(actor(ctx.adminSession))
        : { defaults: {}, venues: [] };

    useSession(ctx, ctx.adminSession);
    const hours = formHours(ctx.adminSession.form, config.defaults, config.venues);

    correction = true;
    const form = applyFormInput(ctx.adminSession.form, ctx.message.text, hours);
    const session = await adminSessions.change(ctx.adminSession, { form });

    useSession(ctx, session);
    await showForm(ctx, session);
  } catch (error) {
    await failure(ctx, error, correction);
  }
}

export function setupPersonalAdministration(bot: Bot<Context>): void {
  bot.command(['start', 'menu'], personalMenu);
  bot.callbackQuery(/^ui:/, personalCallback);
  bot.callbackQuery('profile:menu', personalMenu);
  bot.callbackQuery(/^ev:(edit|notifications|pins):/, personalEventCallback);
  bot.on('message:text', personalText);
}
