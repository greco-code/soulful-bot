import { BotContext } from '../../../../types/index';
import { eventScope } from '../../../organisations/organisation';
import { EventService } from '../../../events/eventService';
import { attendance } from '../../attendance';
import { attendanceMessage } from '../attendance';
import { MessageText } from '../../../../const/index';
import { updateAttendeeList, logger } from '../../../../utils/index';

export async function changeManualAttendance(
  ctx: BotContext,
  kind: 'manual_add' | 'manual_remove',
): Promise<void> {
  const scope = eventScope(ctx);

  if (!scope || !ctx.from || !ctx.eventMessageId || !ctx.playerName) {
    return;
  }

  const reply = (text: string) =>
    ctx.reply(text, { message_thread_id: ctx.message?.message_thread_id });

  try {
    const event = await EventService.getEventByMessageId(ctx.eventMessageId, scope);

    if (!event) {
      await reply(MessageText.EventNotFound);

      return;
    }

    const result = await attendance.change({
      organisationId: scope.organisationId,
      eventId: event.id,
      actorId: ctx.from.id,
      actorName: `${ctx.from.first_name} ${ctx.from.last_name || ''}`.trim(),
      actorUsername: ctx.from.username,
      requestKey: `telegram:${ctx.me.id}:${ctx.update.update_id}`,
      source: { chatId: scope.chatId, topicId: scope.topicId, messageId: ctx.eventMessageId },
      action: { kind, name: ctx.playerName },
    });

    if (result.status === 'changed') {
      await updateAttendeeList(ctx, event.id, scope.chatId, ctx.eventMessageId);

      if (ctx.message?.message_id) {
        await ctx.api
          .deleteMessage(scope.chatId, ctx.message.message_id)
          .catch((error) =>
            logger.warn('Attendance saved; command message could not be removed', error),
          );
      }
    } else {
      await reply(attendanceMessage(result, kind));
    }
  } catch (error) {
    logger.error('Manual attendance change failed', error);
    await reply(MessageText.Error);
  }
}
