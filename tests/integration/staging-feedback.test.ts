import { Pool } from 'pg';
import { applyMigrations } from '../../src/db/migrations';
import { OrganisationService } from '../../src/features/organisations/organisationService';
import { EventDraftService } from '../../src/features/events/eventDraftService';
import { EventDiscoveryService } from '../../src/features/events/eventDiscoveryService';
import { AttendanceService } from '../../src/features/attendance/attendanceService';
import { AdminSessionService } from '../../src/features/administration/adminSessionService';
import { refreshRoster } from '../../src/features/delivery/rosterDelivery';
import { resolveNlEventTarget } from '../../src/features/events/nlEventParser';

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

describe('Staging feedback PostgreSQL integration regressions (Fixes 1 & 2)', () => {
  const organisations = new OrganisationService(pool);
  const drafts = new EventDraftService(pool);
  const discovery = new EventDiscoveryService(pool);
  const attendance = new AttendanceService(pool);

  const admin = { actorId: 5001, organisationId: 0, chatId: 5001, topicId: 0, privateChat: true };
  let eventId = 0;

  beforeAll(async () => {
    await applyMigrations(pool);
  });

  beforeEach(async () => {
    await pool.query(
      'TRUNCATE organisations, app_admins, admin_sessions, attendance_reviews, player_profiles RESTART IDENTITY CASCADE',
    );
    await pool.query('INSERT INTO app_admins(user_id) VALUES ($1)', [admin.actorId]);

    const orgId = await organisations.create(admin.actorId, 'Soulful Feedback Club', admin.actorId);

    admin.organisationId = orgId;

    await pool.query(
      `INSERT INTO destinations(organisation_id, name, chat_id, topic_id, purposes, is_private)
       VALUES ($1, 'Club Chat', -1009901, 0, ARRAY['registrations','announcements','notifications','admin'], true)`,
      [orgId],
    );

    const venueDraft = await drafts.prepare(admin, 'venue', {
      name: '50 High Park Ave',
      address: '50 High Park Ave, Toronto',
      parking: 'Visitor parking',
      contact: '@host',
      aliases: ['High Park'],
      defaults: { startTime: '18:00', endTime: '22:00' },
    });

    await drafts.confirm(admin, venueDraft.id);

    const cfg = await drafts.configuration(admin);

    const defDraft = await drafts.prepare(admin, 'defaults', {
      startTime: '18:00',
      endTime: '22:00',
      price: 20,
      currency: 'CAD',
      payment: 'E-transfer на club@example.test',
      min: 8,
      max: 25,
    });

    await drafts.confirm(admin, defDraft.id);

    const evDraft = await drafts.prepare(admin, 'event', {
      venueId: cfg.venues[0].id,
      date: '2099-12-27',
    });
    const confirmed = await drafts.confirm(admin, evDraft.id);

    eventId = confirmed.eventId!;
    await pool.query(
      'UPDATE events SET chat_id = $1, topic_id = 0, message_id = 700, roster_dirty = true WHERE id = $2',
      ['-1009901', eventId],
    );
  });

  afterAll(async () => {
    await pool.end();
  });

  it('groups manual guests nested under host in both group post and discovery roster, and cascade-removes via Russian declension & Cyrillic transliteration', async () => {
    const source = { chatId: -1009901, topicId: 0, messageId: 700 };

    // 1. Add Alina + 5 manual guests (6 slots total)
    const addAlina = await attendance.change({
      organisationId: admin.organisationId,
      eventId,
      actorId: admin.actorId,
      actorName: 'George',
      requestKey: 'int:add-alina-5',
      source,
      action: { kind: 'manual_add', name: 'Алина', guests: 5 },
    });

    expect(addAlina).toMatchObject({ status: 'changed', before: 0, after: 6, maxAttendees: 25 });

    // 2. Register George + 1 self-guest (2 slots total -> 8 total)
    await attendance.change({
      organisationId: admin.organisationId,
      eventId,
      actorId: admin.actorId,
      actorName: 'George',
      actorUsername: 'george',
      requestKey: 'int:add-george',
      source,
      action: { kind: 'register', name: 'George' },
    });
    await attendance.change({
      organisationId: admin.organisationId,
      eventId,
      actorId: admin.actorId,
      actorName: 'George',
      actorUsername: 'george',
      requestKey: 'int:add-george-guest',
      source,
      action: { kind: 'add_guest', name: 'George' },
    });

    // 3. Verify group post roster rendering via refreshRoster
    let editedText = '';

    const mockApi = {
      editMessageText: jest.fn(
        async (_chatId: number | string, _messageId: number, text: string) => {
          editedText = text;

          return true as unknown as Awaited<
            ReturnType<Parameters<typeof refreshRoster>[1]['editMessageText']>
          >;
        },
      ),
    };

    const client = await pool.connect();

    try {
      await refreshRoster(client, mockApi, eventId, admin.organisationId, -1009901, 700);
    } finally {
      client.release();
    }

    expect(editedText).toContain(
      [
        '1. Алина',
        '   ↳ Алина (+1)',
        '   ↳ Алина (+1)',
        '   ↳ Алина (+1)',
        '   ↳ Алина (+1)',
        '   ↳ Алина (+1)',
        '2. George',
        '   ↳ George (+1)',
      ].join('\n'),
    );
    expect(editedText).not.toContain('(+1 #2)');
    expect(editedText).not.toContain('(по Торонто)');
    expect(editedText).toContain('6:00 PM–10:00 PM');
    expect(editedText).toContain('<b>Всего участников: 8/25</b>');

    // 4. Verify admin discovery roster grouping
    const discoveryRoster = await discovery.roster(admin, eventId, 0);

    expect(
      discoveryRoster.map((r) => ({ n: r.playerNumber, name: r.name, guest: r.guest })),
    ).toEqual([
      { n: 1, name: 'Алина', guest: false },
      { n: undefined, name: 'Алина (+1)', guest: true },
      { n: undefined, name: 'Алина (+1)', guest: true },
      { n: undefined, name: 'Алина (+1)', guest: true },
      { n: undefined, name: 'Алина (+1)', guest: true },
      { n: undefined, name: 'Алина (+1)', guest: true },
      { n: 2, name: 'George', guest: false },
      { n: undefined, name: 'George (+1)', guest: true },
    ]);

    // 5. Remove George via Russian Cyrillic declension "джорджа" -> atomic cascade removal (8 -> 6)
    const removeGeorge = await attendance.change({
      organisationId: admin.organisationId,
      eventId,
      actorId: admin.actorId,
      actorName: 'George',
      requestKey: 'int:remove-george-cyrillic',
      source,
      action: { kind: 'manual_remove', name: 'джорджа' },
    });

    expect(removeGeorge).toMatchObject({ status: 'changed', before: 8, after: 6 });

    // 6. Remove Alina via Russian accusative "Алину" -> atomic cascade removal of Alina + all 5 guests (6 -> 0)
    const removeAlina = await attendance.change({
      organisationId: admin.organisationId,
      eventId,
      actorId: admin.actorId,
      actorName: 'George',
      requestKey: 'int:remove-alina-accusative',
      source,
      action: { kind: 'manual_remove', name: 'Алину' },
    });

    expect(removeAlina).toMatchObject({ status: 'changed', before: 6, after: 0 });

    const remaining = await pool.query(
      'SELECT COUNT(*)::int AS count FROM attendees WHERE event_id = $1',
      [eventId],
    );

    expect(remaining.rows[0].count).toBe(0);
  });

  it('removes N guests of a named host without removing the host, returns canonical matchedName, refreshes legacy post headers, and persists picker context', async () => {
    const source = { chatId: -1009901, topicId: 0, messageId: 700 };
    const sessions = new AdminSessionService(pool);

    // 1. Add Alina + 5 manual guests (6) and George + 2 self-guests (3 -> 9 total)
    await attendance.change({
      organisationId: admin.organisationId,
      eventId,
      actorId: admin.actorId,
      actorName: 'George',
      requestKey: 'p10:add-alina-5',
      source,
      action: { kind: 'manual_add', name: 'Алина', guests: 5 },
    });
    await attendance.change({
      organisationId: admin.organisationId,
      eventId,
      actorId: admin.actorId,
      actorName: 'George',
      requestKey: 'p10:reg-george',
      source,
      action: { kind: 'register', name: 'George' },
    });
    await attendance.change({
      organisationId: admin.organisationId,
      eventId,
      actorId: admin.actorId,
      actorName: 'George',
      requestKey: 'p10:george-g1',
      source,
      action: { kind: 'add_guest', name: 'George' },
    });
    await attendance.change({
      organisationId: admin.organisationId,
      eventId,
      actorId: admin.actorId,
      actorName: 'George',
      requestKey: 'p10:george-g2',
      source,
      action: { kind: 'add_guest', name: 'George' },
    });

    // 2. Partial manual guest removal: "удали 2 гостей Алины" -> host Alina stays with 3 guests
    const removeTwoAlina = await attendance.change({
      organisationId: admin.organisationId,
      eventId,
      actorId: admin.actorId,
      actorName: 'George',
      requestKey: 'p10:rem-2-alina',
      source,
      action: { kind: 'manual_remove', name: 'Алины', guests: 2 },
    });

    expect(removeTwoAlina).toMatchObject({
      status: 'changed',
      before: 9,
      after: 7,
      matchedName: 'Алина',
    });

    // 3. Partial self-guest removal via Cyrillic transliteration: "удали 1 гостя Джорджа" -> George stays with 1 guest
    const removeOneGeorge = await attendance.change({
      organisationId: admin.organisationId,
      eventId,
      actorId: admin.actorId,
      actorName: 'George',
      requestKey: 'p10:rem-1-george',
      source,
      action: { kind: 'manual_remove', name: 'Джорджа', guests: 1 },
    });

    expect(removeOneGeorge).toMatchObject({
      status: 'changed',
      before: 7,
      after: 6,
      matchedName: 'George',
    });

    const midRoster = await discovery.roster(admin, eventId, 0);

    expect(midRoster.map((r) => ({ n: r.playerNumber, name: r.name, guest: r.guest }))).toEqual([
      { n: 1, name: 'Алина', guest: false },
      { n: undefined, name: 'Алина (+1)', guest: true },
      { n: undefined, name: 'Алина (+1)', guest: true },
      { n: undefined, name: 'Алина (+1)', guest: true },
      { n: 2, name: 'George', guest: false },
      { n: undefined, name: 'George (+1)', guest: true },
    ]);

    // 4. Removing remaining 3 guests of Alina leaves host Alina with 0 guests; another partial remove returns no_guest
    const removeThreeMore = await attendance.change({
      organisationId: admin.organisationId,
      eventId,
      actorId: admin.actorId,
      actorName: 'George',
      requestKey: 'p10:rem-3-alina',
      source,
      action: { kind: 'manual_remove', name: 'Алины', guests: 3 },
    });

    expect(removeThreeMore).toMatchObject({
      status: 'changed',
      before: 6,
      after: 3,
      matchedName: 'Алина',
    });

    const noneLeft = await attendance.change({
      organisationId: admin.organisationId,
      eventId,
      actorId: admin.actorId,
      actorName: 'George',
      requestKey: 'p10:rem-0-alina',
      source,
      action: { kind: 'manual_remove', name: 'Алины', guests: 1 },
    });

    expect(noneLeft).toMatchObject({ status: 'no_guest', matchedName: 'Алина' });

    // 5. Full removal of "джорджа" cascades George + remaining self-guest and echoes canonical "George"
    const cascadeGeorge = await attendance.change({
      organisationId: admin.organisationId,
      eventId,
      actorId: admin.actorId,
      actorName: 'George',
      requestKey: 'p10:cascade-george',
      source,
      action: { kind: 'manual_remove', name: 'джорджа' },
    });

    expect(cascadeGeorge).toMatchObject({
      status: 'changed',
      before: 3,
      after: 1,
      matchedName: 'George',
    });

    // 6. Legacy 24h + (по Торонто) stored header is refreshed cleanly during refreshRoster (P10-BUG-01)
    await pool.query(
      `UPDATE events
       SET description = $1, roster_dirty = true
       WHERE id = $2`,
      [
        'Записываемся!\n\n🕐 Понедельник, 28 декабря 2026, 17:00–22:00 (по Торонто)\n\n📍 Адрес: 50 High Park Ave',
        eventId,
      ],
    );

    let editedText = '';

    const mockApi = {
      editMessageText: jest.fn(
        async (_chatId: number | string, _messageId: number, text: string) => {
          editedText = text;

          return true as unknown as Awaited<
            ReturnType<Parameters<typeof refreshRoster>[1]['editMessageText']>
          >;
        },
      ),
    };

    const client = await pool.connect();

    try {
      await refreshRoster(client, mockApi, eventId, admin.organisationId, -1009901, 700);
    } finally {
      client.release();
    }

    expect(editedText).toContain('🕐 Понедельник, 28 декабря 2026, 5:00 PM–10:00 PM');
    expect(editedText).not.toContain('17:00–22:00');
    expect(editedText).not.toContain('(по Торонто)');

    // 7. Picker context persistence resolves follow-up "и покажи новый состав" across 2 active events (P10-UX-01)
    const cfg = await drafts.configuration(admin);

    const secondDraft = await drafts.prepare(admin, 'event', {
      venueId: cfg.venues[0].id,
      date: '2099-12-30',
    });
    const secondEventId = (await drafts.confirm(admin, secondDraft.id)).eventId!;

    await pool.query(
      'UPDATE events SET chat_id = $1, topic_id = 0, message_id = 701 WHERE id = $2',
      ['-1009901', secondEventId],
    );

    const loaded = await sessions.load(admin.actorId, admin.chatId, undefined, 0);
    const session = await sessions.change(loaded, { organisationId: admin.organisationId });

    await sessions.rememberPanel(session, 901);
    await discovery.saveCard(admin, 901, secondEventId);

    const reloaded = await sessions.load(admin.actorId, admin.chatId, undefined, 0);
    const mapping = await discovery.mapping(admin, reloaded.panel_message_id!, true);

    expect(mapping?.event_id).toBe(secondEventId);

    const candidates = await discovery.list(admin);
    const contextIdx = candidates.findIndex((row) => row.id === mapping!.event_id);

    const resolved = resolveNlEventTarget({
      action: 'attendance_query',
      request: 'и покажи новый состав',
      candidates,
      repliedEventRef: null,
      contextEventRef: `E${contextIdx + 1}`,
      modelEventRef: null,
      referenceDate: '2099-12-20',
      preferActive: false,
    });

    expect(resolved).toMatchObject({ status: 'resolved', event: { id: secondEventId } });
  });
});
