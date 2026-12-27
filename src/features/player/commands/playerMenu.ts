import { GrammyError } from 'grammy';
import type { BotContext } from '../../../types/index';
import { DraftInputError, positiveId } from '../../../utils/input';
import { logger } from '../../../utils/logger';
import { updateAttendeeList } from '../../../utils/updateList';
import { adminSessions } from '../../administration/adminSessions';
import { attendance } from '../../attendance/attendance';
import type { AttendanceAction } from '../../attendance/attendanceService';
import { attendanceMessage } from '../../attendance/commands/attendance';
import { organisations } from '../../organisations/organisations';
import { playerProfiles } from '../../profiles/playerProfiles';
import { playerEvents } from '../playerEvents';
import {
  renderCancelRegistrationConfirm,
  renderMyRegistrations,
  renderNicknameDeleteConfirm,
  renderNicknamePrompt,
  renderNicknameScreen,
  renderPlayerEventCard,
  renderPlayerHelp,
  renderPlayerHome,
  renderUpcomingEvents,
  type PlayerEventBackSource,
  type RenderedPanel,
} from '../playerPresentation';

function requirePrivatePlayer(ctx: BotContext): number {
  if (!ctx.from || ctx.chat?.type !== 'private' || ctx.chat.id !== ctx.from.id) {
    throw new DraftInputError('Этот раздел доступен только в личном чате с ботом.');
  }

  return ctx.from.id;
}

export async function isBotAdmin(userId: number): Promise<boolean> {
  return (await organisations.list(userId)).length > 0 || (await organisations.isAppAdmin(userId));
}

async function renderPlayerPanel(
  ctx: BotContext,
  panel: RenderedPanel,
  editMessageId?: number,
): Promise<number> {
  const userId = requirePrivatePlayer(ctx);
  const targetId = editMessageId ?? ctx.callbackQuery?.message?.message_id;
  let messageId = targetId;

  if (targetId) {
    try {
      await ctx.api.editMessageText(userId, targetId, panel.text, {
        reply_markup: panel.keyboard,
        link_preview_options: { is_disabled: true },
      });
    } catch (error) {
      if (!(error instanceof GrammyError)) {
        throw error;
      }

      const reason = error.description.toLowerCase();

      if (error.error_code === 400 && reason.includes('message is not modified')) {
        // Desired panel is already shown.
      } else if (
        error.error_code === 400 &&
        (reason.includes('message to edit not found') || reason.includes("message can't be edited"))
      ) {
        messageId = undefined;
      } else {
        throw error;
      }
    }
  }

  if (!messageId) {
    const previousId = ctx.adminSession?.panel_message_id;

    const sent = await ctx.reply(panel.text, {
      reply_markup: panel.keyboard,
      link_preview_options: { is_disabled: true },
    });

    messageId = sent.message_id;

    if (previousId && previousId !== messageId) {
      await ctx.api
        .editMessageReplyMarkup(userId, previousId, { reply_markup: { inline_keyboard: [] } })
        .catch((error) =>
          logger.warn('Previous DM panel keyboard could not be cleared', {
            error,
            operation: 'player_panel_retire',
            userId,
          }),
        );
    }
  }

  if (ctx.adminSession && ctx.adminSession.panel_message_id !== messageId) {
    await adminSessions.rememberPanel(ctx.adminSession, messageId);
    ctx.adminSession.panel_message_id = messageId;
  }

  return messageId;
}

export async function showPlayerHome(ctx: BotContext, editMessageId?: number): Promise<void> {
  const userId = requirePrivatePlayer(ctx);

  const [profile, summary, admin] = await Promise.all([
    playerProfiles.get(userId),
    playerEvents.homeSummary(userId),
    isBotAdmin(userId),
  ]);

  const panel = renderPlayerHome(ctx.from!.first_name, profile.nickname, summary, admin);

  await renderPlayerPanel(ctx, panel, editMessageId);
}

export async function showPlayerUpcoming(
  ctx: BotContext,
  page = 0,
  editMessageId?: number,
): Promise<void> {
  const userId = requirePrivatePlayer(ctx);
  const { items, hasNext } = await playerEvents.upcoming(userId, page);

  await renderPlayerPanel(ctx, renderUpcomingEvents(items, page, hasNext), editMessageId);
}

