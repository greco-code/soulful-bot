import { appConfig } from './config/runtime';
import { logger } from './utils';
import { Bot } from 'grammy';
import { setupBotCommands } from './commands';
import { organisations } from './services/organisations';
import { initDb, closeDb } from './db';

logger.info(`Environment: ${appConfig.environment}`);

const bot = new Bot(appConfig.botToken);

// Graceful shutdown handling
const gracefulShutdown = async (signal: string) => {
  logger.info(`Received ${signal}. Starting graceful shutdown...`);

  try {
    await bot.stop();
    logger.info('Bot stopped gracefully');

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
process.on('unhandledRejection', (reason, promise) => {
  logger.error('Unhandled Rejection at:', promise, 'reason:', reason);
  process.exit(1);
});

// Initialize and start
initDb()
  .then(async () => {
    await organisations.bootstrapAppAdmin(appConfig.adminId);

    setupBotCommands(bot);

    await bot.start();
    logger.info('Bot started successfully');
  })
  .catch((err) => {
    logger.error('Failed to initialize database:', err);
    process.exit(1);
  });
