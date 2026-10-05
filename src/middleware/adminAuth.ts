import { BotContext } from '../types';
import { logger } from '../utils';
import { organisations } from '../services/organisations';
import { MessageText } from '../const';

export const requireAdmin = async (ctx: BotContext, next: () => Promise<void>) => {
    try {
        const userId = ctx.from?.id;

        if (!userId) {
            logger.warn('Admin check failed: No user ID found');
            await ctx.reply(MessageText.UserNotFound, { message_thread_id: ctx.message?.message_thread_id });
            return;
        }

        const isUserAdmin = ctx.destination ? await organisations.canManage(userId, ctx.destination.organisation_id) : false;

        if (!isUserAdmin) {
            logger.warn(`User ${userId} attempted admin action without sufficient rights`);
            await ctx.reply(MessageText.NoAccess, { message_thread_id: ctx.message?.message_thread_id });
            return;
        }

        logger.debug(`Admin action authorized for user ${userId}`);
        await next();

    } catch (error) {
        logger.error('Error in requireAdmin middleware:', error);

        try {
            await ctx.reply(MessageText.Error, { message_thread_id: ctx.message?.message_thread_id });
        } catch (replyError) {
            logger.error('Failed to send error reply:', replyError);
        }
    }
};
