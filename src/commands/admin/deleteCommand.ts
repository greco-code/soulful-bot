import type { BotContext } from '../../types';
import { logger } from '../../utils/logger';

export async function deleteCommand(
  ctx: BotContext,
  command: 'updateDescription' | 'notifyAll',
): Promise<void> {
  if (ctx.message?.message_id && ctx.chat?.id) {
    await ctx.api.deleteMessage(ctx.chat.id, ctx.message.message_id);
    logger.info(`Deleted ${command} command message from user ${ctx.from?.id}`);
  }
}
