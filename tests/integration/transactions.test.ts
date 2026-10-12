import { Pool } from 'pg';
import { withTransaction } from '../../src/db/transaction';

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
