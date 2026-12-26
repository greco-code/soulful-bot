import { pinCommand } from './features/delivery/commands/pins';
import { aiEvents } from './features/administration/commands/aiEvents';
import { aiAttendance, aiAttendanceCallback } from './features/attendance/commands/aiAttendance';
import { profileText, profileCallback } from './features/profiles/commands/playerProfile';
import {
  isBotAdmin,
  playerCallback,
  showPlayerHelp,
  showPlayerHome,
} from './features/player/commands/playerMenu';
import { aiConnect } from './features/organisations/commands/aiConnect';
import type { AppConfig } from './config/config';
import {
  personalMenu,
  setupPersonalAdministration,
} from './features/administration/commands/personalAdmin';
import { setupEventDiscovery } from './features/events/commands/eventDiscovery';
import { handleBotError } from './utils/botErrors';
import { RECOVERY_HOME_CALLBACK } from './utils/menuMessage';
import { notificationCommand } from './features/delivery/commands/notifications';
import { setupDraftCommands, draftCommands, draftHelp } from './features/events/commands/drafts';
import { attendanceHistoryCommand, eventIdCommand } from './features/attendance/commands/history';
import { Api, Bot, Context } from 'grammy';
import { orderUpdates } from './polling';
import { eventCommand } from './features/events/commands/event';
import { handleCallbackQuery } from './features/attendance/commands/callback_query';
import { addAdminCommand } from './features/organisations/commands/addAdmin';
import { removeAdminCommand } from './features/organisations/commands/removeAdmin';
import { addPlayerCommand } from './features/attendance/commands/addPlayer';
import { removePlayerCommand } from './features/attendance/commands/removePlayer';
import { updateDescriptionCommand } from './features/events/commands/updateDescription';
import { updateMaxAttendeesCommand } from './features/attendance/commands/updateMaxAttendees';
import { notifyAllCommand } from './features/delivery/commands/notifyAll';
import {
  validateUserId,
  validateEventMessage,
  validatePlayerName,
  validateNotificationText,
} from './middleware/inputValidation';
import { requireAdmin } from './features/organisations/adminAuth';
import { Commands, EventTypes, MessageText } from './const/index';
import { organisations } from './features/organisations/organisations';
import { BotContext } from './types/index';
import {
  resolveOrganisation,
  requireRegistrationDestination,
} from './features/organisations/organisation';
import {
  setupOrganisationCommands,
  organisationCommands,
  organisationHelp,
} from './features/organisations/commands/organisations';
import { bindCommand } from './features/organisations/commands/bindWizard';
import { logger } from './utils/index';

export const privateChatCommands = [
  { command: 'start', description: 'Открыть меню бота' },
  { command: 'events', description: 'Ближайшие игры' },
  { command: 'profile', description: 'Мой игровой ник' },
  { command: 'help', description: 'Как пользоваться ботом' },
];

export const groupChatCommands = [{ command: 'help', description: 'Краткая справка для игроков' }];

export async function registerBotCommands(api: Pick<Api, 'setMyCommands'>): Promise<void> {
  const scopes = [
    { type: 'all_private_chats' as const, commands: privateChatCommands },
    { type: 'all_group_chats' as const, commands: groupChatCommands },
  ];

  for (const entry of scopes) {
    try {
      await api.setMyCommands(entry.commands, { scope: { type: entry.type } });
    } catch (error) {
      logger.warn('Telegram bot commands could not be registered', {
        error,
        operation: 'set_my_commands',
        scope: entry.type,
      });
    }
  }
}

const helpCommand = async (ctx: BotContext) => {
  const userId = ctx.from?.id;

  if (!userId) {
    await ctx.reply(MessageText.Help, {
      parse_mode: 'HTML',
      message_thread_id: ctx.message?.message_thread_id,
    });

    return;
  }

  if (ctx.chat?.type === 'private') {
    if (await isBotAdmin(userId)) {
      await ctx.reply(`${MessageText.HelpAdmin}\n\n${organisationHelp}\n\n${draftHelp}`, {
        parse_mode: 'HTML',
      });

      return;
    }

    await showPlayerHelp(ctx);

    return;
  }

  const isAdminGroup =
    Boolean(ctx.destination?.purposes.includes('admin')) &&
    (await organisations.canManage(userId, ctx.destination!.organisation_id));

  const helpText = isAdminGroup
    ? `${MessageText.HelpAdmin}\n\n${organisationHelp}\n\n${draftHelp}`
    : MessageText.Help;

  await ctx.reply(helpText, {
    parse_mode: 'HTML',
    message_thread_id: ctx.message?.message_thread_id,
  });
};

