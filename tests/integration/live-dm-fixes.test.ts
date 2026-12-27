import { Pool } from 'pg';
import { applyMigrations } from '../../src/db/migrations';
import { OrganisationService } from '../../src/features/organisations/organisationService';
import { AttendanceService } from '../../src/features/attendance/attendanceService';
import { PlayerProfileService } from '../../src/features/profiles/playerProfileService';

jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('node-fetch', () => () => {
  throw new Error('Integration tests must not contact Telegram');
});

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

jest.setTimeout(30000);

describe('Multi-guest self-add, self+guests register, multi-guest self-remove & capacity boundaries (PostgreSQL)', () => {
  const organisations = new OrganisationService(pool);
  const attendance = new AttendanceService(pool);
  const profiles = new PlayerProfileService(pool);

  const actorId = 462255780;
  let orgId = 0;
  let eventId = 0;

  async function createEvent(messageId: number, maxAttendees = 25): Promise<number> {
    const inserted = await pool.query<{ id: number }>(
      `INSERT INTO events
        (organisation_id, chat_id, topic_id, message_id, description, max_attendees, starts_at, ends_at, snapshot, roster_dirty)
       VALUES ($1, -100777, 0, $2, 'Игровой вечер', $3, '2026-12-28T22:00:00Z'::timestamptz, '2026-12-29T03:00:00Z'::timestamptz, $4::jsonb, FALSE)
       RETURNING id`,
      [
        orgId,
        messageId,
        maxAttendees,
        JSON.stringify({ snapshot: { venue: { name: '50 High Park Ave' } } }),
      ],
    );

    return inserted.rows[0].id;
  }

  beforeAll(async () => {
    await applyMigrations(pool);
  });

  beforeEach(async () => {
    await pool.query(
      'TRUNCATE organisations, app_admins, player_profiles, known_users RESTART IDENTITY CASCADE',
    );
    await pool.query('INSERT INTO app_admins (user_id) VALUES ($1)', [actorId]);

    orgId = await organisations.create(actorId, 'Soulful Mafclub', actorId);
    await pool.query(
      `INSERT INTO destinations(organisation_id, name, chat_id, topic_id, purposes, is_private)
       VALUES ($1, 'Main Chat', -100777, 0, ARRAY['registrations','announcements','notifications','admin'], true)`,
      [orgId],
    );

    eventId = await createEvent(133, 25);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('registers self + 5 guests atomically in one transaction with nickname propagation', async () => {
    await profiles.save(actorId, 'Vesper', 'George');

    const result = await attendance.change({
      organisationId: orgId,
      eventId,
      actorId,
      actorName: 'George',
      requestKey: 'reg-self-plus-5',
      source: { chatId: -100777, topicId: 0, messageId: 133 },
      action: { kind: 'register', name: 'George', guests: 5 },
    });

    expect(result).toMatchObject({
      status: 'changed',
      before: 0,
      after: 6,
      maxAttendees: 25,
      replayed: false,
    });
    expect(result.alreadyRegisteredHost).toBeUndefined();

    const rows = (
      await pool.query<{
        user_id: string | null;
        guest_of_user_id: string | null;
        name: string;
      }>('SELECT user_id, guest_of_user_id, name FROM attendees WHERE event_id=$1 ORDER BY id', [
        eventId,
      ])
    ).rows;

    expect(rows).toHaveLength(6);
    expect(rows[0]).toEqual({ user_id: String(actorId), guest_of_user_id: null, name: 'Vesper' });
    expect(rows.slice(1)).toEqual(
      Array.from({ length: 5 }, () => ({
        user_id: null,
        guest_of_user_id: String(actorId),
        name: 'Vesper (+1)',
      })),
    );
  });

  it('gracefully adds guests when an already-registered user asks to register self + 5 guests', async () => {
    await attendance.change({
      organisationId: orgId,
      eventId,
      actorId,
      actorName: 'George',
      requestKey: 'reg-only',
      source: { chatId: -100777, topicId: 0, messageId: 133 },
      action: { kind: 'register', name: 'George' },
    });

    const result = await attendance.change({
      organisationId: orgId,
      eventId,
      actorId,
      actorName: 'George',
      requestKey: 'reg-again-plus-5',
      source: { chatId: -100777, topicId: 0, messageId: 133 },
      action: { kind: 'register', name: 'George', guests: 5 },
    });

    expect(result).toMatchObject({
      status: 'changed',
      before: 1,
      after: 6,
      maxAttendees: 25,
      alreadyRegisteredHost: true,
    });

    const count = await pool.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM attendees WHERE event_id=$1',
      [eventId],
    );

    expect(Number(count.rows[0].count)).toBe(6);
  });

  it('adds 10 self-guests then 5 more, enforces capacity atomically, and removes 3 self-guests', async () => {
    // Attempt add_guest before registering -> not_registered, 0 rows inserted.
    const unreg = await attendance.change({
      organisationId: orgId,
      eventId,
      actorId,
      actorName: 'George',
      requestKey: 'add-10-unregistered',
      source: { chatId: -100777, topicId: 0, messageId: 133 },
      action: { kind: 'add_guest', name: 'George', guests: 10 },
    });

    expect(unreg).toMatchObject({ status: 'not_registered', before: 0, after: 0 });

    // Register self (1/25).
    await attendance.change({
      organisationId: orgId,
      eventId,
      actorId,
      actorName: 'George',
      requestKey: 'reg-self',
      source: { chatId: -100777, topicId: 0, messageId: 133 },
      action: { kind: 'register', name: 'George' },
    });

    // Add 10 guests -> 11/25 (never just 2/25!).
    const add10 = await attendance.change({
      organisationId: orgId,
      eventId,
      actorId,
      actorName: 'George',
      requestKey: 'add-10',
      source: { chatId: -100777, topicId: 0, messageId: 133 },
      action: { kind: 'add_guest', name: 'George', guests: 10 },
    });

    expect(add10).toMatchObject({ status: 'changed', before: 1, after: 11, maxAttendees: 25 });

    // Add 5 more guests -> 16/25.
    const add5 = await attendance.change({
      organisationId: orgId,
      eventId,
      actorId,
      actorName: 'George',
      requestKey: 'add-5',
      source: { chatId: -100777, topicId: 0, messageId: 133 },
      action: { kind: 'add_guest', name: 'George', guests: 5 },
    });

    expect(add5).toMatchObject({ status: 'changed', before: 11, after: 16, maxAttendees: 25 });

    // Exceed capacity: 16 + 10 > 25 -> full, 0 rows inserted (never silently adds 1!).
    const overflow = await attendance.change({
      organisationId: orgId,
      eventId,
      actorId,
      actorName: 'George',
      requestKey: 'add-10-overflow',
      source: { chatId: -100777, topicId: 0, messageId: 133 },
      action: { kind: 'add_guest', name: 'George', guests: 10 },
    });

    expect(overflow).toMatchObject({ status: 'full', before: 16, after: 16, maxAttendees: 25 });

    // Exact capacity fit: 16 + 9 === 25 -> changed, reaches 25/25.
    const exactFit = await attendance.change({
      organisationId: orgId,
      eventId,
      actorId,
      actorName: 'George',
      requestKey: 'add-9-exact',
      source: { chatId: -100777, topicId: 0, messageId: 133 },
      action: { kind: 'add_guest', name: 'George', guests: 9 },
    });

    expect(exactFit).toMatchObject({ status: 'changed', before: 16, after: 25, maxAttendees: 25 });

    // Remove 3 own guests -> 22/25.
    const remove3 = await attendance.change({
      organisationId: orgId,
      eventId,
      actorId,
      actorName: 'George',
      requestKey: 'remove-3',
      source: { chatId: -100777, topicId: 0, messageId: 133 },
      action: { kind: 'remove_guest', guests: 3 },
    });

    expect(remove3).toMatchObject({ status: 'changed', before: 25, after: 22, maxAttendees: 25 });

    // Remove remaining guests with count > owned (e.g. 30) removes all 21 guests but keeps host (1/25).
    const removeAllGuests = await attendance.change({
      organisationId: orgId,
      eventId,
      actorId,
      actorName: 'George',
      requestKey: 'remove-30',
      source: { chatId: -100777, topicId: 0, messageId: 133 },
      action: { kind: 'remove_guest', guests: 30 },
    });

    expect(removeAllGuests).toMatchObject({
      status: 'changed',
      before: 22,
      after: 1,
      maxAttendees: 25,
    });

    const remaining = (
      await pool.query<{ user_id: string | null; guest_of_user_id: string | null; name: string }>(
        'SELECT user_id, guest_of_user_id, name FROM attendees WHERE event_id=$1',
        [eventId],
      )
    ).rows;

    expect(remaining).toEqual([
      { user_id: String(actorId), guest_of_user_id: null, name: 'George' },
    ]);
  });
});
