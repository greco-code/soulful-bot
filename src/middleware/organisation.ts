import { adminSessions } from '../services/adminSessions';
import type { BotContext } from '../types';
import { organisations } from '../services/organisations';
import type { EventScope } from '../services/organisationService';
import { mentionsBot } from '../utils/botMention';

export function chatTopic(ctx: BotContext): number {
  const message = ctx.message || ctx.callbackQuery?.message;

  // Reply chains in ordinary supergroups are not configurable forum topics.
  return message && 'is_topic_message' in message && message.is_topic_message
    ? message.message_thread_id || 0
    : 0;
}

export function eventScope(ctx: BotContext): EventScope | null {
  if (!ctx.destination || !ctx.chat) {
    return null;
  }

  return {
    organisationId: ctx.destination.organisation_id,
    chatId: ctx.chat.id,
    topicId: chatTopic(ctx),
  };
}

export async function resolveOrganisation(
  ctx: BotContext,
  next: () => Promise<void>,
): Promise<void> {
  if (ctx.chat?.type === 'private' && ctx.from) {
    const session = await adminSessions.load(ctx.from.id, ctx.chat.id);

    ctx.adminSession = session;

    if (session.organisation_id !== null) {
      ctx.adminActor = {
        organisationId: session.organisation_id,
        actorId: ctx.from.id,
        chatId: ctx.chat.id,
        topicId: 0,
        privateChat: true,
      };
    }

    await adminSessions.remember(
      ctx.from.id,
      `${ctx.from.first_name} ${ctx.from.last_name || ''}`.trim(),
      ctx.from.username,
    );
    await next();

    return;
  }

  // Ordinary conversation does not need database context or wake sleeping compute.
  if (
    !ctx.callbackQuery &&
    !ctx.message?.entities?.some((entity) => entity.type === 'bot_command') &&
    !mentionsBot(ctx) &&
    ctx.message?.reply_to_message?.from?.id !== ctx.me.id
  ) {
    await next();

    return;
  }

  const topicId = chatTopic(ctx);

  if (ctx.chat) {
    ctx.destination = (await organisations.resolve(ctx.chat.id, topicId)) || undefined;

    if (
      ctx.destination &&
      'title' in ctx.chat &&
      ctx.chat.title &&
      ctx.chat.title !== ctx.destination.chat_title
    ) {
      await organisations.recordChatTitle(ctx.chat.id, topicId, ctx.chat.title);
      ctx.destination.chat_title = ctx.chat.title;
    }
  }

  if (ctx.destination && ctx.from) {
    await adminSessions.remember(
      ctx.from.id,
      `${ctx.from.first_name} ${ctx.from.last_name || ''}`.trim(),
      ctx.from.username,
    );

    if (
      ctx.destination.purposes.includes('admin') &&
      ctx.chat &&
      (await organisations.canManage(ctx.from.id, ctx.destination.organisation_id))
    ) {
      ctx.adminSession = await adminSessions.load(ctx.from.id, ctx.chat.id, undefined, topicId);
      ctx.adminActor = {
        organisationId: ctx.destination.organisation_id,
        actorId: ctx.from.id,
        chatId: ctx.chat.id,
        topicId,
      };
    }
  }

  await next();
}

export async function requireRegistrationDestination(
  ctx: BotContext,
  next: () => Promise<void>,
): Promise<void> {
  if (!eventScope(ctx) || !ctx.destination?.purposes.includes('registrations')) {
    await ctx.reply('Этот чат/тема не настроены для регистрации.', {
      message_thread_id: chatTopic(ctx) || undefined,
    });

    return;
  }

  await next();
}