export async function showPlayerMyRegistrations(
  ctx: BotContext,
  page = 0,
  editMessageId?: number,
): Promise<void> {
  const userId = requirePrivatePlayer(ctx);
  const { items, hasNext } = await playerEvents.myRegistrations(userId, page);

  await renderPlayerPanel(ctx, renderMyRegistrations(items, page, hasNext), editMessageId);
}

export async function showPlayerEventCard(
  ctx: BotContext,
  eventId: number,
  from: PlayerEventBackSource,
  page: number,
  notice?: string,
  editMessageId?: number,
): Promise<void> {
  const userId = requirePrivatePlayer(ctx);
  const event = await playerEvents.event(userId, eventId);

  if (!event) {
    throw new DraftInputError('Игра недоступна или уже завершилась.');
  }

  await renderPlayerPanel(ctx, renderPlayerEventCard(event, from, page, notice), editMessageId);
}

export async function showPlayerNickname(
  ctx: BotContext,
  notice?: string,
  editMessageId?: number,
): Promise<void> {
  const userId = requirePrivatePlayer(ctx);

  const [profile, summary] = await Promise.all([
    playerProfiles.get(userId),
    playerEvents.homeSummary(userId).catch(() => null),
  ]);

  await renderPlayerPanel(
    ctx,
    renderNicknameScreen(profile.nickname, notice, summary?.registeredCount),
    editMessageId,
  );
}

export async function showPlayerNicknamePrompt(
  ctx: BotContext,
  errorNotice?: string,
  editMessageId?: number,
): Promise<number> {
  return renderPlayerPanel(ctx, renderNicknamePrompt(errorNotice), editMessageId);
}

export async function showPlayerHelp(ctx: BotContext, editMessageId?: number): Promise<void> {
  requirePrivatePlayer(ctx);
  await renderPlayerPanel(ctx, renderPlayerHelp(), editMessageId);
}

function parseBackSource(value: string | undefined): PlayerEventBackSource {
  if (value === 'ev' || value === 'my' || value === 'h') {
    return value;
  }

  throw new DraftInputError('Некорректная навигация.');
}

function parsePage(value: string | undefined): number {
  if (!value || !/^\d+$/.test(value)) {
    throw new DraftInputError('Некорректная страница.');
  }

  const page = Number(value);

  if (!Number.isSafeInteger(page) || page < 0 || page > 10000) {
    throw new DraftInputError('Некорректная страница.');
  }

  return page;
}

