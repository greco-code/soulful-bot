import { Pool } from 'pg';
import { applyMigrations } from '../../src/db/migrations';
import { OrganisationService } from '../../src/features/organisations/organisationService';
import {
  AttendanceService,
  AttendanceRequest,
} from '../../src/features/attendance/attendanceService';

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
const service = new AttendanceService(pool);
const organisations = new OrganisationService(pool);
let base: AttendanceRequest;
let org: number;
let sequence = 0;
const privateSource = { chatId: -1002, topicId: 0 };

function change(actorId: number, action: AttendanceRequest['action'], key = `test:${++sequence}`) {
  return service.change({ ...base, actorId, action, requestKey: key });
}

const count = async () =>
  Number(
    (await pool.query('SELECT count(*) FROM attendees WHERE event_id = $1', [base.eventId])).rows[0]
      .count,
  );

const history = (cancelled = false, after = 0) =>
  service.history(org, base.eventId, 10, privateSource, cancelled, after);

beforeEach(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await applyMigrations(pool);
  await organisations.bootstrapAppAdmin(1);
  org = await organisations.create(1, 'Test club', 10);
  await organisations.bind(10, org, -1001, 5, 'Players', ['registrations'], false);
  await organisations.bind(10, org, -1002, 0, 'Admins', ['admin'], true);

  const event = await pool.query(
    `INSERT INTO events (organisation_id, chat_id, topic_id, message_id, description, max_attendees)
    VALUES ($1, -1001, 5, 77, 'Evening', 3) RETURNING id`,
    [org],
  );

  base = {
    organisationId: org,
    eventId: event.rows[0].id,
    actorId: 100,
    source: { chatId: -1001, topicId: 5, messageId: 77 },
    requestKey: 'initial',
    action: { kind: 'register', name: 'Player' },
  };
});
afterAll(() => pool.end());

it('allows exactly one concurrent signup for the final place', async () => {
  await service.setCapacity({ ...base, actorId: 10 }, 1);

  const results = await Promise.all([
    change(100, { kind: 'register', name: 'A' }),
    change(101, { kind: 'register', name: 'B' }),
  ]);

  expect(results.map((r) => r.status).sort()).toEqual(['changed', 'full']);
  expect(await count()).toBe(1);
  expect(await history()).toHaveLength(1);
});

it('keeps concurrent registrations of one user unique', async () => {
  const results = await Promise.all([change(100, base.action), change(100, base.action)]);

  expect(results.map((r) => r.status).sort()).toEqual(['already_registered', 'changed']);
  expect(await count()).toBe(1);
  expect(await history()).toHaveLength(1);
});

it('deduplicates guest updates across concurrent delivery and service restart', async () => {
  await change(100, base.action);

  const request = {
    ...base,
    requestKey: 'guest-once',
    action: { kind: 'add_guest' as const, name: 'Player' },
  };

  const results = await Promise.all([
    service.change(request),
    new AttendanceService(pool).change(request),
  ]);

  expect(results.filter((r) => r.replayed)).toHaveLength(1);
  expect(await count()).toBe(2);
  expect(await history()).toHaveLength(2);
  await expect(service.change({ ...request, action: { kind: 'remove_guest' } })).rejects.toThrow(
    'reused',
  );
  expect(await count()).toBe(2);
});

it('does not reapply an old signup update after the participant cancels', async () => {
  await service.change(base);
  await change(100, { kind: 'unregister' });
  expect((await service.change(base)).replayed).toBe(true);
  expect(await count()).toBe(0);
  expect(await history()).toHaveLength(2);
});

it('requires a registered host, counts guests toward capacity, and removes guests with their host', async () => {
  expect((await change(100, { kind: 'add_guest', name: 'Player' })).status).toBe('not_registered');
  await change(100, base.action);
  expect((await change(100, { kind: 'remove_guest' })).status).toBe('no_guest');
  await change(100, { kind: 'add_guest', name: 'Player' });
  await change(100, { kind: 'add_guest', name: 'Player' });
  expect((await change(100, { kind: 'add_guest', name: 'Player' })).status).toBe('full');
  const result = await change(100, { kind: 'unregister' });

  expect(result).toMatchObject({ before: 3, after: 0, status: 'changed' });
  const cancellations = await history(true);

  expect(cancellations).toHaveLength(3);
  expect(
    cancellations.every(
      (row) =>
        row.actor_id === '100' && row.action === 'unregister' && row.occurred_at instanceof Date,
    ),
  ).toBe(true);
  expect(cancellations.filter((row) => row.guest_of_user_id === '100')).toHaveLength(2);
});

