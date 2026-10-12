import type { DraftActor } from '../../src/types/scope';
import { Pool } from 'pg';
import { applyMigrations } from '../../src/db/migrations';
import { OrganisationService } from '../../src/features/organisations/organisationService';
import { EventDiscoveryService } from '../../src/features/events/eventDiscoveryService';
import { AttendanceService } from '../../src/features/attendance/attendanceService';

import { readdir, mkdtemp, copyFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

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
const service = new EventDiscoveryService(pool);
const organisations = new OrganisationService(pool);
let actor: DraftActor;
let other: number;
let eventId: number;

beforeEach(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await applyMigrations(pool);
  await organisations.bootstrapAppAdmin(1);
  actor = {
    organisationId: await organisations.create(1, 'Club', 10),
    actorId: 10,
    chatId: -1002,
    topicId: 2,
  };
  other = await organisations.create(1, 'Other', 20);
  await organisations.bind(10, actor.organisationId, -1001, 1, 'Players', ['registrations'], false);
  await organisations.bind(10, actor.organisationId, -1002, 2, 'Admins', ['admin'], true);
  await organisations.bind(20, other, -1003, 0, 'Other admins', ['admin'], true);
  eventId = (
    await pool.query(
      `INSERT INTO events (organisation_id,chat_id,topic_id,message_id,description,max_attendees) VALUES ($1,-1001,1,77,'Legacy',20) RETURNING id`,
      [actor.organisationId],
    )
  ).rows[0].id;
});
afterAll(() => pool.end());

it('retains navigation context across service restart and retires actions without losing reply lookup', async () => {
  const position = { past: true, page: 2, search: 'High Park' };

  await service.saveCard(actor, 90, eventId, null, position.search, position);
  const restarted = new EventDiscoveryService(pool);

  expect((await restarted.mapping(actor, 90, true))?.list_position).toEqual(position);
  await restarted.retireCard(actor, 90);
  expect(await service.mapping(actor, 90, true)).toBeNull();
  expect(await service.lookup(actor, 90)).toBe(eventId);
  await service.saveCard(actor, 91, eventId, null, position.search, position);
  expect((await service.mapping(actor, 91, true))?.event_id).toBe(eventId);
  await expect(service.retireCard({ ...actor, organisationId: other }, 91)).rejects.toThrow(
    'Нет доступа',
  );
  expect(await service.mapping(actor, 91, true)).not.toBeNull();
});

it('browses ten upcoming events per page, searches local dates/venues and separates past events', async () => {
  for (let i = 1; i <= 12; i++) {
    await pool.query(
      `INSERT INTO events (organisation_id,chat_id,topic_id,description,max_attendees,starts_at,ends_at,snapshot)
      VALUES ($1,-1001,1,'Event',20,$2,$3,$4)`,
      [
        actor.organisationId,
        `2099-01-${String(i).padStart(2, '0')}T00:00Z`,
        `2099-01-${String(i).padStart(2, '0')}T02:00Z`,
        { snapshot: { venue: { name: i % 2 ? 'High Park' : 'Stadium' } } },
      ],
    );
  }

  await pool.query(
    `INSERT INTO events (organisation_id,chat_id,topic_id,description,max_attendees,starts_at,ends_at) VALUES ($1,-1001,1,'Past',20,'2020-01-01','2020-01-02'),($2,-1003,0,'Other',20,'2099-01-01','2099-01-02')`,
    [actor.organisationId, other],
  );
  const first = await service.list(actor);

  expect(first).toHaveLength(11); // one lookahead, handlers show ten
  const second = await service.list(actor, false, 1);

  expect(second).toHaveLength(3);
  expect(first.slice(0, 10).some((row) => second.some((next) => row.id === next.id))).toBe(false);
  expect(second[2].id).toBe(eventId);
  expect(await service.list(actor, true)).toHaveLength(1);
  expect(await service.list(actor, false, 0, 'High Park')).toHaveLength(6);
  expect(await service.list(actor, false, 0, '2098-12-31')).toHaveLength(1);
  expect(await service.list(actor, false, 0, '%')).toHaveLength(0);
});

