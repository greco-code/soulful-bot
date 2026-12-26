import { DraftInputError } from '../../../utils/input';
import type { BotContext } from '../../../types/index';
import type { AppConfig } from '../../../config/config';
import { handleProfileAi, resolveProfileReview } from './aiProfile';
import { playerProfiles } from '../playerProfiles';
import { validateNickname } from '../playerProfileService';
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
  try {
    const userId = privateActor(ctx);
    const action = ctx.callbackQuery?.data;

    await ctx.answerCallbackQuery();

    if (action && /^profile:(yes|no):[a-f0-9-]{36}$/.test(action)) {
      const [, choice, id] = action.split(':');

      await resolveProfileReview(ctx, id, ctx.callbackQuery!.message!.message_id, choice === 'yes');
      await profileMenu(ctx);
    } else if (action === 'profile:edit') {
      const messageId = await showPlayerNicknamePrompt(ctx);

      await playerProfiles.prompt(userId, messageId);
    } else {
      if (action === 'profile:clear') {
        await playerProfiles.save(userId, null);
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

    await ctx.answerCallbackQuery({ text: error.message });
  }
}

export async function profileText(
  ctx: BotContext,
  next: () => Promise<void>,
  aiConfig?: AppConfig['ai'],
): Promise<void> {
  if (ctx.chat?.type !== 'private' || !ctx.from || !ctx.message?.text) {
    if (ctx.message?.text && /^\/(profile|nickname)(?:@\w+)?(?:\s|$)/.test(ctx.message.text)) {
      await ctx.reply('Игровой ник настраивается в личном чате с ботом: /profile.', {
        message_thread_id: ctx.message.message_thread_id,
      });

      return;
    }

    await next();

    return;
  }

  try {
    const userId = privateActor(ctx);
    const input = ctx.message.text.trim();
    const command = input.split(/[\s@]/)[0];

    if (command === '/profile' || command === '/nickname') {
      if (command === '/nickname' && /\s/.test(input)) {
        const value = input.replace(/^\/nickname(?:@\w+)?\s+/, '').trim();
        const cleared = value === '-';

        await playerProfiles.save(userId, cleared ? null : value);
        ctx.resultNotice = cleared ? '✅ Ник удалён' : `✅ Ник сохранён: ${value}`;
      } else {
        await playerProfiles.cancel(userId);
      }

      await profileMenu(ctx);

      return;
    }

    const profile = await playerProfiles.get(userId);
    const reply = ctx.message.reply_to_message;

    const matchingReply =
      reply?.from?.id === ctx.me.id && String(reply.message_id) === profile.input_message_id;

    const pending =
      profile.input_message_id &&
      profile.input_expires_at &&
      profile.input_expires_at.getTime() > Date.now();

    if (
      !input.startsWith('/') &&
      pending &&
      (matchingReply || (!reply && !ctx.adminSession?.form))
    ) {
      const promptId = Number(profile.input_message_id);

      try {
        const cleaned = validateNickname(input);

        if (!(await playerProfiles.submit(userId, promptId, cleaned))) {
          throw new DraftInputError('Вопрос устарел. Откройте /profile и попробуйте снова.');
        }

        ctx.resultNotice = `✅ Ник сохранён: ${cleaned}`;
        await profileMenu(ctx, promptId);
      } catch (validationError) {
        if (!(validationError instanceof DraftInputError)) {
          throw validationError;
        }

        await showPlayerNicknamePrompt(ctx, validationError.message, promptId);
      }

      return;
    }

    const administrator = await isBotAdmin(userId);

    if (!administrator) {
      if (command === '/start' || command === '/menu') {
        await playerProfiles.cancel(userId);
        await showPlayerHome(ctx);

        return;
      }

      if (command === '/events') {
        await playerProfiles.cancel(userId);
        await showPlayerUpcoming(ctx, 0);

        return;
      }

      if (command === '/help') {
        await playerProfiles.cancel(userId);
        await showPlayerHelp(ctx);

        return;
      }
    }

    if (aiConfig || profile.ai_review) {
      const handled = await handleProfileAi(ctx, aiConfig, profile, input, !administrator);

      if (handled) {
        if (handled === 'show') {
          await profileMenu(ctx, ctx.message.reply_to_message?.message_id);
        }

        return;
      }
    }

    if (!administrator && !input.startsWith('/')) {
      await playerProfiles.cancel(userId);
      await showPlayerHome(ctx);

      return;
    }

    await next();
  } catch (error) {
    if (!(error instanceof DraftInputError)) {
      throw error;
    }

    await ctx.reply(error.message);
  }
}
