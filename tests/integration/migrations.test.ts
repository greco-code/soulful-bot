import { AdminSessionService } from '../../src/features/administration/adminSessionService';
import { EventDiscoveryService } from '../../src/features/events/eventDiscoveryService';
import { EventDraftService } from '../../src/features/events/eventDraftService';
import { Pool } from 'pg';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyMigrations, assertMigrationsCurrent } from '../../src/db/migrations';
import { OrganisationService } from '../../src/features/organisations/organisationService';
import {
  AttendanceService,
  AttendanceRequest,
} from '../../src/features/attendance/attendanceService';
import {
  getEventById,
  getEventByMessageId,
  updateEventDescription,
} from '../../src/features/events/legacyQueries';

jest.mock('../../src/db/db', () => ({
  get pool() {
    return pool;
  },
  getDbClient: () => pool.connect(),
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

// Only the disposable Docker harness supplies these. Never load .env or DATABASE_URL.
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
let directory: string;

beforeAll(async () => {
  const { rows } = await pool.query('SELECT current_database() AS db, current_user AS username');

  expect(rows[0]).toEqual({ db: 'soulful_test', username: 'soulful_test' });
  directory = await mkdtemp(join(tmpdir(), 'soulful-migrations-'));
});
beforeEach(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
});
afterAll(async () => {
  await pool.end();

  if (directory) {
    await rm(directory, { recursive: true, force: true });
  }
});

async function clubs() {
  await applyMigrations(pool);
  const service = new OrganisationService(pool);

  await service.bootstrapAppAdmin(1);
  const first = await service.create(1, 'Club A', 10);
  const second = await service.create(1, 'Club B', 20);

  return { service, first, second };
}

it('isolates organisation lists, admin lists, and mutations while allowing app-admin setup', async () => {
  const { service, first, second } = await clubs();

  expect(await service.list(10)).toEqual([{ id: first, name: 'Club A' }]);
  expect(await service.list(20)).toEqual([{ id: second, name: 'Club B' }]);
  expect(await service.list(30)).toEqual([]);
  expect(await service.list(1)).toHaveLength(2);
  await expect(service.create(10, 'Unauthorized', 10)).rejects.toThrow('Нет доступа');
  await expect(service.admins(20, first)).rejects.toThrow('Нет доступа');
  await expect(service.setAdmin(20, first, 20, true)).rejects.toThrow('Нет доступа');
  await expect(service.destinations(20, first)).rejects.toThrow('Нет доступа');
  await expect(service.bind(20, first, -1001, 5, 'Hijack', ['admin'], true)).rejects.toThrow(
    'Нет доступа',
  );
  expect(await service.admins(10, first)).toEqual(['10']);
  expect(await service.canManage(10, second)).toBe(false);
});

it('keeps the last organisation admin during concurrent removals and never promotes to app-admin', async () => {
  const { service, first } = await clubs();

  await service.setAdmin(10, first, 11, true);

  const results = await Promise.allSettled([
    service.setAdmin(1, first, 10, false),
    service.setAdmin(1, first, 11, false),
  ]);

  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  expect(await service.admins(1, first)).toHaveLength(1);
  expect((await pool.query('SELECT user_id FROM app_admins')).rows).toEqual([{ user_id: '1' }]);
});

it('routes two topics in one chat independently, supports multiple purposes, and rejects binding takeover', async () => {
  const { service, first, second } = await clubs();

  await service.bind(10, first, -1001, 5, 'Players', ['registrations', 'announcements'], false);
  await service.bind(20, second, -1001, 6, 'Other club', ['registrations'], false);
  await service.bind(10, first, -1002, 0, 'Private admins', ['admin', 'notifications'], true);
  expect((await service.resolve(-1001, 5))?.organisation_id).toBe(first);
  expect((await service.resolve(-1001, 6))?.organisation_id).toBe(second);
  expect(await service.resolve(-1001, 0)).toBeNull();
  expect(await service.destinations(10, first)).toHaveLength(2);
  await expect(
    service.bind(20, second, -1001, 5, 'Takeover', ['registrations'], false),
  ).rejects.toThrow('другой организации');
  await expect(
    service.bind(10, first, -1003, 0, 'Public alerts', ['notifications'], false),
  ).rejects.toThrow('приватного');
  const other = await service.destinations(20, second);

  await expect(service.unbind(10, first, other[0].id)).rejects.toThrow('не найдено');
  expect(await service.destinations(20, second)).toHaveLength(1);
  await service.bind(10, first, -1001, 5, 'Renamed', ['registrations'], false);
  expect((await service.resolve(-1001, 5))?.name).toBe('Renamed');
  const removable = (await service.destinations(10, first)).find((d) => d.chat_id === '-1002')!;

  await service.unbind(10, first, removable.id);
  expect(await service.resolve(-1002, 0)).toBeNull();
});

it('scopes events by organisation, chat, topic, and source message even when message IDs collide', async () => {
  const { service, first, second } = await clubs();

  await service.bind(10, first, -1001, 5, 'A', ['registrations'], false);
  await service.bind(20, second, -1002, 6, 'B', ['registrations'], false);
  const a = { organisationId: first, chatId: -1001, topicId: 5 };
  const b = { organisationId: second, chatId: -1002, topicId: 6 };

  const { rows } = await pool.query(
    `INSERT INTO events (description, max_attendees, organisation_id, chat_id, topic_id, message_id)
    VALUES ('A event', 12, $1, -1001, 5, 77), ('B event', 12, $2, -1002, 6, 77) RETURNING id`,
    [first, second],
  );

  expect((await getEventByMessageId(77, a))?.rows[0].description).toBe('A event');
  expect((await getEventByMessageId(77, b))?.rows[0].description).toBe('B event');
  expect((await getEventById(rows[0].id, b, 77))?.rows).toEqual([]);
  expect((await getEventById(rows[0].id, { ...a, topicId: 6 }, 77))?.rows).toEqual([]);
  expect((await getEventById(rows[0].id, a, 78))?.rows).toEqual([]);
  expect((await getEventById(rows[0].id, a, 77))?.rows).toHaveLength(1);
  await expect(
    updateEventDescription(rows[0].id, 'Wrong organisation', { ...b, actorId: 20 }, 77),
  ).rejects.toThrow();
  expect((await getEventById(rows[0].id, a, 77))?.rows[0].description).toBe('A event');
  await updateEventDescription(rows[0].id, 'Updated A', { ...a, actorId: 10 }, 77);
  expect((await getEventById(rows[0].id, a, 77))?.rows[0].description).toBe('Updated A');
  const bound = (await service.destinations(10, first))[0];

  await expect(service.unbind(10, first, bound.id)).rejects.toThrow('используется');
  await expect(
    pool.query(
      `INSERT INTO events (description, max_attendees, organisation_id, chat_id, topic_id)
    VALUES ('Crossed scope', 12, $1, -1002, 6)`,
      [first],
    ),
  ).rejects.toMatchObject({ code: '23503' });
});

it('applies the baseline once and verifies it without mutating schema on startup', async () => {
  await expect(assertMigrationsCurrent(pool)).rejects.toThrow('migrate');
  expect(await applyMigrations(pool)).toEqual([
    '001_legacy_schema.sql',
    '002_organisations.sql',
    '003_attendance_history.sql',
    '004_event_drafts.sql',
    '005_publications.sql',
    '006_notifications.sql',
    '007_event_discovery.sql',
    '008_private_administration.sql',
    '009_menu_panel.sql',
    '010_message_pins.sql',
    '011_menu_navigation.sql',
    '012_group_administration.sql',
    '013_player_profiles.sql',
    '014_ai_attendance.sql',
    '015_ai_broadcasts.sql',
    '016_ai_profiles.sql',
    '017_default_venue.sql',
  ]);
  expect(await applyMigrations(pool)).toEqual([]);
  await expect(assertMigrationsCurrent(pool)).resolves.toBeUndefined();
  expect((await pool.query('SELECT count(*) FROM schema_migrations')).rows[0].count).toBe('17');
});

it('requires explicit production migration approval and checks readiness before release', async () => {
  const env = {
    ...process.env,
    NODE_ENV: 'development',
    DATABASE_URL: '',
    PGHOST: '127.0.0.1',
    PGPORT: String(port),
    PGUSER: 'soulful_test',
    PGPASSWORD: 'disposable-test-only',
    PGDATABASE: 'soulful_test',
    PGSSLMODE: 'disable',
    DEV_DATABASE_HOST: '127.0.0.1',
    BOT_TOKEN: '',
    ADMIN_ID: '',
    DEV_BOT_ID: '',
  };

  const production = spawnSync(process.execPath, ['build/db/migrate.js'], {
    env: { ...env, NODE_ENV: 'production' },
    encoding: 'utf8',
  });

  expect(production.status).toBe(1);
  expect(
    (await pool.query("SELECT to_regclass('events') AS table_name")).rows[0].table_name,
  ).toBeNull();
  const productionEnv = { ...env, NODE_ENV: 'production' };

  const pending = spawnSync(process.execPath, ['build/db/check.js'], {
    env: productionEnv,
    encoding: 'utf8',
  });

  expect(pending.status).toBe(1);
  expect(pending.stdout).not.toContain('Database ready');

  const approved = spawnSync(process.execPath, ['build/db/migrate.js', '--production'], {
    env: productionEnv,
    encoding: 'utf8',
  });

  expect(approved.status).toBe(0);
  expect(approved.stdout).toContain('001_legacy_schema.sql');

  const ready = spawnSync(process.execPath, ['build/db/check.js'], {
    env: productionEnv,
    encoding: 'utf8',
  });

  expect(ready.status).toBe(0);
  expect(ready.stdout).toContain('Database ready');

  const first = spawnSync(process.execPath, ['build/db/migrate.js'], { env, encoding: 'utf8' });

  expect(first.status).toBe(0);
  expect(first.stdout).toContain('current');
  const replay = spawnSync(process.execPath, ['build/db/migrate.js'], { env, encoding: 'utf8' });

  expect(replay.status).toBe(0);
  expect(replay.stdout).toContain('current');
});

it('preserves legacy IDs, data, sequences, and adds the previously optional guest column', async () => {
  await pool.query(`CREATE TABLE events (id SERIAL PRIMARY KEY, description TEXT NOT NULL,
    max_attendees INTEGER NOT NULL, message_id BIGINT, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE attendees (id SERIAL PRIMARY KEY, event_id BIGINT NOT NULL REFERENCES events(id),
    user_id BIGINT, name TEXT NOT NULL);
    CREATE TABLE admins (id SERIAL PRIMARY KEY, user_id BIGINT NOT NULL UNIQUE);
    INSERT INTO events (description, max_attendees, message_id) VALUES ('Legacy evening', 14, 987);
    INSERT INTO attendees (event_id, user_id, name) VALUES (1, 123, 'Legacy player');
    INSERT INTO admins (user_id) VALUES (123);`);
  await applyMigrations(pool);
  expect((await pool.query('SELECT id, description, message_id FROM events')).rows).toEqual([
    { id: 1, description: 'Legacy evening', message_id: '987' },
  ]);
  expect((await pool.query('SELECT name, guest_of_user_id FROM attendees')).rows).toEqual([
    { name: 'Legacy player', guest_of_user_id: null },
  ]);
  expect(
    (
      await pool.query(
        "INSERT INTO events (description, max_attendees) VALUES ('Next', 12) RETURNING id",
      )
    ).rows[0].id,
  ).toBe(2);
  expect((await pool.query('SELECT user_id FROM admins')).rows[0].user_id).toBe('123');
  expect((await pool.query('SELECT count(*) FROM organisation_admins')).rows[0].count).toBe('0');
  expect((await pool.query('SELECT count(*) FROM app_admins')).rows[0].count).toBe('0');
});

it('enforces existing foreign keys, required fields, and unique admin IDs', async () => {
  await applyMigrations(pool);
  await expect(
    pool.query("INSERT INTO attendees (event_id, name) VALUES (999, 'Orphan')"),
  ).rejects.toMatchObject({ code: '23503' });
  await expect(pool.query('INSERT INTO events (max_attendees) VALUES (12)')).rejects.toMatchObject({
    code: '23502',
  });
  await pool.query('INSERT INTO admins (user_id) VALUES (123)');
  await expect(pool.query('INSERT INTO admins (user_id) VALUES (123)')).rejects.toMatchObject({
    code: '23505',
  });
});

it('serialises concurrent migration runners', async () => {
  const results = await Promise.all([applyMigrations(pool), applyMigrations(pool)]);

  expect(results.flat()).toEqual([
    '001_legacy_schema.sql',
    '002_organisations.sql',
    '003_attendance_history.sql',
    '004_event_drafts.sql',
    '005_publications.sql',
    '006_notifications.sql',
    '007_event_discovery.sql',
    '008_private_administration.sql',
    '009_menu_panel.sql',
    '010_message_pins.sql',
    '011_menu_navigation.sql',
    '012_group_administration.sql',
    '013_player_profiles.sql',
    '014_ai_attendance.sql',
    '015_ai_broadcasts.sql',
    '016_ai_profiles.sql',
    '017_default_venue.sql',
  ]);
});

it('rolls back schema and migration records when a pending migration fails', async () => {
  await writeFile(join(directory, '001_good.sql'), 'CREATE TABLE partial_change (id INTEGER);');
  await writeFile(join(directory, '002_bad.sql'), 'SELECT missing_column FROM partial_change;');
  await expect(applyMigrations(pool, directory)).rejects.toThrow();
  expect(
    (
      await pool.query(
        "SELECT to_regclass('partial_change') AS table_name, to_regclass('schema_migrations') AS ledger",
      )
    ).rows[0],
  ).toEqual({ table_name: null, ledger: null });
});

it('rejects edited or missing applied migrations', async () => {
  const isolated = await mkdtemp(join(tmpdir(), 'soulful-history-'));

  try {
    const file = join(isolated, '001_example.sql');

    await writeFile(file, 'CREATE TABLE example (id INTEGER);');
    await applyMigrations(pool, isolated);
    await writeFile(file, 'CREATE TABLE example (id TEXT);');
    await expect(applyMigrations(pool, isolated)).rejects.toThrow('history');
    await expect(assertMigrationsCurrent(pool, isolated)).rejects.toThrow('history');
    await rm(file);
    await expect(applyMigrations(pool, isolated)).rejects.toThrow('history');
  } finally {
    await rm(isolated, { recursive: true, force: true });
  }
});

it('detects a pending migration before bot startup', async () => {
  await applyMigrations(pool);
  const isolated = await mkdtemp(join(tmpdir(), 'soulful-pending-'));

  try {
    await writeFile(
      join(isolated, '001_legacy_schema.sql'),
      await readFile('migrations/001_legacy_schema.sql'),
    );
    await writeFile(
      join(isolated, '002_organisations.sql'),
      await readFile('migrations/002_organisations.sql'),
    );
    await writeFile(
      join(isolated, '003_attendance_history.sql'),
      await readFile('migrations/003_attendance_history.sql'),
    );
    await writeFile(
      join(isolated, '004_event_drafts.sql'),
      await readFile('migrations/004_event_drafts.sql'),
    );
    await writeFile(
      join(isolated, '005_publications.sql'),
      await readFile('migrations/005_publications.sql'),
    );
    await writeFile(
      join(isolated, '006_notifications.sql'),
      await readFile('migrations/006_notifications.sql'),
    );
    await writeFile(
      join(isolated, '007_event_discovery.sql'),
      await readFile('migrations/007_event_discovery.sql'),
    );
    await writeFile(
      join(isolated, '008_private_administration.sql'),
      await readFile('migrations/008_private_administration.sql'),
    );
    await writeFile(
      join(isolated, '009_menu_panel.sql'),
      await readFile('migrations/009_menu_panel.sql'),
    );
    await writeFile(
      join(isolated, '010_message_pins.sql'),
      await readFile('migrations/010_message_pins.sql'),
    );
    await copyFile('migrations/011_menu_navigation.sql', join(isolated, '011_menu_navigation.sql'));
    await copyFile(
      'migrations/012_group_administration.sql',
      join(isolated, '012_group_administration.sql'),
    );
    await copyFile('migrations/013_player_profiles.sql', join(isolated, '013_player_profiles.sql'));
    await copyFile('migrations/014_ai_attendance.sql', join(isolated, '014_ai_attendance.sql'));
    await copyFile('migrations/015_ai_broadcasts.sql', join(isolated, '015_ai_broadcasts.sql'));
    await copyFile('migrations/016_ai_profiles.sql', join(isolated, '016_ai_profiles.sql'));
    await copyFile('migrations/017_default_venue.sql', join(isolated, '017_default_venue.sql'));
    await writeFile(join(isolated, '018_next.sql'), 'CREATE TABLE next_step (id INTEGER);');
    await expect(assertMigrationsCurrent(pool, isolated)).rejects.toThrow('pending');
    expect(
      (await pool.query("SELECT to_regclass('next_step') AS table_name")).rows[0].table_name,
    ).toBeNull();
  } finally {
    await rm(isolated, { recursive: true, force: true });
  }
});

it('can validate current migrations in a read-only transaction', async () => {
  await applyMigrations(pool);
  const client = await pool.connect();

  try {
    await client.query('BEGIN READ ONLY');
    await assertMigrationsCurrent(client);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
});

it('restores a custom-format backup with data, constraints, sequences, and migration history', async () => {
  await applyMigrations(pool);
  await pool.query(`INSERT INTO events (description, max_attendees, message_id) VALUES ('Игровой вечер', 14, 987);
    INSERT INTO attendees (event_id, user_id, name) VALUES (1, 123, 'Alina');
    INSERT INTO attendees (event_id, name, guest_of_user_id) VALUES (1, 'Guest', 123);
    INSERT INTO admins (user_id) VALUES (123);`);
  const organisations = new OrganisationService(pool);

  await organisations.bootstrapAppAdmin(123);

  const org = await organisations.create(
    123,
    'Backup club',
    123,
    '22222222-2222-4222-8222-222222222222',
  );

  await organisations.bind(123, org, -1009, 0, 'Players', ['registrations', 'admin'], false);
  await pool.query('UPDATE events SET organisation_id = $1, chat_id = -1009 WHERE id = 1', [org]);

  const request: AttendanceRequest = {
    organisationId: org,
    eventId: 1,
    actorId: 123,
    actorName: 'Alina',
    actorUsername: 'synthetic',
    requestKey: 'backup-guest',
    source: { chatId: -1009, topicId: 0, messageId: 987 },
    action: { kind: 'add_guest', name: 'Alina' },
  };

  await new AttendanceService(pool).change(request);
  const drafts = new EventDraftService(pool);
  const actor = { organisationId: org, actorId: 123, chatId: -1009, topicId: 0 };

  const settings = await drafts.prepare(actor, 'defaults', {
    startTime: '17:00',
    endTime: '22:00',
    price: 20,
    currency: 'CAD',
    payment: 'Synthetic backup payment',
    min: 2,
    max: 20,
  });

  await drafts.confirm(actor, settings.id);

  const venue = await drafts.prepare(actor, 'venue', {
    name: 'Backup venue',
    aliases: [],
    address: '1 Test',
    parking: '',
    contact: '',
    defaults: {},
  });

  await drafts.confirm(actor, venue.id);

  const pending = await drafts.prepare(actor, 'event', {
    venue: 'Backup venue',
    date: '2099-10-04',
  });

  await new EventDiscoveryService(pool).saveCard(actor, 555, null, pending.id);
  const sessions = new AdminSessionService(pool);

  await sessions.remember(123, 'Alina', 'synthetic');
  const selected = await sessions.change(await sessions.load(123, 123), { organisationId: org });

  const panelSession = await sessions.change(selected, {
    form: { kind: 'event', field: 'date', values: { venue: 'Backup venue' }, returnTo: 'home' },
    eventList: { past: true, page: 2, search: 'Backup venue' },
    newForm: true,
  });

  await sessions.rememberPanel(panelSession, 556);

  await pool.query(
    `INSERT INTO event_publications (organisation_id, event_id, destination_id, destination_name, chat_id, topic_id, kind, body, state, message_id) SELECT $1, 1, id, name, chat_id, topic_id, 'registration', 'Backup post', 'sent', 987 FROM destinations WHERE organisation_id=$1 AND chat_id=-1009`,
    [org],
  );

  await pool.query(`UPDATE organisations SET pin_settings='{"registration":true}' WHERE id=$1`, [
    org,
  ]);
  await pool.query(`UPDATE events SET pin_settings='{"announcement":false}' WHERE id=1`);
  await pool.query(
    `UPDATE event_publications SET pin_state='pending',pin_attempts=1,pin_error_code='telegram_429',pin_retry_at='2099-01-01' WHERE kind='registration'`,
  );

  await pool.query(
    `UPDATE organisations SET notification_settings='{"minimum_reached":{"enabled":true}}' WHERE id=$1`,
    [org],
  );
  await pool.query(
    `UPDATE events SET notification_settings='{"below_minimum":{"enabled":false}}', roster_dirty=TRUE, roster_retry_at='2099-01-01' WHERE id=1`,
  );
  await pool.query("INSERT INTO telegram_chat_limits VALUES (-1009, '2099-01-01')");

  const groupSessions = new AdminSessionService(pool);

  const groupSession = await groupSessions.change(await groupSessions.load(123, -1009), {
    newForm: true,
    form: { kind: 'event', field: 'date', values: { venue: 'Backup venue' } },
  });

  await groupSessions.rememberPanel(groupSession, 557);
  await groupSessions.rememberPrompt(groupSession, 558);

  await pool.query(
    "INSERT INTO player_profiles(user_id,nickname,input_message_id,input_expires_at) VALUES (123,'Vesper',559,CURRENT_TIMESTAMP+INTERVAL '15 minutes')",
  );

  await pool.query(
    "INSERT INTO attendance_reviews(id,organisation_id,actor_id,chat_id,topic_id,admin_source,request,message_id) VALUES ('00000000-0000-4000-8000-000000000014',$1,123,123,0,true,'Synthetic attendance question',560)",
    [org],
  );

  const { BroadcastService } = await import('../../src/features/delivery/broadcastService');

  await new BroadcastService(pool).prepare(
    { ...actor, chatId: 123, privateChat: true },
    1,
    'Synthetic broadcast',
  );

  const dump = execFileSync('docker', [
    'exec',
    container,
    'pg_dump',
    '-U',
    'soulful_test',
    '-d',
    'soulful_test',
    '--format=custom',
    '--no-acl',
  ]);

  await pool.query('CREATE DATABASE soulful_restore');

  const restored = new Pool({
    host: '127.0.0.1',
    port,
    user: 'soulful_test',
    password: 'disposable-test-only',
    database: 'soulful_restore',
    ssl: false,
  });

  try {
    const result = spawnSync(
      'docker',
      [
        'exec',
        '-i',
        container,
        'pg_restore',
        '-U',
        'soulful_test',
        '-d',
        'soulful_restore',
        '--no-owner',
        '--no-acl',
        '--exit-on-error',
        '--single-transaction',
      ],
      { input: dump },
    );

    if (result.error) {
      throw result.error;
    }

    expect(result.status).toBe(0);

    for (const table of [
      'events',
      'attendees',
      'admins',
      'schema_migrations',
      'organisations',
      'app_admins',
      'organisation_admins',
      'destinations',
      'attendance_operations',
      'attendance_history',
      'venues',
      'admin_drafts',
      'event_publications',
      'telegram_chat_limits',
      'event_cards',
      'admin_sessions',
      'known_users',
      'player_profiles',
      'attendance_reviews',
      'attendee_broadcasts',
    ]) {
      const query =
        table === 'admin_sessions'
          ? 'SELECT * FROM admin_sessions ORDER BY actor_id,chat_id,topic_id'
          : `SELECT * FROM ${table} ORDER BY 1`;

      expect((await restored.query(query)).rows).toEqual((await pool.query(query)).rows);
    }

    const { AttendanceReviewService } =
      await import('../../src/features/attendance/attendanceReviewService');

    expect(
      (
        await new AttendanceReviewService(restored).get({
          organisationId: org,
          actorId: 123,
          chatId: 123,
          topicId: 0,
          privateChat: true,
          adminSource: true,
        })
      )?.message_id,
    ).toBe('560');

    expect(await new EventDiscoveryService(restored).mapping(actor, 555, true)).toMatchObject({
      draft_id: pending.id,
      event_id: null,
    });
    expect((await new AdminSessionService(restored).load(123, 123)).panel_message_id).toBe(556);
    expect(
      await new AdminSessionService(restored).load(123, -1009, groupSession.token),
    ).toMatchObject({
      topic_id: 0,
      panel_message_id: 557,
      input_message_id: 558,
      form: { field: 'date', values: { venue: 'Backup venue' } },
    });
    expect((await new AdminSessionService(restored).load(123, 123)).event_list).toEqual({
      past: true,
      page: 2,
      search: 'Backup venue',
    });
    expect((await new AdminSessionService(restored).load(123, 123)).form?.values.venue).toBe(
      'Backup venue',
    );
    await assertMigrationsCurrent(restored);
    expect(await applyMigrations(restored)).toEqual([]);
    expect(
      (
        await restored.query(
          "INSERT INTO events (description, max_attendees) VALUES ('Next', 12) RETURNING id",
        )
      ).rows[0].id,
    ).toBe(2);
    expect((await new AttendanceService(restored).change(request)).replayed).toBe(true);
    expect((await new EventDraftService(restored).confirm(actor, pending.id)).eventId).toBe(3);
    expect(
      (
        await restored.query(
          "INSERT INTO attendees (event_id, name) VALUES (1, 'Next player') RETURNING id",
        )
      ).rows[0].id,
    ).toBe(4);
    expect(
      (await restored.query('INSERT INTO admins (user_id) VALUES (456) RETURNING id')).rows[0].id,
    ).toBe(2);
    await expect(
      restored.query("INSERT INTO attendees (event_id, name) VALUES (999, 'Orphan')"),
    ).rejects.toMatchObject({ code: '23503' });
    await expect(restored.query('INSERT INTO admins (user_id) VALUES (123)')).rejects.toMatchObject(
      { code: '23505' },
    );
  } finally {
    await restored.end();
    await pool.query('DROP DATABASE soulful_restore');
  }
});

it('refuses dirty legacy attendee identities without deleting data or recording migration 003', async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  const old = await mkdtemp(join(tmpdir(), 'soulful-legacy-'));

  try {
    for (const name of ['001_legacy_schema.sql', '002_organisations.sql']) {
      await writeFile(join(old, name), await readFile(`migrations/${name}`));
    }

    await applyMigrations(pool, old);
    await pool.query(`INSERT INTO events (description, max_attendees) VALUES ('Legacy', 12);
      INSERT INTO attendees (event_id, user_id, name) VALUES (1, 123, 'Original'), (1, 123, 'Duplicate');`);
    await expect(applyMigrations(pool)).rejects.toMatchObject({ code: '23505' });
    expect((await pool.query('SELECT count(*) FROM attendees')).rows[0].count).toBe('2');
    expect((await pool.query('SELECT count(*) FROM schema_migrations')).rows[0].count).toBe('2');
  } finally {
    await rm(old, { recursive: true, force: true });
  }
});

it('expires step-6 event previews because their confirmation did not authorise publication', async () => {
  const isolated = await mkdtemp(join(tmpdir(), 'soulful-publication-upgrade-'));

  try {
    for (const name of [
      '001_legacy_schema.sql',
      '002_organisations.sql',
      '003_attendance_history.sql',
      '004_event_drafts.sql',
    ]) {
      await writeFile(join(isolated, name), await readFile(join('migrations', name)));
    }

    await applyMigrations(pool, isolated);
    await pool.query("INSERT INTO organisations (name) VALUES ('Upgrade test')");
    await pool.query(`INSERT INTO admin_drafts (id, organisation_id, actor_id, source_chat_id, source_topic_id, settings_revision, kind, payload)
      VALUES ('00000000-0000-4000-8000-000000000001', 1, 10, -1001, 0, 0, 'event', '{}')`);
    expect(await applyMigrations(pool)).toEqual([
      '005_publications.sql',
      '006_notifications.sql',
      '007_event_discovery.sql',
      '008_private_administration.sql',
      '009_menu_panel.sql',
      '010_message_pins.sql',
      '011_menu_navigation.sql',
      '012_group_administration.sql',
      '013_player_profiles.sql',
      '014_ai_attendance.sql',
      '015_ai_broadcasts.sql',
      '016_ai_profiles.sql',
      '017_default_venue.sql',
    ]);
    expect(
      (await pool.query('SELECT expires_at <= CURRENT_TIMESTAMP AS expired FROM admin_drafts'))
        .rows[0].expired,
    ).toBe(true);
    expect((await pool.query('SELECT count(*) FROM event_publications')).rows[0].count).toBe('0');
  } finally {
    await rm(isolated, { recursive: true, force: true });
  }
});
