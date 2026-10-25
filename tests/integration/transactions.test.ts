import { Pool } from 'pg';
import { withTransaction } from '../../src/db/transaction';
import { readDatabaseConfig } from '../../src/config/config';

const port = Number(process.env.TEST_PG_PORT);

if (
  !/^soulful-test-[a-f0-9-]+$/.test(process.env.TEST_PG_CONTAINER || '') ||
  !Number.isInteger(port) ||
  port < 1 ||
  port > 65535
) {
  throw new Error('Run through yarn test:integration');
}

const pool = new Pool({
  host: '127.0.0.1',
  port,
  user: 'soulful_test',
  password: 'disposable-test-only',
  database: 'soulful_test',
  ssl: false,
  max: 1,
});

beforeEach(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await pool.query('CREATE TABLE transaction_probe(id INTEGER PRIMARY KEY,value TEXT NOT NULL)');
});
afterAll(() => pool.end());

it('commits all writes, returns the operation result and releases the only connection', async () => {
  const result = await withTransaction(pool, async (client) => {
    await client.query("INSERT INTO transaction_probe VALUES(1,'one')");
    await client.query("INSERT INTO transaction_probe VALUES(2,'two')");

    return { saved: 2 };
  });

  expect(result).toEqual({ saved: 2 });
  expect(pool.idleCount).toBe(1);
  expect((await pool.query('SELECT * FROM transaction_probe ORDER BY id')).rows).toEqual([
    { id: 1, value: 'one' },
    { id: 2, value: 'two' },
  ]);
});

it('rolls back every write after a database error and leaves the connection reusable', async () => {
  await expect(
    withTransaction(pool, async (client) => {
      await client.query("INSERT INTO transaction_probe VALUES(1,'one')");
      await client.query("INSERT INTO transaction_probe VALUES(1,'duplicate')");
    }),
  ).rejects.toMatchObject({ code: '23505' });
  expect(pool.idleCount).toBe(1);
  expect((await pool.query('SELECT * FROM transaction_probe')).rows).toEqual([]);
  await withTransaction(pool, async (client) => {
    await client.query("INSERT INTO transaction_probe VALUES(1,'retry')");
  });
  expect((await pool.query('SELECT value FROM transaction_probe')).rows).toEqual([
    { value: 'retry' },
  ]);
});

it('propagates the original application error without committing partial writes', async () => {
  const failure = new Error('Synthetic validation failure');

  await expect(
    withTransaction(pool, async (client) => {
      await client.query("INSERT INTO transaction_probe VALUES(1,'one')");
      throw failure;
    }),
  ).rejects.toBe(failure);
  expect(pool.idleCount).toBe(1);
  expect((await pool.query('SELECT * FROM transaction_probe')).rows).toEqual([]);
});

it('bounds statement and lock waits and leaves a connection usable after both timeouts', async () => {
  const bounded = new Pool(
    readDatabaseConfig({
      NODE_ENV: 'development',
      DEV_DATABASE_HOST: '127.0.0.1',
      PGHOST: '127.0.0.1',
      PGPORT: String(port),
      PGUSER: 'soulful_test',
      PGPASSWORD: 'disposable-test-only',
      PGDATABASE: 'soulful_test',
      DB_STATEMENT_TIMEOUT_MS: '500',
      DB_LOCK_TIMEOUT_MS: '100',
    }),
  );
  const blocker = await pool.connect();

  try {
    const statement = await bounded.query('SHOW statement_timeout');
    const lock = await bounded.query('SHOW lock_timeout');

    expect(statement.rows[0].statement_timeout).toBe('500ms');
    expect(lock.rows[0].lock_timeout).toBe('100ms');

    await expect(bounded.query('SELECT pg_sleep(1)')).rejects.toMatchObject({ code: '57014' });
    expect((await bounded.query('SELECT 1 AS ok')).rows[0]).toEqual({ ok: 1 });

    await blocker.query("INSERT INTO transaction_probe VALUES(1,'one')");
    await blocker.query('BEGIN');
    await blocker.query("UPDATE transaction_probe SET value='held' WHERE id=1");

    const blocked = withTransaction(bounded, (client) =>
      client.query("UPDATE transaction_probe SET value='changed' WHERE id=1"),
    );

    const result = blocked.then(
      () => 'updated',
      (error: { code?: string }) => error.code,
    );

    const outcome = await Promise.race([
      result,
      new Promise<string>((resolve) => setTimeout(() => resolve('still waiting'), 500)),
    ]);

    await blocker.query('ROLLBACK');

    expect(outcome).toBe('55P03');
    expect(await result).toBe('55P03');
    expect((await bounded.query('SELECT value FROM transaction_probe WHERE id=1')).rows[0]).toEqual(
      { value: 'one' },
    );
  } finally {
    await blocker.query('ROLLBACK');
    blocker.release();
    await bounded.end();
  }
});

it('enforces statement timeout through options when a proxy ignores the top-level startup field', async () => {
  const config = readDatabaseConfig({
    NODE_ENV: 'production',
    PGHOST: '127.0.0.1',
    PGPORT: String(port),
    PGUSER: 'soulful_test',
    PGPASSWORD: 'disposable-test-only',
    PGDATABASE: 'soulful_test',
    DB_STATEMENT_TIMEOUT_MS: '100',
    DB_LOCK_TIMEOUT_MS: '50',
  });
  const { statement_timeout: _ignoredByProxy, ...forwarded } = config;
  const bounded = new Pool(forwarded);

  try {
    expect((await bounded.query('SHOW statement_timeout')).rows[0].statement_timeout).toBe('100ms');
    await expect(bounded.query('SELECT pg_sleep(0.3)')).rejects.toMatchObject({ code: '57014' });
  } finally {
    await bounded.end();
  }
});
