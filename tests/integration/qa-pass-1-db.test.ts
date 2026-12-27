import { Pool } from 'pg';
import { applyMigrations } from '../../src/db/migrations';
import { EventDraftService } from '../../src/features/events/eventDraftService';
import { EventDiscoveryService } from '../../src/features/events/eventDiscoveryService';
import { AttendanceService } from '../../src/features/attendance/attendanceService';
import { PlayerEventService } from '../../src/features/player/playerEventService';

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

const drafts = new EventDraftService(pool);
const discovery = new EventDiscoveryService(pool);
const attendance = new AttendanceService(pool);
const playerEvents = new PlayerEventService(pool);

beforeAll(async () => {
  await applyMigrations(pool);
});

afterAll(async () => {
  await pool.end();
});

async function seedClub(suffix: string) {
  const actorId = 9001;

  const org = (
    await pool.query<{ id: number }>(
      `INSERT INTO organisations (name, event_defaults)
       VALUES ($1, $2)
       RETURNING id`,
      [
        `QA Pass 1 Club ${suffix}`,
        JSON.stringify({
          startTime: '18:00',
          endTime: '23:00',
          price: 20,
          currency: 'CAD',
          payment: 'E-transfer',
          min: 8,
          max: 14,
          announcementTemplate: 'Custom {{date}}',
        }),
      ],
    )
  ).rows[0];

  await pool.query('INSERT INTO organisation_admins (organisation_id, user_id) VALUES ($1, $2)', [
    org.id,
    actorId,
  ]);

  const venue1 = (
    await pool.query<{ id: number }>(
      `INSERT INTO venues (organisation_id, name, aliases, address, parking, contact, defaults)
       VALUES ($1, 'Main Hall', '{}', '100 Main St', 'Free', '@host', '{}')
       RETURNING id`,
      [org.id],
    )
  ).rows[0];

  const venue2 = (
    await pool.query<{ id: number }>(
      `INSERT INTO venues (organisation_id, name, aliases, address, parking, contact, defaults)
       VALUES ($1, 'Spare Hall', '{}', '200 Spare St', 'Free', '@host', '{}')
       RETURNING id`,
      [org.id],
    )
  ).rows[0];

  await pool.query('UPDATE organisations SET default_venue_id = $2 WHERE id = $1', [
    org.id,
    venue1.id,
  ]);

  const chatId = -100990000 - org.id;

  await pool.query(
    `INSERT INTO destinations (organisation_id, chat_id, topic_id, name, chat_title, is_private, purposes)
     VALUES ($1, $2, 0, 'Games', 'Club Chat', true, ARRAY['registrations','announcements','admin','notifications'])`,
    [org.id, chatId],
  );

  const actor = {
    organisationId: org.id,
    actorId,
    chatId: actorId,
    topicId: 0,
    privateChat: true,
  };

  return { orgId: org.id, actor, venue1Id: venue1.id, venue2Id: venue2.id, chatId };
}

it('BUG-01, BUG-05, BUG-06, BUG-11, UX-05, UX-08, UX-16 DB invariants hold in PostgreSQL', async () => {
  const club = await seedClub('all');

  const defDraft = await drafts.prepare(club.actor, 'defaults', { announcementTemplate: null });

  await drafts.confirm(club.actor, defDraft.id, false);
  const cfg = await drafts.configuration(club.actor);

  expect(cfg.defaults.announcementTemplate).toBeUndefined();

  const evDraft = await drafts.prepare(club.actor, 'event', {
    venueId: club.venue2Id,
    date: '2099-11-15',
    settings: { template: 'Турнир Осени!' },
  });
  const created = await drafts.confirm(club.actor, evDraft.id, false);
  const eventId = created.eventId!;

  await pool.query('UPDATE events SET message_id = 500 WHERE id = $1', [eventId]);

  const foundByTitle = await discovery.list(club.actor, false, 0, 'Турнир Осени');

  expect(foundByTitle.map((e) => e.id)).toContain(eventId);

  await attendance.change({
    organisationId: club.orgId,
    eventId,
    actorId: 777,
    actorName: 'Дон Тест',
    requestKey: 'qa1-reg-777',
    source: { chatId: club.chatId, topicId: 0, messageId: 500 },
    action: { kind: 'register', name: 'Дон Тест' },
  });
  await attendance.change({
    organisationId: club.orgId,
    eventId,
    actorId: 777,
    actorName: 'Дон Тест',
    requestKey: 'qa1-guest-777',
    source: { chatId: club.chatId, topicId: 0, messageId: 500 },
    action: { kind: 'add_guest', name: 'Дон Тест' },
  });

  const attendeeNames = (
    await pool.query<{ name: string }>(
      'SELECT name FROM attendees WHERE event_id = $1 ORDER BY id',
      [eventId],
    )
  ).rows.map((r) => r.name);

  expect(attendeeNames).toEqual(['Дон Тест', 'Дон Тест (+1)']);

  const details = await playerEvents.event(777, eventId);

  expect(details?.title).toContain('Турнир Осени');
  expect(details?.roster).toEqual([
    { name: 'Дон Тест', guest: false },
    { name: 'Дон Тест (+1)', guest: true },
  ]);

  await expect(drafts.deleteVenue(club.actor, club.venue1Id)).rejects.toThrow('по умолчанию');
  await expect(drafts.deleteVenue(club.actor, club.venue2Id)).rejects.toThrow('предстоящих');

  const cancelled = await drafts.cancelEvent(club.actor, eventId);

  expect(cancelled.attendeeUserIds).toEqual([777]);
  await expect(drafts.editable(club.actor, eventId)).rejects.toThrow('Отменённую игру');

  const upcomingAfter = await discovery.list(club.actor, false, 0, '');
  const pastAfter = await discovery.list(club.actor, true, 0, '');

  expect(upcomingAfter.map((e) => e.id)).not.toContain(eventId);
  expect(pastAfter.map((e) => e.id)).toContain(eventId);

  await drafts.deleteVenue(club.actor, club.venue2Id);
  const cfgAfterDel = await drafts.configuration(club.actor);

  expect(cfgAfterDel.venues.map((v) => v.id)).not.toContain(club.venue2Id);

  const pastEv = (
    await pool.query<{ id: number }>(
      `INSERT INTO events (organisation_id, chat_id, topic_id, message_id, description, max_attendees, starts_at, ends_at, snapshot)
       VALUES ($1, $2, 0, 501, 'Past Game', 10, NOW() - INTERVAL '5 hours', NOW() - INTERVAL '1 hour', '{}')
       RETURNING id`,
      [club.orgId, club.chatId],
    )
  ).rows[0];

  await expect(
    attendance.change({
      organisationId: club.orgId,
      eventId: pastEv.id,
      actorId: 888,
      actorName: 'Late Player',
      requestKey: 'qa1-past-888',
      source: { chatId: club.chatId, topicId: 0, messageId: 501 },
      action: { kind: 'register', name: 'Late Player' },
    }),
  ).rejects.toThrow('Игра уже прошла, запись закрыта.');
});
