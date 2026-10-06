import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Pool, PoolClient } from 'pg';

const defaultDirectory = resolve(__dirname, '../../migrations');

interface Migration {
  name: string;
  checksum: string;
  sql: string;
}

interface AppliedMigration {
  name: string;
  checksum: string;
}

async function loadMigrations(directory: string): Promise<Migration[]> {
  const names = (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort();

  if (
    names.some((name) => !/^\d{3}_[a-z0-9_]+\.sql$/.test(name)) ||
    new Set(names.map((name) => name.slice(0, 3))).size !== names.length
  ) {
    throw new Error('Migration filenames must use unique NNN_description.sql versions');
  }

  return Promise.all(
    names.map(async (name) => {
      const sql = await readFile(resolve(directory, name), 'utf8');

      return { name, sql, checksum: createHash('sha256').update(sql).digest('hex') };
    }),
  );
}

function checkHistory(migrations: Migration[], applied: AppliedMigration[]): void {
  if (
    applied.some(
      (entry, index) =>
        entry.name !== migrations[index]?.name || entry.checksum !== migrations[index]?.checksum,
    )
  ) {
    throw new Error('Migration history differs from checked-in files; restore the original files');
  }
}

// Explicit operator action, never called by bot startup. The entire pending batch
// is transactional; the transaction-scoped lock serialises concurrent runners.
export async function applyMigrations(pool: Pool, directory = defaultDirectory): Promise<string[]> {
  const migrations = await loadMigrations(directory);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(734218, 1)');
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY,
      checksum TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);

    const { rows } = await client.query<AppliedMigration>(
      'SELECT name, checksum FROM schema_migrations ORDER BY name',
    );

    checkHistory(migrations, rows);
    const pending = migrations.slice(rows.length);

    for (const migration of pending) {
      await client.query(migration.sql);
      await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [
        migration.name,
        migration.checksum,
      ]);
    }

    await client.query('COMMIT');

    return pending.map((migration) => migration.name);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

// Read-only startup check, also accepts the startup's already acquired client.
export async function assertMigrationsCurrent(
  db: Pool | PoolClient,
  directory = defaultDirectory,
): Promise<void> {
  const migrations = await loadMigrations(directory);
  const exists = await db.query("SELECT to_regclass('public.schema_migrations') AS ledger");

  if (!exists.rows[0].ledger) {
    throw new Error(
      'Database migrations are required; run yarn db:migrate before starting the bot',
    );
  }

  const { rows } = await db.query<AppliedMigration>(
    'SELECT name, checksum FROM schema_migrations ORDER BY name',
  );

  checkHistory(migrations, rows);

  if (rows.length !== migrations.length) {
    throw new Error('Database migrations are pending; run yarn db:migrate before starting the bot');
  }
}
