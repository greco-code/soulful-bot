import { Pool } from 'pg';
import { applyMigrations } from '../../src/db/migrations';
import { setupClub } from '../../src/db/clubSetup';

const container = process.env.TEST_PG_CONTAINER || '';
const port = Number(process.env.TEST_PG_PORT);

if (
  !/^soulful-test-[a-f0-9-]+$/.test(container) ||
  !Number.isInteger(port) ||
  port < 1 ||
  port > 65535
) {
  throw new Error('Run integration tests through yarn test:integration');
}

const pool = new Pool({
  host: '127.0.0.1',
  port,
  user: 'soulful_test',
  password: 'disposable-test-only',
  database: 'soulful_test',
  ssl: false,
});

const paymentText =
  'Ну и friendly reminder: игровой номерок за столом можно получить только после оплаты игрового вечера в размере 20 cad (e-transfer) \n\nEmail для перевода:\n\nsoulfulmafiaclubtoronto@gmail.com';

beforeEach(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await applyMigrations(pool);
});
afterAll(async () => {
  await pool.end();
});

it('seeds exactly the approved club, roles, defaults and three venues without events or destinations', async () => {
  const id = await setupClub(pool);
  const org = (await pool.query('SELECT * FROM organisations WHERE id=$1', [id])).rows[0];

  expect(org.name).toBe('Soulful Mafclub Toronto');
  expect(org.creation_key).toBe('soulful-mafclub-release-v1');
  expect(org.event_defaults).toMatchObject({
    startTime: '17:00',
    endTime: '22:00',
    price: 20,
    currency: 'CAD',
    min: 11,
    max: 25,
    template: 'Следующий игровой вечер пройдёт уже в это воскресенье',
  });
  expect(org.event_defaults.payment).toBe(paymentText);
  expect(org.event_defaults.payment).toContain('(e-transfer) \n');
  expect((await pool.query('SELECT user_id FROM app_admins')).rows).toEqual([
    { user_id: '462255780' },
  ]);
  expect(
    (await pool.query('SELECT user_id FROM organisation_admins ORDER BY user_id')).rows.map(
      (row) => row.user_id,
    ),
  ).toEqual(['462255780', '8535279915']);
  const venues = (await pool.query('SELECT * FROM venues ORDER BY name')).rows;

  expect(venues).toHaveLength(3);
  expect(venues[0]).toMatchObject({
    id: org.default_venue_id,
    name: 'High Park',
    address: '50 High Park Ave',
    parking: 'Паркинг в билдинге (пишите @alinka12110 )',
    defaults: { startTime: '17:00', endTime: '22:00' },
  });
  expect(venues[1]).toMatchObject({
    name: 'Mabele',
    address: '7 Mabelle Ave',
    parking: 'Паркинг в билдинге (пишите Diana Forbes)',
    defaults: { startTime: '17:00', endTime: '23:00' },
  });
  expect(venues[2]).toMatchObject({
    name: 'Stadium Road',
    address: '90 Stadium Rd',
    parking: 'Паркинг в билдинге (пишите @George_vesper )',
    defaults: { startTime: '17:00', endTime: '23:00' },
  });
  expect(venues.every((venue) => !String(venue.parking).startsWith('🚗'))).toBe(true);
  expect((await pool.query('SELECT count(*)::int AS count FROM events')).rows[0].count).toBe(0);
  expect((await pool.query('SELECT count(*)::int AS count FROM destinations')).rows[0].count).toBe(
    0,
  );
});

it('serialises concurrent setup and leaves later settings/admin edits intact on rerun', async () => {
  const ids = await Promise.all([setupClub(pool), setupClub(pool)]);

  expect(ids[0]).toBe(ids[1]);
  await pool.query("UPDATE organisations SET event_defaults='{}' WHERE id=$1", [ids[0]]);
  await pool.query('DELETE FROM organisation_admins WHERE user_id=8535279915');
  await setupClub(pool);

  expect((await pool.query('SELECT count(*)::int AS count FROM organisations')).rows[0].count).toBe(
    1,
  );
  expect((await pool.query('SELECT count(*)::int AS count FROM venues')).rows[0].count).toBe(3);
  expect(
    (await pool.query('SELECT event_defaults FROM organisations')).rows[0].event_defaults,
  ).toEqual({});
  expect(
    (await pool.query('SELECT count(*)::int AS count FROM organisation_admins')).rows[0].count,
  ).toBe(1);
});

it('refuses an unrecognised populated database without adding roles or venues', async () => {
  await pool.query("INSERT INTO organisations(name) VALUES ('Existing club')");
  await expect(setupClub(pool)).rejects.toThrow('empty');
  expect((await pool.query('SELECT count(*)::int AS count FROM app_admins')).rows[0].count).toBe(0);
  expect((await pool.query('SELECT count(*)::int AS count FROM venues')).rows[0].count).toBe(0);
});

it('refuses legacy event data and rolls back partial setup failures', async () => {
  await pool.query("INSERT INTO events(description,max_attendees) VALUES ('Legacy',25)");
  await expect(setupClub(pool)).rejects.toThrow('empty');
  await pool.query('DELETE FROM events');
  await pool.query(
    "ALTER TABLE venues ADD CONSTRAINT synthetic_failure CHECK (name <> 'Stadium Road')",
  );
  await expect(setupClub(pool)).rejects.toThrow();
  expect((await pool.query('SELECT count(*)::int AS count FROM organisations')).rows[0].count).toBe(
    0,
  );
  expect((await pool.query('SELECT count(*)::int AS count FROM app_admins')).rows[0].count).toBe(0);
});

it('prevents a default venue from pointing into another organisation', async () => {
  const id = await setupClub(pool);

  const other = (await pool.query("INSERT INTO organisations(name) VALUES ('Other') RETURNING id"))
    .rows[0].id;

  const venue = (
    await pool.query(
      "INSERT INTO venues(organisation_id,name,address,parking,contact) VALUES ($1,'Other','','','') RETURNING id",
      [other],
    )
  ).rows[0].id;

  await expect(
    pool.query('UPDATE organisations SET default_venue_id=$1 WHERE id=$2', [venue, id]),
  ).rejects.toMatchObject({ code: '23503' });
});
