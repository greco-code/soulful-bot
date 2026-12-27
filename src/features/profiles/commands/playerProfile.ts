import { DraftInputError } from '../../../utils/input';
import type { BotContext } from '../../../types/index';
import type { AppConfig } from '../../../config/config';
import { updateAttendeeList } from '../../../utils/updateList';
import { handleProfileAi, resolveProfileReview } from './aiProfile';
import { playerProfiles } from '../playerProfiles';
import { validateNickname } from '../playerProfileService';

export async function refreshUserUpcomingRosters(ctx: BotContext, userId: number): Promise<void> {
  if (typeof playerProfiles.affectedUpcomingPosts !== 'function') {
    return;
  }

  const posts = await playerProfiles.affectedUpcomingPosts(userId);

  for (const post of posts) {
    await updateAttendeeList(ctx, post.eventId, post.chatId, post.messageId, post.organisationId);
  }
}

import {
  isBotAdmin,
  showPlayerHelp,
  showPlayerHome,
  showPlayerNickname,
  showPlayerNicknamePrompt,
  showPlayerUpcoming,
} from '../../player/commands/playerMenu';

function privateActor(ctx: BotContext): number {
  if (!ctx.from || ctx.chat?.type !== 'private' || ctx.chat.id !== ctx.from.id) {
    throw new DraftInputError('Изменить игровой ник можно только в личном чате с ботом: /profile.');
  }

  return ctx.from.id;
}

export async function profileMenu(ctx: BotContext, editMessageId?: number): Promise<void> {
  privateActor(ctx);
  await showPlayerNickname(ctx, ctx.resultNotice, editMessageId);
}

export async function profileCallback(ctx: BotContext): Promise<void> {
  let answered = false;

  const answer = async (text?: string) => {
    if (answered) {
      return;
    }

    answered = true;
    await ctx.answerCallbackQuery(text ? { text } : undefined).catch(() => {});
  };

  try {
    const userId = privateActor(ctx);
    const action = ctx.callbackQuery?.data;

    if (action && /^profile:(yes|no):[a-f0-9-]{36}$/.test(action)) {
      const [, choice, id] = action.split(':');

      await resolveProfileReview(ctx, id, ctx.callbackQuery!.message!.message_id, choice === 'yes');
      await answer();
      await profileMenu(ctx);
    } else if (action === 'profile:edit') {
      await answer();
      const messageId = await showPlayerNicknamePrompt(ctx);

      await playerProfiles.prompt(userId, messageId);
    } else {
      await answer();

      if (action === 'profile:clear') {
        await playerProfiles.save(userId, null);
        await refreshUserUpcomingRosters(ctx, userId);
        ctx.resultNotice = '✅ Ник удалён';
      } else {
        await playerProfiles.cancel(userId);
      }

      await profileMenu(ctx);
    }
  } catch (error) {
    if (!(error instanceof DraftInputError)) {
      throw error;
    }

    await answer(error.message);
  }
}

export async function profileCommand(ctx: BotContext): Promise<void> {
  if (ctx.chat?.type !== 'private' || !ctx.from) {
    await ctx.reply('Игровой ник настраивается в личном чате с ботом: /profile.', {
      message_thread_id: ctx.message?.message_thread_id,
    });

    return;
  }

  try {
    const userId = privateActor(ctx);

    await playerProfiles.cancel(userId);
    await profileMenu(ctx);
  } catch (error) {
    if (!(error instanceof DraftInputError)) {
      throw error;
    }

    await ctx.reply(error.message);
  }
}

