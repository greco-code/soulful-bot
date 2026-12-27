import { Api, Bot, Context, InlineKeyboard } from 'grammy';
import type { AppConfig } from './config/config';
import { Commands, EventTypes, MessageText } from './const/index';
import { orderUpdates } from './polling';
import type { BotContext } from './types/index';
import { handleBotError } from './utils/botErrors';
import { RECOVERY_HOME_CALLBACK } from './utils/menuMessage';
import { logger } from './utils/index';
import { organisations } from './features/organisations/organisations';
import { resolveOrganisation } from './features/organisations/organisation';
import { bindCommand } from './features/organisations/commands/bindWizard';
import { aiConnect } from './features/organisations/commands/aiConnect';
import { handleCallbackQuery } from './features/attendance/commands/callback_query';
import { aiAttendance, aiAttendanceCallback } from './features/attendance/commands/aiAttendance';
import { adminSessions } from './features/administration/adminSessions';
import { useSession } from './features/administration/menu/context';
import {
  personalMenu,
  personalText,
  setupPersonalAdministration,
} from './features/administration/commands/personalAdmin';
import { aiEvents } from './features/administration/commands/aiEvents';
import { eventsCommand, setupEventDiscovery } from './features/events/commands/eventDiscovery';
import { playerProfiles } from './features/profiles/playerProfiles';
import {
  handlePendingProfileInput,
  handleProfileAiStage,
  profileCallback,
  profileCommand,
} from './features/profiles/commands/playerProfile';
import {
  isBotAdmin,
  playerCallback,
  showPlayerHelp,
  showPlayerHome,
  showPlayerUpcoming,
} from './features/player/commands/playerMenu';

export const REGISTERED_COMMANDS: readonly string[] = Object.values(Commands);

export const privateChatCommands = [
  { command: Commands.Start, description: 'Открыть меню бота' },
  { command: Commands.Menu, description: 'Открыть главное меню' },
  { command: Commands.Events, description: 'Список игр' },
  { command: Commands.Profile, description: 'Игровой ник и мои записи' },
  { command: Commands.Help, description: 'Как пользоваться ботом' },
];

export const groupChatCommands = [
  { command: Commands.Help, description: 'Краткая справка для игроков' },
];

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

async function runStage(
  ctx: BotContext,
  handler: (ctx: BotContext, next: () => Promise<void>) => Promise<void>,
): Promise<boolean> {
  let fellThrough = false;

  await handler(ctx, async () => {
    fellThrough = true;
  });

  return !fellThrough;
}

const startMenuCommand = async (ctx: BotContext) => {
  const userId = ctx.from?.id;

  if (!userId) {
    await ctx.reply(MessageText.Welcome, {
      message_thread_id: ctx.message?.message_thread_id,
    });

    return;
  }

  if (ctx.chat?.type === 'private') {
    await playerProfiles.cancel(userId);

    if (await isBotAdmin(userId)) {
      await personalMenu(ctx);

      return;
    }

    await showPlayerHome(ctx);

    return;
  }

  if (ctx.destination?.purposes.includes('admin')) {
    await personalMenu(ctx);

    return;
  }

  await ctx.reply(MessageText.Welcome, {
    message_thread_id: ctx.message?.message_thread_id,
  });
};

const eventsEntryCommand = async (ctx: BotContext) => {
  const userId = ctx.from?.id;

  if (!userId) {
    return;
  }

  if (ctx.chat?.type === 'private') {
    await playerProfiles.cancel(userId);

    if (!(await isBotAdmin(userId))) {
      await showPlayerUpcoming(ctx, 0);

      return;
    }

    if (ctx.adminSession) {
      if (
        ctx.adminSession.organisation_id !== null &&
        !(await organisations.canManage(userId, ctx.adminSession.organisation_id))
      ) {
        const cleared = await adminSessions.change(ctx.adminSession, {
          organisationId: null,
          form: null,
        });

        useSession(ctx, cleared);
      }

      if (ctx.adminSession.organisation_id === null) {
        const list = await organisations.list(userId);

        if (list.length === 1) {
          const selected = await adminSessions.change(ctx.adminSession, {
            organisationId: list[0].id,
          });

          useSession(ctx, selected);
        } else {
          await personalMenu(ctx);

          return;
        }
      }
    }

    await eventsCommand(ctx);

    return;
  }

  if (ctx.destination?.purposes.includes('admin')) {
    await eventsCommand(ctx);

    return;
  }

  await ctx.reply('Ближайшие игры доступны в личном чате с ботом.', {
    message_thread_id: ctx.message?.message_thread_id,
  });
};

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
    await playerProfiles.cancel(userId);

    if (await isBotAdmin(userId)) {
      await ctx.reply(MessageText.HelpAdmin, {
        parse_mode: 'HTML',
        reply_markup: new InlineKeyboard().text('🏠 Открыть меню', RECOVERY_HOME_CALLBACK),
      });

      return;
    }

    await showPlayerHelp(ctx);

    return;
  }

  const isAdminGroup =
    Boolean(ctx.destination?.purposes.includes('admin')) &&
    (await organisations.canManage(userId, ctx.destination!.organisation_id));

  const helpText = isAdminGroup ? MessageText.HelpAdmin : MessageText.Help;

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

