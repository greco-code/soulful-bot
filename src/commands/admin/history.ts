import type { BotContext } from '../../types';
import { eventScope } from '../../middleware/organisation';
import { eventDiscovery } from '../../services/eventDiscovery';
import { positiveId } from '../../services/organisationService';
import { showEvents, showHistory, discoveryFailure } from '../eventDiscovery';
import { DraftInputError } from '../../services/eventDraftValues';

export async function eventIdCommand(ctx: BotContext): Promise<void> {
  try {
    const scope = ctx.adminActor ?? eventScope(ctx);

    if (!scope || !ctx.from) {
      throw new DraftInputError('Используйте настроенный чат/тему администраторов.');
    }

    const user = { ...scope, actorId: ctx.from.id };
    const messageId = ctx.message?.reply_to_message?.message_id;

    if (!messageId) {
      await showEvents(ctx);

      return;
    }

    const id = await eventDiscovery.lookup(user, messageId);

    await ctx.reply(
      id
        ? `ID события: ${id}`
        : 'Событие не найдено. Ответьте на карточку, подтверждённый preview или пост регистрации.',
      { message_thread_id: scope.topicId || undefined },
    );
  } catch (error) {
    await discoveryFailure(ctx, error);
  }
}

export async function attendanceHistoryCommand(ctx: BotContext): Promise<void> {
  try {
    const [command, id, page] = ctx.message?.text?.trim().split(/\s+/) || [];

    if (!id) {
      await showEvents(ctx);

      return;
    }

    await showHistory(
      ctx,
      positiveId(id),
      command.split('@')[0] === '/cancellations',
      page ? positiveId(page) - 1 : 0,
    );
  } catch (error) {
    await discoveryFailure(ctx, error);
  }
}