it('rechecks org/source/roles for discovery, history and mappings', async () => {
  await expect(service.event(actor, 9999)).rejects.toThrow('не найдено');
  await expect(service.list({ ...actor, actorId: 20 })).rejects.toThrow('Нет доступа');
  await expect(service.list({ ...actor, organisationId: other })).rejects.toThrow('Нет доступа');
  await expect(service.list({ ...actor, topicId: 0 })).rejects.toThrow('Нет доступа');
  await service.saveCard(actor, 90, eventId);
  await organisations.setAdmin(10, actor.organisationId, 11, true);
  expect(await service.mapping({ ...actor, actorId: 11 }, 90, true)).toBeNull();
  expect(await service.lookup({ ...actor, actorId: 11 }, 90)).toBe(eventId);
  await organisations.setAdmin(1, actor.organisationId, 10, false);
  await expect(service.mapping(actor, 90, true)).rejects.toThrow('Нет доступа');
});

it('looks up persistent cards, confirmed preview chunks and signup messages only in their source', async () => {
  await service.saveCard(actor, 90, eventId);
  expect(await service.lookup(actor, 90)).toBe(eventId);
  expect(await service.lookup(actor, 77)).toBeNull();
  expect(await service.lookup({ ...actor, chatId: -1001, topicId: 1 }, 77)).toBe(eventId);
  const id = '11111111-1111-4111-8111-111111111111';

  await pool.query(
    `INSERT INTO admin_drafts (id,organisation_id,actor_id,source_chat_id,source_topic_id,settings_revision,kind,payload) VALUES ($1,$2,10,-1002,2,0,'event','{}')`,
    [id, actor.organisationId],
  );
  await service.saveCard(actor, 91, null, id);
  await service.saveCard(actor, 92, null, id);
  expect(await service.lookup(actor, 91)).toBeNull();
  await pool.query(
    'UPDATE admin_drafts SET event_id=$2,confirmed_at=CURRENT_TIMESTAMP WHERE id=$1',
    [id, eventId],
  );
  expect(await service.lookup(actor, 91)).toBe(eventId);
  expect(await service.lookup(actor, 92)).toBe(eventId);
  await expect(service.saveCard({ ...actor, actorId: 1 }, 93, null, id)).rejects.toThrow(
    'Черновик недоступен',
  );
});

it('paginates whole operations newest first, keeps guest bundles and historical actor names', async () => {
  const attendance = new AttendanceService(pool);

  const request = {
    organisationId: actor.organisationId,
    eventId,
    actorId: 100,
    actorName: 'George',
    actorUsername: 'george',
    source: { chatId: -1001, topicId: 1, messageId: 77 },
  };

  await attendance.change({
    ...request,
    requestKey: 'join',
    action: { kind: 'register', name: 'George' },
  });

  for (let i = 0; i < 12; i++) {
    await attendance.change({
      ...request,
      actorName: 'Old George',
      requestKey: `guest:${i}`,
      action: { kind: 'add_guest', name: 'George' },
    });
  }

  await attendance.change({ ...request, requestKey: 'leave', action: { kind: 'unregister' } });
  const cancellations = await service.history(actor, eventId, true);

  expect(cancellations).toHaveLength(1);
  expect(cancellations[0].names).toHaveLength(13);
  expect(cancellations[0].actor_name).toBe('George');
  const rows = await service.history(actor, eventId);

  expect(rows).toHaveLength(11);
  expect(rows[1].actor_name).toBe('Old George');
  expect(await service.history(actor, eventId, false, 1)).toHaveLength(4);
  await attendance.change({
    ...request,
    requestKey: 'rejoin',
    action: { kind: 'register', name: 'Vesper' },
  });
  expect((await service.roster(actor, eventId))[0].name).toBe('Vesper');
  expect((await service.history(actor, eventId, true))[0].names).toHaveLength(13);
  await expect(service.history({ ...actor, chatId: -1001, topicId: 1 }, eventId)).rejects.toThrow(
    'Нет доступа',
  );
});