it('removes exactly the most recent guest and leaves the host registered', async () => {
  await change(100, base.action);
  await change(100, { kind: 'add_guest', name: 'Player' });
  await change(100, { kind: 'add_guest', name: 'Player' });
  const lastGuest = (await pool.query('SELECT max(id) AS id FROM attendees')).rows[0].id;

  await change(100, { kind: 'remove_guest' });
  expect(await count()).toBe(2);
  expect((await history(true))[0].attendee_id).toBe(lastGuest);
});

it('does not leave an orphan guest when cancellation races a guest addition', async () => {
  await change(100, base.action);
  await Promise.all([
    change(100, { kind: 'unregister' }),
    change(100, { kind: 'add_guest', name: 'Player' }),
  ]);
  expect(await count()).toBe(0);
});

it('enforces capacity and duplicates for manual additions; manual host removal also removes guests', async () => {
  await change(100, base.action);
  await change(100, { kind: 'add_guest', name: 'Player' });
  await change(10, { kind: 'manual_add', name: 'Manual' });
  expect((await change(10, { kind: 'manual_add', name: 'Manual' })).status).toBe('already_present');
  expect((await change(10, { kind: 'manual_add', name: 'Extra' })).status).toBe('full');
  const removed = await change(10, { kind: 'manual_remove', name: 'Player' });

  expect(removed).toMatchObject({ before: 3, after: 1 });
  expect((await history(true)).map((row) => row.actor_id)).toEqual(['10', '10']);
  expect((await change(10, { kind: 'manual_remove', name: 'Absent' })).status).toBe('not_present');
});

it('refuses ambiguous name removal instead of deleting multiple participants', async () => {
  await change(100, { kind: 'register', name: 'Same name' });
  await change(101, { kind: 'register', name: 'Same name' });
  expect((await change(10, { kind: 'manual_remove', name: 'Same name' })).status).toBe('ambiguous');
  expect(await count()).toBe(2);
  expect(await history(true)).toEqual([]);
});

it('revalidates role, organisation, topic, and source message inside the transaction', async () => {
  await expect(change(100, { kind: 'manual_add', name: 'Not admin' })).rejects.toThrow(
    'Access denied',
  );

  for (const source of [
    { ...base.source, topicId: 6 },
    { ...base.source, messageId: 78 },
    { ...base.source, chatId: -1002 },
  ]) {
    await expect(service.change({ ...base, source })).rejects.toThrow('unavailable');
  }

  const other = await organisations.create(1, 'Other', 20);

  await expect(service.change({ ...base, organisationId: other })).rejects.toThrow('unavailable');
  await organisations.setAdmin(10, org, 11, true);
  await change(11, { kind: 'manual_add', name: 'Approved' }, 'admin-action');
  await organisations.setAdmin(10, org, 11, false);
  await expect(
    change(11, { kind: 'manual_add', name: 'Approved' }, 'admin-action'),
  ).rejects.toThrow('Access denied');
  expect(await count()).toBe(1);
});

it('keeps history private and scoped, with bounded cursor pagination', async () => {
  await service.setCapacity({ ...base, actorId: 10 }, 30);

  for (let i = 0; i < 22; i++) {
    await change(100 + i, { kind: 'register', name: `Player ${i}` });
  }

  const first = await history();

  expect(first).toHaveLength(20);
  expect(await history(false, Number(first[19].id))).toHaveLength(2);
  await expect(service.history(org, base.eventId, 100, privateSource)).rejects.toThrow(
    'Access denied',
  );
  await expect(service.history(org, base.eventId, 10, base.source)).rejects.toThrow(
    'Private admin',
  );
  const other = await organisations.create(1, 'Other', 20);

  await organisations.bind(20, other, -2002, 0, 'Private', ['admin'], true);
  await expect(
    service.history(other, base.eventId, 20, { chatId: -2002, topicId: 0 }),
  ).rejects.toThrow('unavailable');
});

