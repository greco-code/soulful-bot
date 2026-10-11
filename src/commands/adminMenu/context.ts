import { PinService } from '../../services/pinService';

import { InlineKeyboard } from 'grammy';

import type { BotContext } from '../../types';

import type { AdminSession } from '../../services/adminSessionService';
import { organisations } from '../../services/organisations';

import type { DraftActor } from '../../services/eventDraftService';
import { DraftInputError } from '../../services/eventDraftValues';

import { pool } from '../../db/db';
import { NotificationService } from '../../services/notificationService';

import { eventDiscovery } from '../../services/eventDiscovery';

import { menuMessage } from '../../utils/menuMessage';

export const pins = new PinService(pool);

export const notifications = new NotificationService(pool);

export const notificationLabels = {
  announcement: 'Анонсы',
  minimum_reached: 'Минимум набран',
  below_minimum: 'Меньше минимума',
};

export function source(ctx: BotContext): { actorId: number; chatId: number; topicId: number } {
  if (
    !ctx.from ||
    !ctx.chat ||
    (ctx.chat.type === 'private'
      ? ctx.chat.id !== ctx.from.id
      : !ctx.destination?.purposes.includes('admin'))
  ) {
    throw new DraftInputError('Используйте личный чат или настроенный чат/тему администраторов.');
  }

  return {
    actorId: ctx.from.id,
    chatId: ctx.chat.id,
    topicId: ctx.chat.type === 'private' ? 0 : (ctx.destination?.topic_id ?? 0),
  };
}

export function actor(session: AdminSession): DraftActor {
  if (session.organisation_id === null) {
    throw new DraftInputError('Сначала выберите организацию.');
  }

  return {
    organisationId: session.organisation_id,
    actorId: Number(session.actor_id),
    chatId: Number(session.chat_id),
    topicId: session.topic_id ?? 0,
    privateChat: Number(session.chat_id) > 0,
  };
}

export function useSession(ctx: BotContext, session: AdminSession): void {
  ctx.adminSession = session;
  ctx.adminActor = session.organisation_id === null ? undefined : actor(session);
  ctx.eventList = session.event_list ?? null;
}

export function button(session: AdminSession, action: string): string {
  return `ui:${session.token}:${action}`;
}

export async function panel(
  ctx: BotContext,
  value: string,
  keyboard: InlineKeyboard,
  draftId?: string,
  isHome = false,
): Promise<void> {
  if (
    !isHome &&
    ctx.adminSession &&
    !keyboard.inline_keyboard.flat().some((item) => item.text === 'Меню')
  ) {
    keyboard.row().text('Меню', `ui:${ctx.adminSession?.token}:home`);
  }

  const org = ctx.adminActor
    ? (await organisations.list(ctx.adminActor.actorId)).find(
        (row) => row.id === ctx.adminActor?.organisationId,
      )
    : undefined;
  const body = org && !isHome ? `${org.name}\n\n${value}` : value;

  const labelled =
    ctx.chat?.type !== 'private' && ctx.from
      ? `${ctx.from.first_name} · Панель администратора\n\n${body}`
      : body;
  const ids = await menuMessage(ctx, labelled, keyboard);

  if (ctx.adminActor) {
    for (const id of ids) {
      await eventDiscovery.saveCard(
        ctx.adminActor,
        id,
        null,
        draftId ?? null,
        ctx.eventList?.search ?? '',
        ctx.eventList ?? null,
      );
    }
  }
}
