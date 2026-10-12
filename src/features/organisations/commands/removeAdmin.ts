import { organisations } from '../organisations';
import { MessageText } from '../../../const/index';
import { BotContext } from '../../../types/index';

export const removeAdminCommand = async (ctx: BotContext) => {
  if (!ctx.destination || !ctx.from || !ctx.validatedUserId) {
    return;
  }

  const userId = ctx.validatedUserId;

  await organisations.setAdmin(ctx.from.id, ctx.destination.organisation_id, userId, false);
  await ctx.reply(`${MessageText.AdminRemoved}, ID: ${userId}`, {
    message_thread_id: ctx.message?.message_thread_id,
  });

  if (ctx.message?.message_id && ctx.chat) {
    await ctx.api.deleteMessage(ctx.chat.id, ctx.message.message_id);
  }
};
