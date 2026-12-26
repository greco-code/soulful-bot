import { positiveId, DraftInputError, object, integer } from '../../../utils/input';
import type { DraftActor } from '../../../types/scope';
import { isStaleMenuError, menuMessage, recoverStalePanel } from '../../../utils/menuMessage';
import { splitTelegramText } from '../../../utils/splitTelegramText';
import { eventDiscovery } from '../eventDiscovery';
import { publications } from '../../delivery/publications';
import { publicationReport } from '../../delivery/publicationValues';

import { InlineKeyboard } from 'grammy';
import type { Bot, Context } from 'grammy';
import type { BotContext } from '../../../types/index';
import { eventScope, chatTopic } from '../../organisations/organisation';
import { eventDrafts } from '../eventDrafts';

import { logger } from '../../../utils/logger';

export const draftCommands = [
  'event_defaults',
  'venue_save',
  'event_preview',
  'event_edit',
  'event_settings',
  'publish_event',
  'publication_status',
];

export const draftHelp =
  'В личном чате: /menu — кнопки и формы. В назначении admin или выбранной организации: /event_edit JSON — изменения с проверкой (eventId и нужные поля); /event_settings — настройки и площадки; /event_defaults JSON — настройки; /venue_save JSON — площадка; /event_preview JSON — событие. Изменения сохраняются только кнопкой подтверждения. /pins org или ID — закрепление; /notifications org или ID — настройки уведомлений; /publication_status ID — статус; /publish_event ID — повторить только неотправленное.';

function actor(ctx: BotContext): DraftActor {
  if (ctx.adminActor) {
    return ctx.adminActor;
  }

  const scope = eventScope(ctx);

  if (!scope || !ctx.from || !ctx.destination?.purposes.includes('admin')) {
    throw new DraftInputError('Используйте настроенный чат/тему admin.');
  }

  return { ...scope, actorId: ctx.from.id };
}

async function reply(
  ctx: BotContext,
  value: string,
  options: {
    draftId?: string;
    publish?: boolean;
    eventId?: number;
    eventPreview?: boolean;
    confirmed?: boolean;
  } = {},
): Promise<void> {
  const { draftId, publish, eventId, eventPreview } = options;
  const topic = chatTopic(ctx) || undefined;

  if (ctx.adminSession) {
    const keyboard = new InlineKeyboard();

    if (draftId) {
      keyboard
        .text(
          publish
            ? 'Опубликовать'
            : eventPreview
              ? 'Подтвердить изменения'
              : 'Проверено — сохранить',
          `draft:${draftId}`,
        )
        .row();
    } else if (eventId) {
      keyboard
        .text('Публикации', `ev:status:${eventId}`)
        .text('Событие', `ev:card:${eventId}`)
        .row();
    }

    if (eventId) {
      keyboard
        .text('← Назад', `ev:card:${eventId}`)
        .text('🏠 Меню', `ui:${ctx.adminSession.token}:home`);
    } else {
      keyboard.text('🏠 Меню', `ui:${ctx.adminSession.token}:home`);
    }

    const ids = await menuMessage(ctx, value, keyboard);

    for (const id of ids) {
      await eventDiscovery.saveCard(
        actor(ctx),
        id,
        eventId ?? null,
        draftId ?? null,
        ctx.adminSession.event_list?.search ?? '',
        ctx.adminSession.event_list ?? null,
      );
    }

    return;
  }

  if (ctx.callbackQuery && (options.confirmed || eventId)) {
    const keyboard = eventId
      ? new InlineKeyboard()
          .text('Публикации', `ev:status:${eventId}`)
          .text('Событие', `ev:card:${eventId}`)
      : undefined;
    const ids = await menuMessage(ctx, value, keyboard);

    for (const id of ids) {
      await eventDiscovery.saveCard(actor(ctx), id, eventId ?? null);
    }

    return;
  }

  const chunks = splitTelegramText(value);

  for (let i = 0; i < chunks.length; i++) {
    const sent = await ctx.reply(chunks[i], {
      message_thread_id: topic,
      reply_markup:
        draftId && i === chunks.length - 1
          ? new InlineKeyboard().text(
              publish
                ? 'Опубликовать'
                : eventPreview
                  ? 'Подтвердить изменения'
                  : 'Проверено — сохранить',
              `draft:${draftId}`,
            )
          : eventId && i === chunks.length - 1
            ? new InlineKeyboard()
                .text('Публикации', `ev:status:${eventId}`)
                .text('Событие', `ev:card:${eventId}`)
            : undefined,
    });

    if (draftId && (publish || eventPreview)) {
      await eventDiscovery.saveCard(actor(ctx), sent.message_id, null, draftId);
    } else if (eventId) {
      await eventDiscovery.saveCard(actor(ctx), sent.message_id, eventId);
    }
  }
}