it('rolls back attendance and operation records if history persistence fails; retry remains possible', async () => {
  await pool.query(`CREATE FUNCTION reject_history() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Injected failure'; END $$;
    CREATE TRIGGER history_failure BEFORE INSERT ON attendance_history FOR EACH ROW EXECUTE FUNCTION reject_history();`);
  await expect(service.change(base)).rejects.toThrow('Injected failure');
  expect(await count()).toBe(0);
  expect((await pool.query('SELECT count(*) FROM attendance_operations')).rows[0].count).toBe('0');
  await pool.query('DROP TRIGGER history_failure ON attendance_history');
  expect((await service.change(base)).status).toBe('changed');
  expect(await history()).toHaveLength(1);
});

it('serialises capacity reductions with signups and never shrinks below attendance', async () => {
  await change(100, base.action);

  const results = await Promise.allSettled([
    change(101, { kind: 'register', name: 'Second' }),
    service.setCapacity({ ...base, actorId: 10 }, 1),
  ]);

  const maximum = (
    await pool.query('SELECT max_attendees FROM events WHERE id = $1', [base.eventId])
  ).rows[0].max_attendees;

  expect(await count()).toBeLessThanOrEqual(maximum);
  expect(results[0].status).toBe('fulfilled');
  await expect(service.setCapacity({ ...base, actorId: 10 }, 0)).rejects.toThrow(
    'Invalid capacity',
  );
  await expect(service.setCapacity({ ...base, actorId: 100 }, 10)).rejects.toThrow('Access denied');
});

it('enforces user uniqueness and guest-host integrity in PostgreSQL and protects retained history', async () => {
  await service.change(base);
  await expect(
    pool.query('INSERT INTO attendees (event_id, user_id, name) VALUES ($1, 100, $2)', [
      base.eventId,
      'Duplicate',
    ]),
  ).rejects.toMatchObject({ code: '23505' });
  await expect(
    pool.query('INSERT INTO attendees (event_id, guest_of_user_id, name) VALUES ($1, 999, $2)', [
      base.eventId,
      'Orphan',
    ]),
  ).rejects.toMatchObject({ code: '23503' });
  await change(100, { kind: 'unregister' });
  await expect(
    pool.query('DELETE FROM events WHERE id = $1', [base.eventId]),
  ).rejects.toMatchObject({ code: '23503' });
  expect(await history(true)).toHaveLength(1);
});

it('syncs personal nicknames across upcoming games and guests, preserves replays/history and falls back after clearing', async () => {
  const { PlayerProfileService } = await import('../../src/features/profiles/playerProfileService');
  const profiles = new PlayerProfileService(pool);

  await profiles.save(100, 'Vesper');
  await change(100, { kind: 'register', name: 'Telegram Name' }, 'nickname-signup');
  await change(100, { kind: 'add_guest', name: 'Telegram Name' });
  let rows = (
    await pool.query('SELECT name FROM attendees WHERE event_id=$1 ORDER BY id', [base.eventId])
  ).rows;

  expect(rows.map((r) => r.name)).toEqual(['Vesper', 'Vesper (+1)']);

  const revisionBefore = (
    await pool.query<{ revision: number }>('SELECT revision FROM events WHERE id=$1', [
      base.eventId,
    ])
  ).rows[0].revision;

  await profiles.save(100, 'New Vesper');
  expect(
    (
      await pool.query<{ revision: number }>('SELECT revision FROM events WHERE id=$1', [
        base.eventId,
      ])
    ).rows[0].revision,
  ).toBe(revisionBefore + 1);
  expect(
    (await change(100, { kind: 'register', name: 'Telegram Name' }, 'nickname-signup')).replayed,
  ).toBe(true);
  expect((await history()).map((r) => r.name)).toContain('Vesper');
  rows = (
    await pool.query('SELECT name FROM attendees WHERE event_id=$1 ORDER BY id', [base.eventId])
  ).rows;
  expect(rows.map((r) => r.name)).toEqual(['New Vesper', 'New Vesper (+1)']);
  await change(100, { kind: 'unregister' });
  await change(100, { kind: 'register', name: 'Telegram Name' });
  expect((await pool.query('SELECT name FROM attendees WHERE user_id=100')).rows[0].name).toBe(
    'New Vesper',
  );
  await change(100, { kind: 'unregister' });
  await profiles.save(100, null);
  await change(100, { kind: 'register', name: 'Telegram Name' });
  expect((await pool.query('SELECT name FROM attendees WHERE user_id=100')).rows[0].name).toBe(
    'Telegram Name',
  );
});

