import { pool } from './db/db';
import { DeliveryWorker } from './features/delivery/deliveryWorker';
import { setDeliveryWake } from './features/delivery/deliveryWake';
import { appConfig } from './config/runtime';
import { logger } from './utils/logger';
import { Bot } from 'grammy';
import { setupBotCommands } from './bot';
import { organisations } from './features/organisations/organisations';
import { initDb, closeDb } from './db/db';

logger.info(`Environment: ${appConfig.environment}`);

const bot = new Bot(appConfig.botToken);
const deliveries = new DeliveryWorker(pool, bot.api);

// Graceful shutdown handling
const gracefulShutdown = async (signal: string) => {
  logger.info(`Received ${signal}. Starting graceful shutdown...`);

  try {
    await bot.stop();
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
    setDeliveryWake(deliveries.wake);
    deliveries.wake();

    await bot.start({
      onStart: () => {
        logger.info('Telegram bot polling started');
      },
    });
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
