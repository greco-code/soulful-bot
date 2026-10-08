import { GrammyError } from 'grammy';
import { logger } from '../utils/logger';
import type { Bot, Context } from 'grammy';
import { organisations } from '../services/organisations';
import { positiveId, purposes, Purpose } from '../services/organisationService';

class SetupInputError extends Error {}

export const organisationCommands = [
  'org_create',
  'orgs',
  'org_admins',
  'org_admin_add',
  'org_admin_remove',
  'destination_bind',
  'destinations',
  'destination_remove',
];

export const organisationHelp = `Настройка организаций (в личном чате):
/org_create ADMIN_ID Название — только app-admin
/orgs
/org_admins ORG_ID
/org_admin_add ORG_ID USER_ID
/org_admin_remove ORG_ID USER_ID
/destinations ORG_ID
/destination_remove ORG_ID DESTINATION_ID

В приватном назначении admin:
/attendance_history EVENT_ID [PAGE]
/cancellations EVENT_ID [PAGE]
/events [YYYY-MM-DD|площадка|past] — выбрать событие.
Узнать EVENT_ID: /event_id без ответа — выбор; в ответ на карточку/подтверждённый preview/пост — ID.

В нужном чате/теме:
/destination_bind ORG_ID private|public PURPOSES Название
PURPOSES: registrations,announcements,admin,notifications (через запятую).
notifications требуют приватного назначения. Темы группы видны всем её участникам.`;

export async function organisationCommand(ctx: Context): Promise<void> {
  const tokens = ctx.message?.text?.trim().split(/\s+/) || [];
  const command = tokens.shift()?.split('@')[0].slice(1);
  const actor = ctx.from?.id;

  const reply = (text: string) =>
    ctx.reply(text, { message_thread_id: ctx.message?.message_thread_id });

  if (!actor || !command) {
    return;
  }

  try {
    if (command !== 'destination_bind' && ctx.chat?.type !== 'private') {
      await reply('Настройку организации выполняйте в личном чате с ботом.');

      return;
    }

    switch (command) {
      case 'org_create': {
        const initial = positiveId(tokens.shift() || '');
        const id = await organisations.create(actor, tokens.join(' '), initial);

        await reply(`Организация создана. ID: ${id}`);
        break;
      }

      case 'orgs': {
        const list = await organisations.list(actor);

        await reply(
          list.map((org) => `${org.id}: ${org.name}`).join('\n') || 'Нет доступных организаций.',
        );
        break;
      }

      case 'org_admins':
        await reply((await organisations.admins(actor, positiveId(tokens[0] || ''))).join('\n'));
        break;
      case 'org_admin_add':
      case 'org_admin_remove':
        await organisations.setAdmin(
          actor,
          positiveId(tokens[0] || ''),
          positiveId(tokens[1] || ''),
          command === 'org_admin_add',
        );
        await reply('Администраторы организации обновлены.');
        break;

      case 'destination_bind': {
        const org = positiveId(tokens.shift() || '');
        const visibility = tokens.shift();
        const selected = (tokens.shift() || '').split(',');

        if (
          !['private', 'public'].includes(visibility || '') ||
          !selected.length ||
          selected.some((value) => !purposes.includes(value as Purpose))
        ) {
          throw new SetupInputError('Некорректное назначение');
        }

        const chatId = ctx.chat?.id;

        if (!chatId || !(await organisations.canManage(actor, org))) {
          throw new SetupInputError('Нет доступа');
        }

        const chat = await ctx.api.getChat(chatId);

        if (chat.type === 'channel') {
          throw new SetupInputError('Назначайте группы, темы или личный чат с ботом');
        }

        const isPrivate = visibility === 'private';

        const isPublic =
          chat.type !== 'private' &&
          (('username' in chat && !!chat.username) ||
            ('active_usernames' in chat && !!chat.active_usernames?.length));

        if ((isPrivate && isPublic) || (!isPrivate && chat.type === 'private')) {
          throw new SetupInputError('Приватность чата не соответствует назначению');
        }

        if (chat.type !== 'private') {
          const [user, bot] = await Promise.all([
            ctx.api.getChatMember(chatId, actor),
            ctx.api.getChatMember(chatId, ctx.me.id),
          ]);

          if (
            !['creator', 'administrator'].includes(user.status) ||
            bot.status !== 'administrator'
          ) {
            throw new SetupInputError('Пользователь и бот должны быть администраторами чата');
          }

          if (!bot.can_delete_messages) {
            throw new SetupInputError('Боту нужны права удаления сообщений');
          }

          if (
            ctx.message?.message_thread_id &&
            chat.type === 'supergroup' &&
            !bot.can_manage_topics
          ) {
            throw new SetupInputError('Для темы боту нужны права управления темами');
          }
        }

        await organisations.bind(
          actor,
          org,
          chatId,
          ctx.message?.message_thread_id || 0,
          tokens.join(' '),
          selected as Purpose[],
          isPrivate,
        );

        if ('title' in chat && chat.title) {
          await organisations.recordChatTitle(
            chatId,
            ctx.message?.message_thread_id || 0,
            chat.title,
          );
        }

        await reply('Чат/тема назначены организации.');
        break;
      }

      case 'destinations': {
        const list = await organisations.destinations(actor, positiveId(tokens[0] || ''));

        await reply(
          list
            .map(
              (d) =>
                `${d.id}: ${d.chat_title ? `${d.chat_title} — ` : ''}${d.name}; ${d.purposes.join(',')}; ${d.is_private ? 'private' : 'public'}`,
            )
            .join('\n') || 'Нет назначений.',
        );
        break;
      }

      case 'destination_remove':
        await organisations.unbind(actor, positiveId(tokens[0] || ''), positiveId(tokens[1] || ''));
        await reply('Назначение удалено.');
        break;
    }
  } catch (error) {
    // Only our own validation text and numeric Telegram codes are safe to expose.
    const validationReasons: Record<string, string> = {
      'Некорректное назначение': 'Invalid destination parameters',
      'Нет доступа': 'Organisation access denied',
      'Назначайте группы, темы или личный чат с ботом': 'Unsupported channel destination',
      'Приватность чата не соответствует назначению': 'Chat privacy does not match the destination',
      'Пользователь и бот должны быть администраторами чата':
        'User and bot must be chat administrators',
      'Боту нужны права удаления сообщений': 'Bot lacks delete-message permission',
      'Для темы боту нужны права управления темами': 'Bot lacks manage-topic permission',
    };

    const reason =
      error instanceof SetupInputError
        ? validationReasons[error.message] || 'Invalid setup input'
        : error instanceof GrammyError
          ? `Telegram API error ${error.error_code}`
          : 'Database or setup operation failed';

    if (error instanceof SetupInputError) {
      logger.warn(`Organisation setup rejected: ${reason}`, {
        operation: 'organisation_setup',
        updateId: ctx.update.update_id,
        userId: actor,
      });
    } else {
      logger.error(`Organisation setup failed: ${reason}`, {
        error,
        operation: 'organisation_setup',
        updateId: ctx.update.update_id,
        userId: actor,
      });
    }

    await reply(
      error instanceof SetupInputError
        ? error.message
        : 'Не удалось выполнить настройку. Проверьте доступ, параметры (/help) и права бота. Последнего администратора и назначения с событиями удалить нельзя.',
    );
  }
}

export function setupOrganisationCommands(bot: Bot<Context>): void {
  for (const command of organisationCommands) {
    bot.command(command, organisationCommand);
  }
}