it('invalidates a pending attendance review after a nickname rename bumps the event revision', async () => {
  const { PlayerProfileService } = await import('../../src/features/profiles/playerProfileService');

  const { AttendanceReviewService } =
    await import('../../src/features/attendance/attendanceReviewService');
  const profiles = new PlayerProfileService(pool);
  const reviews = new AttendanceReviewService(pool);

  const actor = {
    organisationId: org,
    actorId: 100,
    chatId: -1001,
    topicId: 5,
    adminSource: false,
  };

  await change(100, { kind: 'register', name: 'Telegram Name' });
  await profiles.save(100, 'Vesper');

  const action = { kind: 'add_guest' as const, name: 'Telegram Name' };
  const review = await reviews.prepare(actor, 'Добавь гостя', base.eventId, action);

  await reviews.message(actor, review.id, 90);
  await profiles.save(100, 'Renamed');
  await expect(
    service.change({
      ...base,
      action,
      requestKey: `ai-attendance:${review.id}`,
      review: { id: review.id, actor, messageId: 90 },
    }),
  ).rejects.toThrow('устарел');
  expect(
    (
      await pool.query('SELECT name FROM attendees WHERE event_id=$1 AND user_id=100', [
        base.eventId,
      ])
    ).rows[0].name,
  ).toBe('Renamed');
});

it('isolates persisted profile prompts by actor, expires old input and preserves Unicode', async () => {
  const { PlayerProfileService } = await import('../../src/features/profiles/playerProfileService');
  const profiles = new PlayerProfileService(pool);

  await profiles.save(100, 'Vesper');
  await profiles.prompt(100, 77);
  expect(await profiles.submit(101, 77, 'Other')).toBe(false);
  expect(await profiles.submit(100, 78, 'Old')).toBe(false);
  expect(await profiles.submit(100, 77, 'Медведь')).toBe(true);
  expect(await profiles.submit(100, 77, 'Replay')).toBe(false);
  await profiles.prompt(100, 79);
  await pool.query(
    "UPDATE player_profiles SET input_expires_at=CURRENT_TIMESTAMP-INTERVAL '1 minute' WHERE user_id=100",
  );
  expect(await profiles.submit(100, 79, 'Expired')).toBe(false);
  expect((await profiles.get(100)).nickname).toBe('Медведь');
  await expect(
    pool.query('UPDATE player_profiles SET nickname=$1 WHERE user_id=100', ['a'.repeat(41)]),
  ).rejects.toMatchObject({ code: '23514' });
});

it('confirms scoped AI attendance once with nickname/capacity safeguards and rejects a foreign confirmation source', async () => {
  const { AttendanceReviewService } =
    await import('../../src/features/attendance/attendanceReviewService');
  const reviews = new AttendanceReviewService(pool);

  const actor = {
    organisationId: org,
    actorId: 100,
    chatId: -1001,
    topicId: 5,
    adminSource: false,
  };

  await pool.query("INSERT INTO player_profiles(user_id,nickname) VALUES (100,'Vesper')");
  const action = { kind: 'register' as const, name: 'Telegram Name' };
  const review = await reviews.prepare(actor, 'Запиши меня', base.eventId, action);

  await reviews.message(actor, review.id, 90);

  const request = {
    ...base,
    action,
    requestKey: `ai-attendance:${review.id}`,
    review: { id: review.id, actor, messageId: 90 },
  };

  await expect(
    service.change({ ...request, review: { ...request.review, actor: { ...actor, topicId: 6 } } }),
  ).rejects.toThrow();
  expect((await service.change(request)).status).toBe('changed');
  expect((await service.change(request)).replayed).toBe(true);
  expect((await pool.query('SELECT name FROM attendees WHERE user_id=100')).rows[0].name).toBe(
    'Vesper',
  );
  expect(await reviews.get(actor)).toBeUndefined();
});