it('rejects mismatched publication destination identities and invalid typed event times', async () => {
  const destination = (await organisations.destinations(10, actor.organisationId))[0];

  await expect(
    pool.query(
      `INSERT INTO event_publications (organisation_id,event_id,destination_id,destination_name,chat_id,topic_id,kind,body) VALUES ($1,$2,$3,'Wrong',-1002,2,'registration','text')`,
      [actor.organisationId, eventId, destination.id],
    ),
  ).rejects.toMatchObject({ code: '23503' });
  await expect(
    pool.query("UPDATE events SET starts_at='2099-01-01' WHERE id=$1", [eventId]),
  ).rejects.toMatchObject({ code: '23514' });
  await organisations.recordChatTitle(-1002, 2, 'Admin group');
  expect((await organisations.resolve(-1002, 2))?.chat_title).toBe('Admin group');
});

it('backfills reviewed instants and leaves unstructured legacy dates unknown', async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  const directory = await mkdtemp(join(tmpdir(), 'soulful-discovery-'));

  try {
    for (const file of (await readdir('migrations')).filter((name) => name < '007')) {
      await copyFile(join('migrations', file), join(directory, file));
    }

    await applyMigrations(pool, directory);
    await pool.query(
      `INSERT INTO events (description,max_attendees,snapshot) VALUES ('Sunday',12,NULL),('Reviewed',12,'{"snapshot":{"startsAt":"2099-10-04T21:00:00.000Z","endsAt":"2099-10-05T02:00:00.000Z"}}')`,
    );
    await applyMigrations(pool);

    const rows = (await pool.query('SELECT starts_at,ends_at,revision FROM events ORDER BY id'))
      .rows;

    expect(rows[0]).toEqual({ starts_at: null, ends_at: null, revision: 0 });
    expect(rows[1].starts_at.toISOString()).toBe('2099-10-04T21:00:00.000Z');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('reads authoritative attendance totals and paginated names with organisation and private-source checks', async () => {
  const attendance = new AttendanceService(pool);

  const request = {
    organisationId: actor.organisationId,
    eventId,
    actorId: 100,
    actorName: 'Vesper',
    source: { chatId: -1001, topicId: 1, messageId: 77 },
  };

  await attendance.change({
    ...request,
    requestKey: 'summary:join',
    action: { kind: 'register', name: 'Vesper' },
  });
  await attendance.change({
    ...request,
    requestKey: 'summary:guest',
    action: { kind: 'add_guest', name: 'Vesper' },
  });

  for (let i = 0; i < 10; i++) {
    await pool.query('INSERT INTO attendees (event_id,name) VALUES ($1,$2)', [
      eventId,
      `Manual ${i}`,
    ]);
  }

  expect(await service.attendanceSummary(actor, eventId)).toMatchObject({
    attendance: 12,
    registered: 1,
    guests: 1,
    manual: 10,
    minimum: null,
    max_attendees: 20,
  });
  await pool.query('UPDATE events SET snapshot=$2 WHERE id=$1', [
    eventId,
    { snapshot: { settings: { min: 12 } } },
  ]);
  expect((await service.attendanceSummary(actor, eventId)).minimum).toBe(12);
  const first = await service.roster(actor, eventId);
  const second = await service.roster(actor, eventId, 1);

  expect(first).toHaveLength(11);
  expect(first[0]).toMatchObject({ name: 'Vesper', guest: false, total: 12 });
  expect(first[1].guest).toBe(true);
  expect(second).toHaveLength(2);
  expect(first.slice(0, 10).some((row) => second.some((next) => next.name === row.name))).toBe(
    false,
  );
  await expect(service.roster(actor, eventId, -1)).rejects.toThrow('страница');
  await expect(service.attendanceSummary({ ...actor, actorId: 20 }, eventId)).rejects.toThrow(
    'Нет доступа',
  );
  await expect(service.roster({ ...actor, organisationId: other }, eventId)).rejects.toThrow(
    'Нет доступа',
  );
  await organisations.bind(10, actor.organisationId, -1002, 2, 'Public admins', ['admin'], false);
  await expect(service.roster(actor, eventId)).rejects.toThrow('Нет доступа');
  expect((await service.attendanceSummary(actor, eventId)).attendance).toBe(12);
});

it('sends a reviewed broadcast once, rejects changed recipients and preserves uncertain outcomes across restart', async () => {
  const { BroadcastService } = await import('../../src/features/delivery/broadcastService');
  const broadcasts = new BroadcastService(pool);

  await pool.query('INSERT INTO attendees(event_id,user_id,name) VALUES($1,100,$2)', [
    eventId,
    '🎭 Vesper',
  ]);
  await pool.query('INSERT INTO attendees(event_id,name,guest_of_user_id) VALUES($1,$2,100)', [
    eventId,
    'Guest',
  ]);
  const prepared = await broadcasts.prepare(actor, eventId, 'Meet at 6');
  const api = { sendMessage: jest.fn().mockResolvedValue({ message_id: 123 }) };

  expect(prepared.count).toBe(1);
  expect(await broadcasts.send(actor, prepared.id, api)).toBe('sent');
  expect(await new BroadcastService(pool).send(actor, prepared.id, api)).toBe('sent');
  expect(api.sendMessage).toHaveBeenCalledTimes(1);
  expect(api.sendMessage).toHaveBeenCalledWith(
    -1001,
    'Meet at 6\n\n🎭 Vesper',
    expect.objectContaining({
      message_thread_id: 1,
      entities: [expect.objectContaining({ offset: 11, length: 9 })],
    }),
  );
  const stale = await broadcasts.prepare(actor, eventId, 'Changed');

  await pool.query('INSERT INTO attendees(event_id,user_id,name) VALUES($1,101,$2)', [
    eventId,
    'New player',
  ]);
  await expect(broadcasts.send(actor, stale.id, api)).rejects.toThrow('изменились');
  const unknown = await broadcasts.prepare(actor, eventId, 'Timeout');

  api.sendMessage.mockRejectedValue(new Error('Transport timeout'));
  expect(await broadcasts.send(actor, unknown.id, api)).toBe('uncertain');
  expect(await new BroadcastService(pool).send(actor, unknown.id, api)).toBe('uncertain');
  expect(api.sendMessage).toHaveBeenCalledTimes(2);
  await expect(broadcasts.send({ ...actor, actorId: 20 }, prepared.id, api)).rejects.toThrow(
    'Нет доступа',
  );
});

it('rejects foreign, expired, revoked and rerouted broadcast reviews without sending', async () => {
  const { BroadcastService } = await import('../../src/features/delivery/broadcastService');
  const broadcasts = new BroadcastService(pool);
  const api = { sendMessage: jest.fn() };

  await pool.query('INSERT INTO attendees(event_id,user_id,name) VALUES($1,100,$2)', [
    eventId,
    'Vesper',
  ]);
  const review = await broadcasts.prepare(actor, eventId, 'Hello');

  await expect(
    broadcasts.send({ ...actor, organisationId: other }, review.id, api),
  ).rejects.toThrow('Нет доступа');
  await organisations.setAdmin(10, actor.organisationId, 11, true);
  await expect(broadcasts.send({ ...actor, actorId: 11 }, review.id, api)).rejects.toThrow(
    'недоступен',
  );
  await pool.query(
    "UPDATE attendee_broadcasts SET expires_at=CURRENT_TIMESTAMP-INTERVAL '1 minute' WHERE id=$1",
    [review.id],
  );
  await expect(broadcasts.send(actor, review.id, api)).rejects.toThrow('изменились');
  const routing = await broadcasts.prepare(actor, eventId, 'Routing');

  await organisations.bind(
    10,
    actor.organisationId,
    -1001,
    1,
    'Players changed',
    ['registrations'],
    false,
  );
  await expect(broadcasts.send(actor, routing.id, api)).rejects.toThrow('изменились');
  await organisations.setAdmin(1, actor.organisationId, 10, false);
  await expect(broadcasts.send(actor, routing.id, api)).rejects.toThrow('Нет доступа');
  expect(api.sendMessage).not.toHaveBeenCalled();
});

it('persists private nickname reviews and atomically rejects foreign, stale and replayed confirmation', async () => {
  const { PlayerProfileService } = await import('../../src/features/profiles/playerProfileService');
  const profiles = new PlayerProfileService(pool);

  await profiles.save(100, 'Old');
  const review = await profiles.prepareAiReview(100, 'Vesper', 'Мой ник Vesper');

  await profiles.rememberAiReview(100, review.id, 90);
  expect((await new PlayerProfileService(pool).get(100)).nickname).toBe('Old');
  expect(await profiles.resolveAiReview(101, review.id, 90, true)).toBe(false);
  expect(await profiles.resolveAiReview(100, review.id, 91, true)).toBe(false);
  expect(await profiles.resolveAiReview(100, review.id, 90, true)).toBe(true);
  expect(await profiles.resolveAiReview(100, review.id, 90, true)).toBe(false);
  expect((await profiles.get(100)).nickname).toBe('Vesper');
  const clear = await profiles.prepareAiReview(100, null, 'Удали мой ник');

  await profiles.rememberAiReview(100, clear.id, 92);
  expect(await profiles.resolveAiReview(100, clear.id, 92, true)).toBe(true);
  expect((await profiles.get(100)).nickname).toBeNull();
  const stale = await profiles.prepareAiReview(100, 'Old proposal', 'Мой ник Old proposal');

  await profiles.rememberAiReview(100, stale.id, 93);
  await profiles.save(100, 'New nickname');
  expect(await profiles.resolveAiReview(100, stale.id, 93, true)).toBe(false);
  const question = await profiles.prepareAiReview(100, undefined, 'Измени мой ник');

  await profiles.rememberAiReview(100, question.id, 94);
  expect(await profiles.resolveAiReview(100, question.id, 94, true)).toBe(false);
  expect(await profiles.resolveAiReview(100, question.id, 94, false)).toBe(true);
  const expired = await profiles.prepareAiReview(100, 'Expired', 'Мой ник Expired');

  await profiles.rememberAiReview(100, expired.id, 95);
  await pool.query(
    "UPDATE player_profiles SET ai_review=jsonb_set(ai_review,'{expiresAt}',to_jsonb((CURRENT_TIMESTAMP-INTERVAL '1 minute')::TEXT)) WHERE user_id=100",
  );
  expect(await profiles.resolveAiReview(100, expired.id, 95, true)).toBe(false);
  expect((await profiles.get(100)).nickname).toBe('New nickname');
});

it('persists all preview message IDs across restart for completion cleanup', async () => {
  const { AdminSessionService } =
    await import('../../src/features/administration/adminSessionService');
  const menus = new AdminSessionService(pool);
  const initial = await menus.load(10, 10);

  const selected = await menus.change(initial, { organisationId: actor.organisationId });

  const current = await menus.change(selected, {
    newForm: true,
    form: { kind: 'event', field: null, values: {} },
  });

  await menus.rememberPanel(current, 92, [91, 92]);
  expect((await new AdminSessionService(pool).load(10, 10)).form?.messageIds).toEqual([91, 92]);
});
