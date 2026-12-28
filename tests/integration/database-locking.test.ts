import { Pool } from 'pg';
import { GrammyError, type Api } from 'grammy';
import { applyMigrations } from '../../src/db/migrations';
import { OrganisationService } from '../../src/features/organisations/organisationService';
import { AttendanceService } from '../../src/features/attendance/attendanceService';
import { PlayerProfileService } from '../../src/features/profiles/playerProfileService';
import { DeliveryWorker } from '../../src/features/delivery/deliveryWorker';
import { handleRegistrationEditError } from '../../src/utils/telegramMessage';
import type { BotContext } from '../../src/types/index';

jest.mock('../../src/db/db', () => ({
  getDbClient: () => pool.connect(),
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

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
});

const organisations = new OrganisationService(pool);
const attendance = new AttendanceService(pool);
const profiles = new PlayerProfileService(pool);

let orgId = 0;
let eventId = 0;

async function wait(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

beforeEach(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await applyMigrations(pool);
  await organisations.bootstrapAppAdmin(1);
  orgId = await organisations.create(1, 'Test club', 10);
  await organisations.bind(10, orgId, -1001, 5, 'Players', ['registrations'], false);
  await pool.query(
    `INSERT INTO known_users(user_id, display_name, username) VALUES (100, 'Telegram Name', 'player')`,
  );

  eventId = (
    await pool.query<{ id: number }>(
      `INSERT INTO events (organisation_id, chat_id, topic_id, message_id, description, max_attendees, starts_at, ends_at)
       VALUES ($1, -1001, 5, 77, 'Evening', 8, CURRENT_TIMESTAMP + INTERVAL '1 day', CURRENT_TIMESTAMP + INTERVAL '1 day 4 hours')
       RETURNING id`,
      [orgId],
    )
  ).rows[0].id;
});

afterAll(async () => {
  await pool.end();
});

it('waits for the event lock before renaming upcoming attendees', async () => {
  await attendance.change({
    organisationId: orgId,
    eventId,
    actorId: 100,
    source: { chatId: -1001, topicId: 5, messageId: 77 },
    requestKey: 'lock-signup',
    action: { kind: 'register', name: 'Telegram Name' },
  });

  const holder = await pool.connect();
  let finished = false;

  try {
    await holder.query('BEGIN');
    await holder.query('SELECT id FROM events WHERE id=$1 FOR UPDATE', [eventId]);

    const saving = profiles.save(100, 'Locked Nick').then(() => {
      finished = true;
    });

    await wait(250);
    expect(finished).toBe(false);
    expect(
      (await pool.query('SELECT name FROM attendees WHERE event_id=$1 AND user_id=100', [eventId]))
        .rows[0].name,
    ).toBe('Telegram Name');

    await holder.query('COMMIT');
    await saving;
  } finally {
    holder.release();
  }

  expect(finished).toBe(true);
  expect(
    (await pool.query('SELECT name FROM attendees WHERE event_id=$1 AND user_id=100', [eventId]))
      .rows[0].name,
  ).toBe('Locked Nick');
});

it('does not rename or revive an event cancelled while the nickname save waits for the lock', async () => {
  await attendance.change({
    organisationId: orgId,
    eventId,
    actorId: 100,
    source: { chatId: -1001, topicId: 5, messageId: 77 },
    requestKey: 'cancel-signup',
    action: { kind: 'register', name: 'Telegram Name' },
  });
  await pool.query('UPDATE events SET roster_dirty=FALSE, revision=4 WHERE id=$1', [eventId]);

  const holder = await pool.connect();

  try {
    await holder.query('BEGIN');
    await holder.query('SELECT id FROM events WHERE id=$1 FOR UPDATE', [eventId]);

    const saving = profiles.save(100, 'After Cancel');

    await wait(250);
    await holder.query(
      `UPDATE events SET snapshot = COALESCE(snapshot, '{}'::jsonb) || '{"cancelled": true}'::jsonb WHERE id=$1`,
      [eventId],
    );
    await holder.query('COMMIT');
    await saving;
  } finally {
    holder.release();
  }

  expect(
    (
      await pool.query<{ name: string; revision: number; roster_dirty: boolean }>(
        `SELECT a.name, e.revision, e.roster_dirty
         FROM attendees a JOIN events e ON e.id = a.event_id
         WHERE e.id=$1 AND a.user_id=100`,
        [eventId],
      )
    ).rows[0],
  ).toEqual({ name: 'Telegram Name', revision: 4, roster_dirty: false });
});

it('re-reads the locked ended roster and skips cancelled or already closed posts', async () => {
  await pool.query(
    `UPDATE events
     SET starts_at = CURRENT_TIMESTAMP - INTERVAL '5 hours',
         ends_at = CURRENT_TIMESTAMP - INTERVAL '1 hour',
         roster_dirty = TRUE
     WHERE id=$1`,
    [eventId],
  );
  await pool.query(
    `INSERT INTO attendees(event_id, user_id, name) VALUES ($1, 100, 'First Player')`,
    [eventId],
  );

  const holder = await pool.connect();
  const edited: string[] = [];

  const editMessageText = jest.fn(async (_chatId, _messageId, text) => {
    edited.push(String(text));

    return true as never;
  });

  const worker = new DeliveryWorker(pool, {
    sendMessage: jest.fn(),
    editMessageText,
    getChatMember: jest.fn(),
    getChat: jest.fn(),
  } as unknown as Pick<Api, 'sendMessage' | 'editMessageText' | 'getChatMember' | 'getChat'>);

  try {
    await holder.query('BEGIN');
    await holder.query('SELECT id FROM events WHERE id=$1 FOR UPDATE', [eventId]);
    await holder.query(
      `INSERT INTO attendees(event_id, user_id, name) VALUES ($1, 101, 'Late Player')`,
      [eventId],
    );

    worker.wake();
    await wait(250);
    expect(editMessageText).not.toHaveBeenCalled();

    await holder.query('COMMIT');
    await wait(250);
    await worker.stop();
  } finally {
    holder.release();
  }

  expect(edited[0]).toContain('First Player');
  expect(edited[0]).toContain('Late Player');
  expect(
    (
      await pool.query<{ closed: boolean; roster_dirty: boolean }>(
        `SELECT COALESCE((snapshot->>'buttons_closed')::boolean, false) AS closed, roster_dirty
         FROM events WHERE id=$1`,
        [eventId],
      )
    ).rows[0],
  ).toEqual({ closed: true, roster_dirty: false });
});

it('skips an ended cancelled event and leaves a markup-only close dirty', async () => {
  await pool.query(
    `UPDATE events
     SET starts_at = CURRENT_TIMESTAMP - INTERVAL '5 hours',
         ends_at = CURRENT_TIMESTAMP - INTERVAL '1 hour',
         snapshot = '{"cancelled": true}'::jsonb,
         roster_dirty = FALSE
     WHERE id=$1`,
    [eventId],
  );

  const cancelledEdit = jest.fn();

  const cancelledWorker = new DeliveryWorker(pool, {
    sendMessage: jest.fn(),
    editMessageText: cancelledEdit,
    getChatMember: jest.fn(),
    getChat: jest.fn(),
  } as unknown as Pick<Api, 'sendMessage' | 'editMessageText' | 'getChatMember' | 'getChat'>);

  cancelledWorker.wake();
  await wait(250);
  await cancelledWorker.stop();

  expect(cancelledEdit).not.toHaveBeenCalled();
  expect(
    (
      await pool.query<{ closed: boolean; cancelled: boolean }>(
        `SELECT COALESCE((snapshot->>'buttons_closed')::boolean, false) AS closed,
                COALESCE((snapshot->>'cancelled')::boolean, false) AS cancelled
         FROM events WHERE id=$1`,
        [eventId],
      )
    ).rows[0],
  ).toEqual({ closed: false, cancelled: true });

  await pool.query(`UPDATE events SET snapshot = '{}'::jsonb, roster_dirty = TRUE WHERE id=$1`, [
    eventId,
  ]);

  const markup = jest.fn().mockResolvedValue(true);

  const markupWorker = new DeliveryWorker(pool, {
    sendMessage: jest.fn(),
    editMessageReplyMarkup: markup,
    getChatMember: jest.fn(),
    getChat: jest.fn(),
  } as unknown as Pick<Api, 'sendMessage' | 'editMessageText' | 'getChatMember' | 'getChat'>);

  markupWorker.wake();
  await wait(250);
  await markupWorker.stop();

  expect(markup).toHaveBeenCalled();
  expect(
    (
      await pool.query<{ closed: boolean; roster_dirty: boolean }>(
        `SELECT COALESCE((snapshot->>'buttons_closed')::boolean, false) AS closed, roster_dirty
         FROM events WHERE id=$1`,
        [eventId],
      )
    ).rows[0],
  ).toEqual({ closed: true, roster_dirty: true });
});

it('marks a missing registration deleted only while the message id still matches', async () => {
  const missing = new GrammyError(
    'test',
    { ok: false, error_code: 400, description: 'Bad Request: message to edit not found' },
    'editMessageText',
    {},
  );

  const ctx = {
    destination: {
      id: 1,
      organisation_id: orgId,
      chat_id: '-1001',
      topic_id: 5,
      name: 'Players',
      purposes: ['registrations'],
      is_private: false,
    },
  } as BotContext;

  expect(await handleRegistrationEditError(ctx, eventId, -1001, 77, missing)).toBe(true);
  expect(
    (await pool.query('SELECT registration_deleted FROM events WHERE id=$1', [eventId])).rows[0]
      .registration_deleted,
  ).toBe(true);

  await pool.query('UPDATE events SET registration_deleted=FALSE, message_id=88 WHERE id=$1', [
    eventId,
  ]);
  expect(await handleRegistrationEditError(ctx, eventId, -1001, 77, missing)).toBe(true);
  expect(
    (await pool.query('SELECT registration_deleted FROM events WHERE id=$1', [eventId])).rows[0]
      .registration_deleted,
  ).toBe(false);
});