function failure(error: unknown): string {
  if (error instanceof DraftInputError) {
    logger.warn('Draft request rejected', { error, operation: 'draft_request' });

    return error.message;
  }

  logger.error('Draft operation failed', error); // Do not log user/payment payloads or database error details.

  return 'Не удалось сохранить изменения. Попробуйте снова.';
}

export async function draftCommand(ctx: BotContext): Promise<void> {
  try {
    const user = actor(ctx);
    const command = ctx.message?.text?.split(/[\s@]/)[0];

    if (command === '/event_settings') {
      await reply(ctx, await eventDrafts.settings(user));

      return;
    }

    if (command === '/publish_event' || command === '/publication_status') {
      const idText = ctx.message?.text?.trim().split(/\s+/)[1] || '';

      if (!/^\d+$/.test(idText) || !Number.isSafeInteger(Number(idText)) || Number(idText) < 1) {
        throw new DraftInputError('Укажите ID события.');
      }

      const eventId = positiveId(idText);

      if (command === '/publish_event') {
        await publishEvent(ctx, user, eventId);
      } else {
        await reply(ctx, publicationReport(await publications.status(user, eventId)), { eventId });
      }

      return;
    }

    const raw = ctx.message?.text?.replace(/^\S+\s*/, '') || '';
    let input: unknown;

    try {
      input = JSON.parse(raw);
    } catch {
      throw new DraftInputError(
        'Нужен JSON после команды. Например: /event_preview {"venue":"Имя площадки","date":"2026-12-20"}.',
      );
    }

    const kind =
      command === '/event_defaults'
        ? 'defaults'
        : command === '/venue_save'
          ? 'venue'
          : command === '/event_edit'
            ? 'edit'
            : 'event';

    if (kind === 'edit') {
      const data = object(input);
      const current = await eventDrafts.editable(user, integer(data.eventId, 'eventId'));

      input = { ...data, revision: current.revision };
    }

    const preview = await eventDrafts.prepare(user, kind, input);

    await reply(ctx, preview.text, {
      draftId: preview.id,
      publish: kind === 'event',
      eventPreview: kind === 'event' || kind === 'edit',
    });
  } catch (error) {
    await ctx.reply(failure(error), {
      message_thread_id: ctx.adminActor?.topicId || ctx.destination?.topic_id || undefined,
    });
  }
}

async function publishEvent(ctx: BotContext, user: DraftActor, eventId: number): Promise<void> {
  try {
    await reply(ctx, publicationReport(await publications.publish(user, eventId, ctx.api)), {
      eventId,
    });
  } catch (error) {
    if (error instanceof DraftInputError) {
      await reply(ctx, error.message);

      return;
    }

    logger.error('Publication result unavailable; inspect saved status before retrying', {
      error,
      eventId,
      operation: 'publication',
      retryable: false,
    });
    await reply(
      ctx,
      `Результат публикации события ${eventId} не подтверждён. Проверьте /publication_status ${eventId} перед повтором.`,
    );
  }
}

export async function draftCallback(ctx: BotContext): Promise<void> {
  let answered = false;

  try {
    if (
      ctx.adminSession?.panel_message_id &&
      ctx.callbackQuery?.message?.message_id !== ctx.adminSession.panel_message_id
    ) {
      throw new DraftInputError('Меню устарело. Откройте /menu.');
    }

    await ctx.answerCallbackQuery().catch((error) =>
      logger.warn('Draft callback acknowledgement failed', {
        error,
        operation: 'draft_acknowledgement',
      }),
    );
    answered = true;

    const result = await eventDrafts.confirm(actor(ctx), ctx.callbackQuery?.data?.slice(6) || '');

    if (result.eventId === null) {
      await reply(ctx, 'Настройки сохранены.', { confirmed: true });
    } else if (result.edited) {
      await reply(ctx, 'Изменения сохранены. Обновление регистрации поставлено в очередь.', {
        eventId: result.eventId,
      });
    } else {
      await publishEvent(ctx, actor(ctx), result.eventId);
    }
  } catch (error) {
    if (!answered && isStaleMenuError(error)) {
      await recoverStalePanel(ctx);

      return;
    }

    if (!answered) {
      await ctx.answerCallbackQuery().catch((ackError) =>
        logger.warn('Draft callback acknowledgement failed', {
          error: ackError,
          operation: 'draft_acknowledgement',
        }),
      );
    }

    await ctx.reply(failure(error), {
      message_thread_id: ctx.adminActor?.topicId || ctx.destination?.topic_id || undefined,
    });
  }
}

export function setupDraftCommands(bot: Bot<Context>): void {
  for (const command of draftCommands) {
    bot.command(command, draftCommand);
  }

  bot.callbackQuery(/^draft:/, draftCallback);
}
