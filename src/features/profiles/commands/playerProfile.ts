import { DraftInputError } from '../../../utils/input';
import { GrammyError, InlineKeyboard } from 'grammy';
import type { BotContext } from '../../../types/index';
import type { AppConfig } from '../../../config/config';
import { handleProfileAi, resolveProfileReview } from './aiProfile';
import { playerProfiles } from '../playerProfiles';
import { organisations } from '../../organisations/organisations';

function privateActor(ctx: BotContext): number {
  if (!ctx.from || ctx.chat?.type !== 'private' || ctx.chat.id !== ctx.from.id) {
    throw new DraftInputError('Изменить игровой ник можно только в личном чате с ботом: /profile.');
  }

  return ctx.from.id;
}

async function isAdmin(userId: number): Promise<boolean> {
  return (await organisations.list(userId)).length > 0 || (await organisations.isAppAdmin(userId));
}

export async function profileMenu(ctx: BotContext): Promise<void> {
  const userId = privateActor(ctx);
  const profile = await playerProfiles.get(userId);
  const keyboard = new InlineKeyboard().text('Изменить ник', 'profile:edit');

  if (profile.nickname) {
    keyboard.row().text('Удалить ник', 'profile:clear');
  }

  if (await isAdmin(userId)) {
    keyboard.row().text('Панель администратора', 'profile:menu');
  }

  const text = `${ctx.resultNotice ? `${ctx.resultNotice}\n\n` : ''}Мой профиль\n\n🎭 Игровой ник: ${profile.nickname ?? 'Не задан'}\n\nДля новых записей во всех клубах. Без ника — имя Telegram.`;

  if (ctx.callbackQuery?.message || (ctx.replaceMenu && ctx.message?.reply_to_message)) {
    try {
      if (ctx.callbackQuery?.message) {
        await ctx.editMessageText(text, { reply_markup: keyboard });
      } else {
        await ctx.api.editMessageText(userId, ctx.message!.reply_to_message!.message_id, text, {
          reply_markup: keyboard,
        });
      }
    } catch (error) {
      if (
        !(error instanceof GrammyError) ||
        !error.description.includes('message is not modified')
      ) {
        throw error;
      }
    }
  } else {
    await ctx.reply(text, { reply_markup: keyboard });
  }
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
      const prompt = await ctx.reply(
        'Какой у вас игровой ник? Пришлите одну строку (до 40 символов).\n\nОтмена: /profile.',
        { reply_markup: { force_reply: true } },
      );

      await playerProfiles.prompt(userId, prompt.message_id);
    } else {
      if (action === 'profile:clear') {
        await playerProfiles.save(userId, null);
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

        await playerProfiles.save(userId, value === '-' ? null : value);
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
      if (!(await playerProfiles.submit(userId, Number(profile.input_message_id), input))) {
        throw new DraftInputError('Вопрос устарел. Откройте /profile и попробуйте снова.');
      }

      await profileMenu(ctx);

      return;
    }

    const administrator = await isAdmin(userId);

    if (aiConfig || profile.ai_review) {
      const handled = await handleProfileAi(ctx, aiConfig, profile, input, !administrator);

      if (handled) {
        if (handled === 'show') {
          await profileMenu(ctx);
        }

        return;
      }
    }

    if (
      !administrator &&
      (!input.startsWith('/') || ['/start', '/menu', '/help'].includes(command))
    ) {
      await playerProfiles.cancel(userId);
      await profileMenu(ctx);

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