it('rejects revoked administrators, stale event revisions, expired reviews and replaced removal targets', async () => {
  const { AttendanceReviewService } =
    await import('../../src/features/attendance/attendanceReviewService');
  const reviews = new AttendanceReviewService(pool);

  const actor = {
    organisationId: org,
    actorId: 10,
    chatId: 10,
    topicId: 0,
    privateChat: true,
    adminSource: true,
  };
  const action = { kind: 'manual_add' as const, name: 'Manual' };
  let review = await reviews.prepare(actor, 'Добавь Manual', base.eventId, action);

  await reviews.message(actor, review.id, 90);

  const request = () => ({
    ...base,
    actorId: 10,
    action,
    requestKey: `ai-attendance:${review.id}`,
    review: { id: review.id, actor, messageId: 90 },
  });

  await pool.query('UPDATE events SET revision=revision+1 WHERE id=$1', [base.eventId]);
  await expect(service.change(request())).rejects.toThrow('устарел');
  review = await reviews.prepare(actor, 'Добавь Manual', base.eventId, action);
  await reviews.message(actor, review.id, 90);
  await pool.query(
    "UPDATE attendance_reviews SET expires_at=CURRENT_TIMESTAMP-INTERVAL '1 minute'",
  );
  await expect(service.change(request())).rejects.toThrow('устарел');
  review = await reviews.prepare(actor, 'Добавь Manual', base.eventId, action);
  await reviews.message(actor, review.id, 90);
  await pool.query('DELETE FROM organisation_admins WHERE organisation_id=$1 AND user_id=10', [
    org,
  ]);
  await expect(service.change(request())).rejects.toThrow('Access denied');
  expect(await count()).toBe(0);
  await pool.query('INSERT INTO organisation_admins(organisation_id,user_id) VALUES ($1,10)', [
    org,
  ]);
  await change(100, { kind: 'register', name: 'Vesper' });
  const remove = { kind: 'manual_remove' as const, name: 'Vesper' };
  const removal = await reviews.prepare(actor, 'Удали Vesper', base.eventId, remove);

  await reviews.message(actor, removal.id, 91);
  await change(100, { kind: 'unregister' });
  await change(101, { kind: 'register', name: 'Vesper' });
  await expect(
    service.change({
      ...base,
      actorId: 10,
      action: remove,
      requestKey: `ai-attendance:${removal.id}`,
      review: { id: removal.id, actor, messageId: 91 },
    }),
  ).rejects.toThrow('Состав изменился');
  expect(await count()).toBe(1);
});

it('keeps participant AI choices within the registration destination and enforces capacity across concurrent reviews', async () => {
  const { AttendanceReviewService } =
    await import('../../src/features/attendance/attendanceReviewService');
  const reviews = new AttendanceReviewService(pool);

  const actor = {
    organisationId: org,
    actorId: 100,
    chatId: -1001,
    topicId: 5,
    adminSource: false,
  };

  await organisations.bind(10, org, -1003, 0, 'Other players', ['registrations'], false);

  const foreign = (
    await pool.query(
      "INSERT INTO events(organisation_id,chat_id,topic_id,message_id,description,max_attendees) VALUES ($1,-1003,0,88,'Other event',2) RETURNING id",
      [org],
    )
  ).rows[0].id;

  expect((await reviews.events(actor)).map((row) => row.id)).not.toContain(foreign);
  await expect(
    reviews.prepare(actor, 'Запиши меня', foreign, { kind: 'register', name: 'Name' }),
  ).rejects.toThrow('недоступна');
  await service.setCapacity({ ...base, actorId: 10 }, 1);
  const requests = [];

  for (const userId of [100, 101]) {
    const owner = { ...actor, actorId: userId };
    const action = { kind: 'register' as const, name: `User ${userId}` };
    const draft = await reviews.prepare(owner, 'Запиши меня', base.eventId, action);

    await reviews.message(owner, draft.id, 90);
    expect((await new AttendanceReviewService(pool).get(owner))?.id).toBe(draft.id);
    requests.push({
      ...base,
      actorId: userId,
      action,
      requestKey: `ai-attendance:${draft.id}`,
      review: { id: draft.id, actor: owner, messageId: 90 },
    });
  }

  const results = await Promise.all(requests.map((request) => service.change(request)));

  expect(results.map((row) => row.status).sort()).toEqual(['changed', 'full']);
  expect(await count()).toBe(1);
});