export async function playerCallback(ctx: BotContext): Promise<void> {
  let answered = false;

  const answer = async (text?: string) => {
    if (answered) {
      return;
    }

    answered = true;
    await ctx.answerCallbackQuery({ ...(text ? { text } : {}), cache_time: 0 }).catch((error) =>
      logger.warn('Player menu acknowledgement failed', {
        error,
        operation: 'player_acknowledgement',
      }),
    );
  };

  try {
    const userId = requirePrivatePlayer(ctx);
    const data = ctx.callbackQuery?.data || '';
    const parts = data.split(':');
    const section = parts[1];

    if (section === 'home') {
      await playerProfiles.cancel(userId);
      await answer();
      await showPlayerHome(ctx);

      return;
    }

    if (section === 'help') {
      await playerProfiles.cancel(userId);
      await answer();
      await showPlayerHelp(ctx);

      return;
    }

    if (section === 'ev') {
      const page = parsePage(parts[2]);

      await playerProfiles.cancel(userId);
      await answer();
      await showPlayerUpcoming(ctx, page);

      return;
    }

    if (section === 'my') {
      const page = parsePage(parts[2]);

      await playerProfiles.cancel(userId);
      await answer();
      await showPlayerMyRegistrations(ctx, page);

      return;
    }

    if (section === 'c') {
      const eventId = positiveId(parts[2] || '');
      const from = parseBackSource(parts[3]);
      const page = parsePage(parts[4]);

      await playerProfiles.cancel(userId);
      const event = await playerEvents.event(userId, eventId);

      if (!event) {
        await answer('Игра недоступна или уже завершилась.');

        if (from === 'my') {
          await showPlayerMyRegistrations(ctx, 0);
        } else {
          await showPlayerUpcoming(ctx, 0);
        }

        return;
      }

      await answer();
      await renderPlayerPanel(ctx, renderPlayerEventCard(event, from, page));

      return;
    }

    if (section === 'a') {
      const op = parts[2];
      const eventId = positiveId(parts[3] || '');
      const from = parseBackSource(parts[4]);
      const page = parsePage(parts[5]);

      const event = await playerEvents.event(userId, eventId);

      if (!event) {
        await answer('Игра недоступна или уже завершилась.');

        if (from === 'my') {
          await showPlayerMyRegistrations(ctx, 0);
        } else {
          await showPlayerUpcoming(ctx, 0);
        }

        return;
      }

      if (op === 'f') {
        await answer('Обновлено');
        await renderPlayerPanel(ctx, renderPlayerEventCard(event, from, page));

        return;
      }

      if (op === 'u') {
        if (!event.registered) {
          await answer('Вы ещё не записаны.');
          await renderPlayerPanel(ctx, renderPlayerEventCard(event, from, page));

          return;
        }

        if (event.guestCount > 0) {
          await answer();
          await renderPlayerPanel(ctx, renderCancelRegistrationConfirm(event, from, page));

          return;
        }
      }

      const actorName = `${ctx.from!.first_name} ${ctx.from!.last_name || ''}`.trim();
      let action: AttendanceAction;

      switch (op) {
        case 'r':
          action = { kind: 'register', name: actorName };
          break;
        case 'u':
        case 'uk':
          action = { kind: 'unregister' };
          break;
        case 'g':
          action = { kind: 'add_guest', name: actorName };
          break;
        case 'd':
          action = { kind: 'remove_guest' };
          break;
        default:
          throw new DraftInputError('Некорректное действие.');
      }

      const result = await attendance.change({
        organisationId: event.organisationId,
        eventId: event.id,
        actorId: userId,
        actorName,
        actorUsername: ctx.from!.username,
        requestKey: `telegram:${ctx.me.id}:${ctx.update.update_id}`,
        source: {
          chatId: Number(event.chatId),
          topicId: event.topicId,
          messageId: Number(event.messageId),
        },
        action,
      });

      const toast = attendanceMessage(result, action.kind);
      const refreshed = await playerEvents.event(userId, eventId);

      await Promise.all([
        answer(toast),
        refreshed
          ? renderPlayerPanel(ctx, renderPlayerEventCard(refreshed, from, page))
          : showPlayerUpcoming(ctx, 0),
        result.status === 'changed'
          ? updateAttendeeList(
              ctx,
              event.id,
              Number(event.chatId),
              Number(event.messageId),
              event.organisationId,
            )
          : Promise.resolve(),
      ]);

      return;
    }

    if (section === 'nick') {
      const sub = parts[2];

      if (!sub) {
        await playerProfiles.cancel(userId);
        await answer();
        await showPlayerNickname(ctx);

        return;
      }

      if (sub === 'edit') {
        if (ctx.adminSession?.form?.field) {
          ctx.adminSession = await adminSessions.change(ctx.adminSession, {
            form: { ...ctx.adminSession.form, field: null },
          });
        }

        await answer();
        const messageId = await showPlayerNicknamePrompt(ctx);

        await playerProfiles.prompt(userId, messageId);

        return;
      }

      if (sub === 'cancel') {
        await playerProfiles.cancel(userId);
        await answer('Отменено');
        await showPlayerNickname(ctx);

        return;
      }

      if (sub === 'del') {
        const profile = await playerProfiles.get(userId);

        await answer();

        if (!profile.nickname) {
          await showPlayerNickname(ctx);

          return;
        }

        await renderPlayerPanel(ctx, renderNicknameDeleteConfirm(profile.nickname));

        return;
      }

      if (sub === 'delok') {
        await playerProfiles.save(userId, null);

        if (typeof playerProfiles.affectedUpcomingPosts === 'function') {
          const posts = await playerProfiles.affectedUpcomingPosts(userId);

          for (const post of posts) {
            await updateAttendeeList(
              ctx,
              post.eventId,
              post.chatId,
              post.messageId,
              post.organisationId,
            );
          }
        }

        await answer('Ник удалён');
        await showPlayerNickname(ctx, '✅ Ник удалён');

        return;
      }
    }

    throw new DraftInputError('Некорректное действие.');
  } catch (error) {
    if (error instanceof DraftInputError) {
      await answer(error.message);

      return;
    }

    logger.error('Player DM callback failed', {
      error,
      operation: 'player_callback',
      updateId: ctx.update.update_id,
      userId: ctx.from?.id,
    });
    await answer('Произошла ошибка. Попробуйте снова.');
  }
}
