import { pool } from './db/db';
import { DeliveryWorker } from './features/delivery/deliveryWorker';
import { setDeliveryWake } from './features/delivery/deliveryWake';
import { appConfig } from './config/runtime';
import { logger } from './utils/logger';
import { Bot } from 'grammy';
import { registerBotCommands, setupBotCommands } from './bot';
import { organisations } from './features/organisations/organisations';
import { initDb, closeDb } from './db/db';
import { startPolling } from './polling';

logger.info(`Environment: ${appConfig.environment}`);

const bot = new Bot(appConfig.botToken);
const deliveries = new DeliveryWorker(pool, bot.api);
let runner: ReturnType<typeof startPolling> | undefined;
let shuttingDown = false;

// Graceful shutdown handling
const gracefulShutdown = async (signal: string) => {
  if (shuttingDown) {
    return;
  }

  shuttingDown = true;
  logger.info(`Received ${signal}. Starting graceful shutdown...`);

  try {
    await runner?.stop();
    logger.info('Bot stopped gracefully');

    setDeliveryWake(undefined);
    await deliveries.stop();
    await closeDb();
    process.exit(0);
  } catch (error) {
    logger.error('Error during graceful shutdown:', error);
    process.exit(1);
  }
};

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

// Handle uncaught exceptions
process.on('uncaughtException', (error) => {
  logger.error('Uncaught Exception:', error);
  process.exit(1);
});

// Handle unhandled promise rejections
process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled promise rejection', {
    error: reason,
    operation: 'process',
    outcome: 'fatal',
  });
  process.exit(1);
});

// Initialize and start
initDb()
  .then(async () => {
    await organisations.bootstrapAppAdmin(appConfig.adminId);

    setupBotCommands(bot, appConfig.ai);
    await bot.init();
    await bot.api.deleteWebhook();
    await registerBotCommands(bot.api);

    if (shuttingDown) {
      return;
    }

    setDeliveryWake(deliveries.wake);
    deliveries.start();
    runner = startPolling(bot);
    logger.info('Telegram bot polling started');
    await runner.task();
  })
  .catch((err) => {
    logger.error('Bot startup or polling failed', {
      error: err,
      operation: 'bot_run',
      outcome: 'fatal',
      retryable: false,
    });
    process.exit(1);
  });
