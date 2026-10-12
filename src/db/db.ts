import { Pool } from 'pg';
import { appConfig } from '../config/runtime';
import { assertMigrationsCurrent } from './migrations';
import { logger } from '../utils/logger';

export const pool = new Pool(appConfig.database);

// Handle pool errors
pool.on('error', (err) => {
  logger.error('Unexpected error on idle client', err);
  process.exit(-1);
});

export const getDbClient = async () => {
  return pool.connect();
};

export const closeDb = async () => {
  logger.info('Closing database pool...');
  await pool.end();
  logger.info('Database pool closed');
};

export const initDb = async () => {
  const client = await getDbClient();

  try {
    await assertMigrationsCurrent(client);

    logger.info('Database initialized successfully.');
  } catch (err) {
    logger.error('Failed to initialize database:', err);
    throw err; // Re-throw to trigger process exit
  } finally {
    client.release();
  }
};
