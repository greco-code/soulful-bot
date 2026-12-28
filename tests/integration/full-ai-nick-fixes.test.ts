import { Pool } from 'pg';
import { applyMigrations } from '../../src/db/migrations';
import { OrganisationService } from '../../src/features/organisations/organisationService';
import { EventDraftService } from '../../src/features/events/eventDraftService';
import { EventDiscoveryService } from '../../src/features/events/eventDiscoveryService';
import { AttendanceService } from '../../src/features/attendance/attendanceService';
import { PlayerProfileService } from '../../src/features/profiles/playerProfileService';
import { groupAndOrderRoster } from '../../src/features/attendance/rosterGrouping';
import { refreshRoster } from '../../src/features/delivery/rosterDelivery';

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

describe('Full-AI, unified nickname sync, manual_add_guests & bulk unregister PostgreSQL integration', () => {
  const organisations = new OrganisationService(pool);
  const drafts = new EventDraftService(pool);
  const discovery = new EventDiscoveryService(pool);
  const attendance = new AttendanceService(pool);
  const profiles = new PlayerProfileService(pool);

  const adminId = 462255780;
  let orgId = 0;
  let upcomingEvent1 = 0;
  let upcomingEvent2 = 0;
  let pastEventId = 0;
  let cancelledEventId = 0;

  async function createPublishedEvent(
    date: string,
    messageId: number,
    options?: { past?: boolean; cancelled?: boolean },
  ): Promise<number> {
    const startsAt = options?.past ? '2025-10-01T22:00:00Z' : `${date}T22:00:00Z`;
    const endsAt = options?.past ? '2025-10-02T03:00:00Z' : `${date}T23:59:00Z`;

    const inserted = await pool.query<{ id: number }>(
      `INSERT INTO events
        (organisation_id, chat_id, topic_id, message_id, description, max_attendees, starts_at, ends_at, snapshot, roster_dirty)
       VALUES ($1, -100777, 0, $2, 'Игровой вечер', 25, $3::timestamptz, $4::timestamptz, $5::jsonb, FALSE)
       RETURNING id`,
      [
        orgId,
        messageId,
        startsAt,
        endsAt,
        JSON.stringify({
          ...(options?.cancelled ? { cancelled: true } : {}),
          snapshot: { venue: { name: messageId === 107 ? '50 High Park Ave' : '90 Stadium Road' } },
        }),
      ],
    );

    return inserted.rows[0].id;
  }

  beforeAll(async () => {
    await applyMigrations(pool);
  });

  beforeEach(async () => {
    await pool.query(
      'TRUNCATE organisations, app_admins, admin_sessions, attendance_reviews, player_profiles, known_users RESTART IDENTITY CASCADE',
    );
    await pool.query('INSERT INTO app_admins(user_id) VALUES ($1)', [adminId]);
    await pool.query(
      `INSERT INTO known_users(user_id, display_name, username) VALUES ($1, 'George', 'George_vesper')`,
      [adminId],
    );

    orgId = await organisations.create(adminId, 'Soulful Mafclub', adminId);
    await pool.query(
      `INSERT INTO destinations(organisation_id, name, chat_id, topic_id, purposes, is_private)
       VALUES ($1, 'Players', -100777, 0, ARRAY['registrations','admin'], true)`,
      [orgId],
    );

    upcomingEvent1 = await createPublishedEvent('2028-12-28', 107);
    upcomingEvent2 = await createPublishedEvent('2029-01-03', 103);
    pastEventId = await createPublishedEvent('2025-10-01', 101, { past: true });
    cancelledEventId = await createPublishedEvent('2029-01-10', 109, { cancelled: true });

    // Keep drafts referenced so unused warning is avoided if needed.
    expect(drafts).toBeDefined();
  });

  afterAll(async () => {
    await pool.end();
  });

  it('syncs nickname changes and clearing across all active upcoming games & self-guests without altering past history', async () => {
    // Register George + 1 guest on upcomingEvent1, George on upcomingEvent2, and insert historical row on pastEventId.
    await attendance.change({
      organisationId: orgId,
      eventId: upcomingEvent1,
      actorId: adminId,
      requestKey: 'reg-1',
      source: { chatId: -100777, topicId: 0, messageId: 107 },
      action: { kind: 'register', name: 'George' },
    });
    await attendance.change({
      organisationId: orgId,
      eventId: upcomingEvent1,
      actorId: adminId,
      requestKey: 'guest-1',
      source: { chatId: -100777, topicId: 0, messageId: 107 },
      action: { kind: 'add_guest', name: 'George' },
    });
    await attendance.change({
      organisationId: orgId,
      eventId: upcomingEvent2,
      actorId: adminId,
      requestKey: 'reg-2',
      source: { chatId: -100777, topicId: 0, messageId: 103 },
      action: { kind: 'register', name: 'George' },
    });
    await pool.query(
      'INSERT INTO attendees(event_id, user_id, guest_of_user_id, name) VALUES ($1, $2, NULL, $3)',
      [pastEventId, adminId, 'George'],
    );
    await pool.query('UPDATE events SET roster_dirty = FALSE');

    // Change nickname George -> Vesper.
    await profiles.save(adminId, 'Vesper');

    const upcoming1Rows = (
      await pool.query<{ name: string; user_id: string | null; guest_of_user_id: string | null }>(
        'SELECT name, user_id, guest_of_user_id FROM attendees WHERE event_id = $1 ORDER BY id',
        [upcomingEvent1],
      )
    ).rows;

    const upcoming2Rows = (
      await pool.query<{ name: string }>('SELECT name FROM attendees WHERE event_id = $1', [
        upcomingEvent2,
      ])
    ).rows;

    const pastRows = (
      await pool.query<{ name: string }>('SELECT name FROM attendees WHERE event_id = $1', [
        pastEventId,
      ])
    ).rows;

    expect(upcoming1Rows.map((r) => r.name)).toEqual(['Vesper', 'Vesper (+1)']);
    expect(upcoming2Rows.map((r) => r.name)).toEqual(['Vesper']);
    expect(pastRows.map((r) => r.name)).toEqual(['George']);

    // Both upcoming events marked roster_dirty = TRUE and returned by affectedUpcomingPosts.
    const dirty = (
      await pool.query<{ id: number; roster_dirty: boolean; revision: number }>(
        'SELECT id, roster_dirty, revision FROM events WHERE id = ANY($1::INTEGER[]) ORDER BY id',
        [[upcomingEvent1, upcomingEvent2, pastEventId]],
      )
    ).rows;

    expect(dirty).toEqual([
      { id: upcomingEvent1, roster_dirty: true, revision: 1 },
      { id: upcomingEvent2, roster_dirty: true, revision: 1 },
      { id: pastEventId, roster_dirty: false, revision: 0 },
    ]);

    const affected = await profiles.affectedUpcomingPosts(adminId);

    expect(affected.map((p) => p.eventId).sort((a, b) => a - b)).toEqual(
      [upcomingEvent1, upcomingEvent2].sort((a, b) => a - b),
    );

    // Refresh roster renders updated nickname Vesper + nested Vesper (+1) in Telegram post.
    const edited: string[] = [];
    const client = await pool.connect();

    try {
      await refreshRoster(
        client,
        {
          editMessageText: jest.fn(async (_chatId, _msgId, text) => {
            edited.push(String(text));

            return true as never;
          }),
        },
        upcomingEvent1,
        orgId,
        -100777,
        107,
      );
    } finally {
      client.release();
    }

    expect(edited[0]).toContain('1. Vesper (@George_vesper)');
    expect(edited[0]).toContain('   ↳ Vesper (+1)');
    expect(edited[0]).not.toContain('George (+1)');

    // Clear nickname -> falls back to known_users.display_name ("George") across upcoming games!
    await profiles.save(adminId, null);

    const reverted1 = (
      await pool.query<{ name: string }>(
        'SELECT name FROM attendees WHERE event_id = $1 ORDER BY id',
        [upcomingEvent1],
      )
    ).rows;

    expect(reverted1.map((r) => r.name)).toEqual(['George', 'George (+1)']);
  });

  it('matches Telegram-linked host by nickname, Telegram name, or @username for manual_add_guests, duplicate guard, and manual_remove', async () => {
    await profiles.save(adminId, 'Vesper');
    await attendance.change({
      organisationId: orgId,
      eventId: upcomingEvent1,
      actorId: adminId,
      requestKey: 'reg-vesper',
      source: { chatId: -100777, topicId: 0, messageId: 107 },
      action: { kind: 'register', name: 'George' },
    });

    // Adding George manually when Vesper (same user_id) is already registered -> already_present!
    const dup = await attendance.change({
      organisationId: orgId,
      eventId: upcomingEvent1,
      actorId: adminId,
      requestKey: 'dup-george',
      source: { chatId: -100777, topicId: 0, messageId: 107 },
      action: { kind: 'manual_add', name: 'George' },
    });

    expect(dup.status).toBe('already_present');

    // Adding 2 guests using old Telegram name in Russian dative ("Джорджу") matches Vesper!
    const addedGuests = await attendance.change({
      organisationId: orgId,
      eventId: upcomingEvent1,
      actorId: adminId,
      requestKey: 'add-2-guests-vesper',
      source: { chatId: -100777, topicId: 0, messageId: 107 },
      action: { kind: 'manual_add_guests', name: 'Джорджу', guests: 2 },
    });

    expect(addedGuests).toMatchObject({
      status: 'changed',
      before: 1,
      after: 3,
      matchedName: 'Vesper',
    });

    const afterAddRows = (
      await pool.query<{
        id: number;
        name: string;
        user_id: string | null;
        guest_of_user_id: string | null;
      }>(
        'SELECT id, name, user_id, guest_of_user_id FROM attendees WHERE event_id = $1 ORDER BY id',
        [upcomingEvent1],
      )
    ).rows;

    expect(afterAddRows.filter((r) => r.guest_of_user_id === String(adminId))).toHaveLength(2);
    expect(
      groupAndOrderRoster(afterAddRows).map((r) => `${r.guest ? 'G:' : 'H:'}${r.name}`),
    ).toEqual(['H:Vesper', 'G:Vesper (+1)', 'G:Vesper (+1)']);

    // Removing 1 guest via @username ("@George_vesper") removes 1 guest and keeps Vesper + 1 guest!
    const remOneGuest = await attendance.change({
      organisationId: orgId,
      eventId: upcomingEvent1,
      actorId: adminId,
      requestKey: 'rem-1-guest-username',
      source: { chatId: -100777, topicId: 0, messageId: 107 },
      action: { kind: 'manual_remove', name: '@George_vesper', guests: 1 },
    });

    expect(remOneGuest).toMatchObject({
      status: 'changed',
      before: 3,
      after: 2,
      matchedName: 'Vesper',
    });

    // Removing host via old Russian name ("Джорджа") removes Vesper + remaining guest!
    const remHost = await attendance.change({
      organisationId: orgId,
      eventId: upcomingEvent1,
      actorId: adminId,
      requestKey: 'rem-host-george',
      source: { chatId: -100777, topicId: 0, messageId: 107 },
      action: { kind: 'manual_remove', name: 'Джорджа' },
    });

    expect(remHost).toMatchObject({
      status: 'changed',
      before: 2,
      after: 0,
      matchedName: 'Vesper',
    });
  });

  it('adds guests to an existing manual host without index collisions and rejects unregistered host', async () => {
    await attendance.change({
      organisationId: orgId,
      eventId: upcomingEvent1,
      actorId: adminId,
      requestKey: 'add-alina',
      source: { chatId: -100777, topicId: 0, messageId: 107 },
      action: { kind: 'manual_add', name: 'Алина', guests: 1 },
    });

    const addedMore = await attendance.change({
      organisationId: orgId,
      eventId: upcomingEvent1,
      actorId: adminId,
      requestKey: 'add-2-more-alina',
      source: { chatId: -100777, topicId: 0, messageId: 107 },
      action: { kind: 'manual_add_guests', name: 'Алине', guests: 2 },
    });

    expect(addedMore).toMatchObject({
      status: 'changed',
      before: 2,
      after: 4,
      matchedName: 'Алина',
    });

    const roster = await discovery.roster(
      { actorId: adminId, organisationId: orgId, chatId: adminId, topicId: 0, privateChat: true },
      upcomingEvent1,
      0,
    );

    expect(roster.map((entry) => `${entry.guest ? 'G:' : 'H:'}${entry.name}`)).toEqual([
      'H:Алина',
      'G:Алина (+1)',
      'G:Алина (+1)',
      'G:Алина (+1)',
    ]);

    const missingHost = await attendance.change({
      organisationId: orgId,
      eventId: upcomingEvent1,
      actorId: adminId,
      requestKey: 'add-guest-missing',
      source: { chatId: -100777, topicId: 0, messageId: 107 },
      action: { kind: 'manual_add_guests', name: 'Олег', guests: 2 },
    });

    expect(missingHost.status).toBe('not_present');
  });

  it('lists only active upcoming registered events for bulk self-unregister and clears them cleanly', async () => {
    for (const [idx, evId, msgId] of [
      [1, upcomingEvent1, 107],
      [2, upcomingEvent2, 103],
    ] as const) {
      await attendance.change({
        organisationId: orgId,
        eventId: evId,
        actorId: adminId,
        requestKey: `bulk-reg-${idx}`,
        source: { chatId: -100777, topicId: 0, messageId: msgId },
        action: { kind: 'register', name: 'George' },
      });
    }

    // Add self-guest on event 1 + rows on past and cancelled events (must be excluded!).
    await attendance.change({
      organisationId: orgId,
      eventId: upcomingEvent1,
      actorId: adminId,
      requestKey: 'bulk-guest-1',
      source: { chatId: -100777, topicId: 0, messageId: 107 },
      action: { kind: 'add_guest', name: 'George' },
    });
    await pool.query(
      'INSERT INTO attendees(event_id, user_id, name) VALUES ($1, $2, $3), ($4, $2, $3)',
      [pastEventId, adminId, 'George', cancelledEventId],
    );

    const registered = await attendance.upcomingRegisteredEvents(orgId, adminId);

    expect(registered.map((r) => r.id)).toEqual([upcomingEvent1, upcomingEvent2]);

    for (const ev of registered) {
      const res = await attendance.change({
        organisationId: orgId,
        eventId: ev.id,
        actorId: adminId,
        requestKey: `bulk-unreg-${ev.id}`,
        source: { chatId: Number(ev.chat_id), topicId: ev.topic_id, messageId: ev.message_id },
        action: { kind: 'unregister' },
      });

      expect(res.status).toBe('changed');
    }

    expect(await attendance.upcomingRegisteredEvents(orgId, adminId)).toEqual([]);

    // Past & cancelled records untouched.
    const remaining = (
      await pool.query<{ event_id: number }>(
        'SELECT event_id FROM attendees WHERE user_id = $1 ORDER BY event_id',
        [adminId],
      )
    ).rows;

    expect(remaining.map((r) => Number(r.event_id))).toEqual([pastEventId, cancelledEventId]);
  });
});
