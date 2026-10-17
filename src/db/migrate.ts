import { Pool } from 'pg';
import { readDatabaseConfig } from '../config/config';
import { applyMigrations } from './migrations';

async function main(): Promise<void> {
  const production = process.env.NODE_ENV === 'production';

  if (
    (production && (process.argv.length !== 3 || process.argv[2] !== '--production')) ||
    (!production && process.argv.length > 2)
  ) {
    throw new Error('Production migrations require an explicit --production flag');
  }

  const pool = new Pool(readDatabaseConfig(process.env));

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
  console.error('Migration failed. Verify database settings and migration history.');
  process.exitCode = 1;
});
