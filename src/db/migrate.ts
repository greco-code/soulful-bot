import { Pool } from 'pg';
import { readDatabaseConfig } from '../config/config';
import { applyMigrations } from './migrations';

async function main(): Promise<void> {
  // Production migrations remain a separately authorised release operation.
  if (process.env.NODE_ENV === 'production') {
    throw new Error('This migration command is development-only');
  }

  const pool = new Pool(readDatabaseConfig({ ...process.env, NODE_ENV: 'development' }));

  try {
    const applied = await applyMigrations(pool);

    console.log(
      applied.length
        ? `Applied migrations: ${applied.join(', ')}`
        : 'Database migrations are current',
    );
  } finally {
    await pool.end();
  }
}

main().catch(() => {
  // Driver errors may contain connection details or SQL data. Never print them.
  console.error('Migration failed. Verify development database settings and migration history.');
  process.exitCode = 1;
});