const recoveryHomeCallback = async (ctx: BotContext) => {
  if (!ctx.from || !ctx.chat) {
    await ctx.answerCallbackQuery().catch(() => {});

    return;
  }

  if (ctx.chat.type === 'private') {
    if (await isBotAdmin(ctx.from.id)) {
      await personalMenu(ctx);

      return;
    }

    await ctx.answerCallbackQuery().catch(() => {});
    await showPlayerHome(ctx);

    return;
  }

  if (
    ctx.destination?.purposes.includes('admin') &&
    (await organisations.canManage(ctx.from.id, ctx.destination.organisation_id))
  ) {
    await personalMenu(ctx);

    return;
  }

  await ctx.answerCallbackQuery({ text: 'Откройте меню в личном чате с ботом.' }).catch(() => {});
};

export const setupBotCommands = (bot: Bot<Context>, aiConfig?: AppConfig['ai']) => {
  bot.catch(handleBotError);
  // Profiles span organisations; order each actor globally before loading any session.
  bot.use(orderUpdates());
  bot.use(resolveOrganisation);
  bot.on('message:text', (ctx, next) => profileText(ctx, next, aiConfig));
  bot.callbackQuery(RECOVERY_HOME_CALLBACK, recoveryHomeCallback);
  bot.callbackQuery(/^p:/, playerCallback);
  bot.callbackQuery(/^profile:(edit|clear|show|(?:yes|no):[a-f0-9-]{36})$/, profileCallback);
  bot.callbackQuery(/^aiatt:(y|n):[a-f0-9-]{36}$/, aiAttendanceCallback);
  bot.on('message:text', aiAttendance(aiConfig));
  bot.on('message:text', aiConnect(aiConfig));
  bot.on('message:text', aiEvents(aiConfig));
  setupPersonalAdministration(bot);
  setupOrganisationCommands(bot);
  setupDraftCommands(bot);
  setupEventDiscovery(bot);
  bot.command('notifications', notificationCommand);
  bot.command('pins', pinCommand);

  // Basic commands

  bot.command(Commands.Help, helpCommand);
  bot.command('bind', bindCommand);
  bot.command(Commands.Event, requireAdmin, requireRegistrationDestination, eventCommand);

  bot.command('attendance_history', attendanceHistoryCommand);
  bot.command('cancellations', attendanceHistoryCommand);
  bot.command('event_id', eventIdCommand);

  // Admin commands with validation middleware
  bot.command(Commands.AddAdmin, validateUserId, requireAdmin, addAdminCommand);
  bot.command(Commands.RemoveAdmin, validateUserId, requireAdmin, removeAdminCommand);
  bot.command(
    Commands.AddPlayer,
    validatePlayerName,
    validateEventMessage,
    requireAdmin,
    addPlayerCommand,
  );
  bot.command(
    Commands.RemovePlayer,
    validatePlayerName,
    validateEventMessage,
    requireAdmin,
    removePlayerCommand,
  );
  bot.command(
    Commands.UpdateDescription,
    validateEventMessage,
    requireAdmin,
    updateDescriptionCommand,
  );
  bot.command(Commands.UpdateMax, validateEventMessage, requireAdmin, updateMaxAttendeesCommand);
  bot.command(
    Commands.NotifyAll,
    validateNotificationText,
    validateEventMessage,
    requireAdmin,
    notifyAllCommand,
  );

  // Attendance callbacks retain transactional replay protection.
  bot.on(EventTypes.CallbackQueryData, handleCallbackQuery);

  // Handle unknown commands (must be last, after all command handlers)
  // Only catch messages that are actual commands (have command entities) but weren't handled by Grammy
  bot.on('message:text', async (ctx, next) => {
    const text = ctx.message?.text;
    const entities = ctx.message?.entities;

    // Check if this message has a command entity (bot_command)
    const isCommand = entities?.some((entity) => entity.type === 'bot_command');

    if (isCommand && text?.startsWith('/')) {
      // Extract command name (everything before space or @), remove leading /
      const commandName = text.split(/[\s@]/)[0].substring(1);

      const registeredCommands: string[] = [
        ...Object.values(Commands),
        ...organisationCommands,
        ...draftCommands,
        'notifications',
        'pins',
        'attendance_history',
        'cancellations',
        'event_id',
        'events',
        'menu',
        'profile',
        'nickname',
        'bind',
      ];

      // Only show unknown command if it's not in our registered commands (case-sensitive check)
      if (!registeredCommands.includes(commandName as Commands)) {
        logger.warn('Unknown bot command received', {
          userId: ctx.from?.id,
          updateId: ctx.update.update_id,
          operation: 'command_dispatch',
        });
        await ctx.reply(MessageText.UnknownCommand, {
          message_thread_id: ctx.message?.message_thread_id,
        });

        return;
      }
    }

    // If it's not a command or it's a known command, pass to next handler
    await next();
  });
};
