import { Pool } from 'pg';
import { readDatabaseConfig } from '../config/config';
import { setupClub } from './clubSetup';

async function main(): Promise<void> {
  if (
    process.env.NODE_ENV !== 'production' ||
    process.argv.length !== 3 ||
    process.argv[2] !== '--production'
  ) {
    throw new Error('Explicit production setup flag required');
  }

  const pool = new Pool(readDatabaseConfig(process.env));

  try {
    const id = await setupClub(pool);

    console.log(
      `Club setup ready: organisation ${id}. Existing completed setup is left unchanged.`,
    );
  } finally {
    await pool.end();
  }
}

main().catch(() => {
  console.error(
    'Club setup failed. Check configuration, current migrations and an empty target database.',
  );
  process.exitCode = 1;
});
