import { BotContext } from '../../../types/index';
import { eventScope } from '../../organisations/organisation';
import { logger } from '../../../utils/index';
import { publications } from '../../delivery/publications';
import { publicationReport } from '../../delivery/publicationValues';
import { MessageText } from '../../../const/index';

export const eventCommand = async (ctx: BotContext) => {
  const scope = eventScope(ctx);

  if (!scope || !ctx.destination?.purposes.includes('registrations')) {
    await ctx.reply(MessageText.NoAccess, { message_thread_id: ctx.message?.message_thread_id });

    return;
  }

  logger.info('Received event creation command');

  const args = ctx.message?.text?.split(' ').slice(1);

  if (!args || args.length === 0) {
    logger.warn('No event information provided');
    await ctx.reply(MessageText.ProvideEventInfo, {
      message_thread_id: ctx.message?.message_thread_id,
    });

    return;
  }

  const capacityText = args[args.length - 1];
  const maxAttendees = Number(capacityText);
  const eventDescription = args.slice(0, -1).join(' ').replace(/"/g, '');

  if (
    !/^\d+$/.test(capacityText) ||
    !Number.isInteger(maxAttendees) ||
    maxAttendees < 1 ||
    maxAttendees > 2147483647
  ) {
    logger.warn('Invalid number of attendees provided');
    await ctx.reply(MessageText.InvalidNumber, {
      message_thread_id: ctx.message?.message_thread_id,
    });

    return;
  }

  let eventId: number | undefined;

  try {
    if (!ctx.from) {
      return;
    }

    const actor = { ...scope, actorId: ctx.from.id };

    eventId = await publications.createLegacy(
      actor,
      eventDescription,
      maxAttendees,
      `telegram:${ctx.me.id}:${ctx.update.update_id}`,
    );
    const result = await publications.publish(actor, eventId, ctx.api);

    await ctx.reply(publicationReport(result), { message_thread_id: scope.topicId || undefined });
  } catch (error) {
    logger.error('Event creation or publication failed; inspect saved status before retrying', {
      error,
      operation: 'legacy_event',
      organisationId: scope.organisationId,
      eventId,
      updateId: ctx.update.update_id,
      retryable: false,
    });
    await ctx.reply(
      eventId
        ? `Событие ${eventId} сохранено. Проверьте /publication_status ${eventId} в чате admin перед повтором.`
        : MessageText.Error,
      { message_thread_id: scope.topicId || undefined },
    );
  }
};