function createTextDispatcher(aiConfig?: AppConfig['ai']) {
  const attendanceReview = aiAttendance(aiConfig, 'review');
  const attendanceIntent = aiAttendance(aiConfig, 'intent');
  const adminAiReview = aiEvents(aiConfig, 'review');
  const adminAiIntent = aiEvents(aiConfig, 'intent');
  const connectIntent = aiConnect(aiConfig);

  return async (ctx: BotContext, next: () => Promise<void>): Promise<void> => {
    const text = ctx.message?.text;

    if (!text) {
      await next();

      return;
    }

    // Handle slash commands case-insensitively and reject unregistered commands.
    const isCommand = ctx.message?.entities?.some((entity) => entity.type === 'bot_command');

    if (isCommand && text.startsWith('/')) {
      const commandToken = text.split(/\s/)[0];
      const [rawCommand, targetBot] = commandToken.split('@');

      if (
        targetBot &&
        ctx.me?.username &&
        targetBot.toLowerCase() !== ctx.me.username.toLowerCase()
      ) {
        return;
      }

      const commandName = rawCommand.substring(1).toLowerCase();

      switch (commandName) {
        case Commands.Start:
        case Commands.Menu:
          await startMenuCommand(ctx);

          return;
        case Commands.Events:
          await eventsEntryCommand(ctx);

          return;
        case Commands.Profile:
          await profileCommand(ctx);

          return;
        case Commands.Help:
          await helpCommand(ctx);

          return;
        case Commands.Bind:
          await bindCommand(ctx);

          return;
        default:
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

    // Stage 1: Active profile nickname input (DM).
    if (await handlePendingProfileInput(ctx)) {
      return;
    }

    // Stage 2: Active admin form / search / add-player / broadcast / bind-label text input.
    if (await runStage(ctx, personalText)) {
      return;
    }

    // Handle legacy pinned Reply Keyboard "Меню" button directly in private chat.
    if (ctx.chat?.type === 'private' && /^(?:🏠\s*)?меню$/iu.test(text.trim())) {
      await startMenuCommand(ctx);

      return;
    }

    // Stage 3: Active AI confirmation / clarification reply.
    if (await handleProfileAiStage(ctx, aiConfig, 'review')) {
      return;
    }

    if (await runStage(ctx, attendanceReview)) {
      return;
    }

    if (await runStage(ctx, adminAiReview)) {
      return;
    }

    // Stage 4: Natural-language AI intent (skip symbol/emoji-only messages without letters/digits).
    if (aiConfig && /[\p{L}\p{N}]/u.test(text)) {
      if (await runStage(ctx, connectIntent)) {
        return;
      }

      if (await handleProfileAiStage(ctx, aiConfig, 'intent')) {
        return;
      }

      if (await runStage(ctx, attendanceIntent)) {
        return;
      }

      if (await runStage(ctx, adminAiIntent)) {
        return;
      }
    }

    // Stage 5: Friendly fallback (clean DM menu hint / Player Home; silent in groups).
    if (ctx.chat?.type === 'private' && ctx.from) {
      if (await isBotAdmin(ctx.from.id)) {
        await ctx.reply('Используйте меню для управления клубом или отправьте /menu.', {
          reply_markup: new InlineKeyboard().text('🏠 Открыть меню', RECOVERY_HOME_CALLBACK),
        });

        return;
      }

      await playerProfiles.cancel(ctx.from.id);
      await showPlayerHome(ctx);

      return;
    }

    await next();
  };
}

export const setupBotCommands = (bot: Bot<Context>, aiConfig?: AppConfig['ai']) => {
  bot.catch(handleBotError);
  // Profiles span organisations; order each actor globally before loading any session.
  bot.use(orderUpdates());
  bot.use(resolveOrganisation);

  // Clean callback routers (including legacy registration post callbacks).
  bot.callbackQuery(RECOVERY_HOME_CALLBACK, recoveryHomeCallback);
  bot.callbackQuery(/^p:/, playerCallback);
  bot.callbackQuery(/^profile:(edit|clear|show|(?:yes|no):[a-f0-9-]{36})$/, profileCallback);
  bot.callbackQuery(/^aiatt:(y|n|e):[a-f0-9-]{36}(?::[1-9]\d{0,9})?$/, aiAttendanceCallback);
  setupPersonalAdministration(bot);
  setupEventDiscovery(bot);
  // Attendance callbacks retain transactional replay protection for legacy registration posts.
  bot.on(EventTypes.CallbackQueryData, handleCallbackQuery);

  // The 6 clean slash commands: /start, /menu, /events, /profile, /help, /bind.
  bot.command([Commands.Start, Commands.Menu], startMenuCommand);
  bot.command(Commands.Events, eventsEntryCommand);
  bot.command(Commands.Profile, profileCommand);
  bot.command(Commands.Help, helpCommand);
  bot.command(Commands.Bind, bindCommand);

  // Single explicit ordered text dispatcher.
  bot.on('message:text', createTextDispatcher(aiConfig));
};
