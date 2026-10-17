import { Pool } from 'pg';
import { readDatabaseConfig } from '../config/config';
import { assertMigrationsCurrent } from './migrations';

async function main(): Promise<void> {
  const pool = new Pool(readDatabaseConfig(process.env));

  try {
    await assertMigrationsCurrent(pool);

    const { rows } = await pool.query<{ name: string; setting: string; unit: string }>(
      "SELECT name,setting,unit FROM pg_settings WHERE name IN ('statement_timeout','lock_timeout')",
    );
    const statement = rows.find((row) => row.name === 'statement_timeout');
    const lock = rows.find((row) => row.name === 'lock_timeout');

    if (
      !statement ||
      !lock ||
      statement.unit !== 'ms' ||
      lock.unit !== 'ms' ||
      Number(statement.setting) <= 0 ||
      Number(lock.setting) <= 0 ||
      Number(lock.setting) >= Number(statement.setting)
    ) {
      throw new Error('Database timeouts are not active');
    }

    console.log(
      `Database ready: migrations current; statement ${statement.setting}ms; lock ${lock.setting}ms`,
    );
  } finally {
    await pool.end();
  }
}

main().catch(() => {
  // Connection errors can contain credentials. Report only the failed gate.
  console.error('Database readiness failed. Check connectivity, migrations, and timeouts.');
  process.exitCode = 1;
});