export async function handlePendingProfileInput(ctx: BotContext): Promise<boolean> {
  if (ctx.chat?.type !== 'private' || !ctx.from || !ctx.message?.text) {
    return false;
  }

  const input = ctx.message.text.trim();

  if (!input || input.startsWith('/')) {
    return false;
  }

  try {
    const userId = privateActor(ctx);
    const profile = await playerProfiles.get(userId);
    const reply = ctx.message.reply_to_message;

    const matchingReply =
      reply?.from?.id === ctx.me.id && String(reply.message_id) === profile.input_message_id;

    const pending =
      profile.input_message_id &&
      profile.input_expires_at &&
      profile.input_expires_at.getTime() > Date.now();

    if (!pending || !(matchingReply || (!reply && !ctx.adminSession?.form?.field))) {
      return false;
    }

    const promptId = Number(profile.input_message_id);

    try {
      const cleaned = validateNickname(input);

      if (!(await playerProfiles.submit(userId, promptId, cleaned))) {
        throw new DraftInputError('Вопрос устарел. Откройте /profile и попробуйте снова.');
      }

      await refreshUserUpcomingRosters(ctx, userId);
      ctx.resultNotice = `✅ Ник сохранён: ${cleaned}`;
      await profileMenu(ctx, promptId);
    } catch (validationError) {
      if (!(validationError instanceof DraftInputError)) {
        throw validationError;
      }

      await showPlayerNicknamePrompt(ctx, validationError.message, promptId);
    }

    return true;
  } catch (error) {
    if (!(error instanceof DraftInputError)) {
      throw error;
    }

    await ctx.reply(error.message);

    return true;
  }
}

export async function handleProfileAiStage(
  ctx: BotContext,
  aiConfig: AppConfig['ai'],
  mode: 'review' | 'intent',
): Promise<boolean> {
  if (ctx.chat?.type !== 'private' || !ctx.from || !ctx.message?.text) {
    return false;
  }

  const input = ctx.message.text.trim();

  if (!input || input.startsWith('/')) {
    return false;
  }

  if (mode === 'intent' && !aiConfig) {
    return false;
  }

  try {
    const userId = privateActor(ctx);
    const profile = await playerProfiles.get(userId);

    if (mode === 'review' && !profile.ai_review) {
      return false;
    }

    const administrator = await isBotAdmin(userId);

    const handled = await handleProfileAi(ctx, aiConfig, profile, input, !administrator, mode);

    if (!handled) {
      return false;
    }

    if (handled === 'show') {
      await profileMenu(ctx, ctx.message.reply_to_message?.message_id);
    }

    return true;
  } catch (error) {
    if (!(error instanceof DraftInputError)) {
      throw error;
    }

    await ctx.reply(error.message);

    return true;
  }
}

export async function profileText(
  ctx: BotContext,
  next: () => Promise<void>,
  aiConfig?: AppConfig['ai'],
): Promise<void> {
  if (ctx.chat?.type !== 'private' || !ctx.from || !ctx.message?.text) {
    if (ctx.message?.text && /^\/profile(?:@\w+)?(?:\s|$)/.test(ctx.message.text)) {
      await ctx.reply('Игровой ник настраивается в личном чате с ботом: /profile.', {
        message_thread_id: ctx.message.message_thread_id,
      });

      return;
    }

    await next();

    return;
  }

  const input = ctx.message.text.trim();
  const command = input.split(/[\s@]/)[0];

  if (command === '/profile') {
    await profileCommand(ctx);

    return;
  }

  if (await handlePendingProfileInput(ctx)) {
    return;
  }

  const administrator = await isBotAdmin(ctx.from.id);

  if (!administrator) {
    if (command === '/start' || command === '/menu') {
      await playerProfiles.cancel(ctx.from.id);
      await showPlayerHome(ctx);

      return;
    }

    if (command === '/events') {
      await playerProfiles.cancel(ctx.from.id);
      await showPlayerUpcoming(ctx, 0);

      return;
    }

    if (command === '/help') {
      await playerProfiles.cancel(ctx.from.id);
      await showPlayerHelp(ctx);

      return;
    }
  }

  if (await handleProfileAiStage(ctx, aiConfig, 'review')) {
    return;
  }

  if (await handleProfileAiStage(ctx, aiConfig, 'intent')) {
    return;
  }

  if (!administrator && !input.startsWith('/')) {
    await playerProfiles.cancel(ctx.from.id);
    await showPlayerHome(ctx);

    return;
  }

  await next();
}
