import { renderEvent } from '../../src/services/eventDraftValues';
import type { EventPayload } from '../../src/services/eventDraftService';
import { Pool } from 'pg';
import { applyMigrations } from '../../src/db/migrations';
import { OrganisationService } from '../../src/services/organisationService';
import { EventDraftService, DraftActor } from '../../src/services/eventDraftService';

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
const service = new EventDraftService(pool);
const organisations = new OrganisationService(pool);
let actor: DraftActor;

const defaults = {
  startTime: '17:00',
  endTime: '22:00',
  price: 20,
  currency: 'CAD',
  payment: 'Synthetic payment',
  min: 2,
  max: 20,
  template: '{{venue}}: {{date}}',
};

const venue = {
  name: 'Test Hall',
  aliases: ['hall'],
  address: '1 Test Road',
  parking: 'Visitor spaces',
  contact: '@synthetic',
  defaults: { price: 25 },
};
const eventInput = { venue: 'hall', date: '2099-10-04' };

async function save(kind: 'defaults' | 'venue', input: unknown) {
  const draft = await service.prepare(actor, kind, input);

  return service.confirm(actor, draft.id);
}

async function seed() {
  await save('defaults', defaults);
  await save('venue', venue);
}

async function eventCount() {
  return Number((await pool.query('SELECT count(*) FROM events')).rows[0].count);
}

beforeEach(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await applyMigrations(pool);
  await organisations.bootstrapAppAdmin(1);
  const org = await organisations.create(1, 'Test', 10);

  actor = { organisationId: org, actorId: 10, chatId: -1002, topicId: 6 };
  await organisations.bind(10, org, -1002, 6, 'Admin', ['admin'], true);
  await organisations.bind(10, org, -1001, 5, 'Players', ['registrations'], false);
  await organisations.bind(10, org, -1001, 8, 'News', ['announcements'], false);
});
afterAll(() => pool.end());

it('saves settings only after actor confirmation, shows payment for review and rejects replay', async () => {
  const preview = await service.prepare(actor, 'defaults', defaults);

  expect(preview.text).toContain('Synthetic payment');
  expect((await service.configuration(actor)).defaults).toEqual({});
  await service.confirm(actor, preview.id);
  expect((await service.configuration(actor)).defaults).toEqual(defaults);
  await expect(service.confirm(actor, preview.id)).rejects.toThrow('подтверждён');
});
it('creates one event snapshot with explicit/venue/org precedence and no attendees or live post', async () => {
  await seed();
  const draft = await service.prepare(actor, 'event', { ...eventInput, settings: { max: 30 } });

  expect(draft.text).toContain('Players');
  expect(draft.text).toContain('News');
  expect(draft.text).toContain('2099-10-04');
  expect(await eventCount()).toBe(0);
  const result = await service.confirm(actor, draft.id);
  const event = (await pool.query('SELECT * FROM events WHERE id = $1', [result.eventId])).rows[0];

  expect(event.message_id).toBeNull();
  expect(event.starts_at.toISOString()).toBe(event.snapshot.snapshot.startsAt);
  expect(event.ends_at.toISOString()).toBe(event.snapshot.snapshot.endsAt);
  expect(event.snapshot.snapshot.settings).toMatchObject({
    price: 25,
    max: 30,
    payment: 'Synthetic payment',
  });
  expect(event.snapshot.announcements[0].topic_id).toBe(8);
  expect((await pool.query('SELECT count(*) FROM attendees')).rows[0].count).toBe('0');
  await save('venue', { ...venue, parking: 'Changed later', defaults: { price: 40 } });
  await save('defaults', { payment: 'New synthetic payment' });
  expect(
    (await pool.query('SELECT snapshot FROM events WHERE id = $1', [result.eventId])).rows[0]
      .snapshot,
  ).toEqual(event.snapshot);
});
it('serialises concurrent confirmations to exactly one event', async () => {
  await seed();
  const draft = await service.prepare(actor, 'event', eventInput);

  const results = await Promise.allSettled([
    service.confirm(actor, draft.id),
    new EventDraftService(pool).confirm(actor, draft.id),
  ]);

  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
  expect(await eventCount()).toBe(1);
});
it('rejects changed settings, expired drafts and destination changes before confirmation', async () => {
  await seed();
  let draft = await service.prepare(actor, 'event', eventInput);

  await save('defaults', { price: 30 });
  await expect(service.confirm(actor, draft.id)).rejects.toThrow('устарел');
  draft = await service.prepare(actor, 'event', eventInput);
  await pool.query(
    "UPDATE admin_drafts SET expires_at = CURRENT_TIMESTAMP - INTERVAL '1 second' WHERE id = $1",
    [draft.id],
  );
  await expect(service.confirm(actor, draft.id)).rejects.toThrow('устарел');
  draft = await service.prepare(actor, 'event', eventInput);
  await organisations.bind(
    10,
    actor.organisationId,
    -1001,
    8,
    'Renamed news',
    ['announcements'],
    false,
  );
  await expect(service.confirm(actor, draft.id)).rejects.toThrow('устарел');
  expect(await eventCount()).toBe(0);
});
it('rejects other actors, unapproved topics, revoked roles and cross-organisation draft/destination IDs', async () => {
  await seed();
  await organisations.setAdmin(10, actor.organisationId, 11, true);
  const draft = await service.prepare(actor, 'event', eventInput);

  await expect(service.confirm({ ...actor, actorId: 11 }, draft.id)).rejects.toThrow('недоступен');
  await expect(service.confirm({ ...actor, topicId: 0 }, draft.id)).rejects.toThrow('admin');
  const other = await organisations.create(1, 'Other', 20);

  await organisations.bind(20, other, -2002, 0, 'Other admin', ['admin'], true);
  await organisations.bind(
    20,
    other,
    -2001,
    0,
    'Other players',
    ['registrations', 'announcements'],
    false,
  );
  const otherActor = { organisationId: other, actorId: 20, chatId: -2002, topicId: 0 };

  await expect(service.confirm(otherActor, draft.id)).rejects.toThrow('недоступен');

  const foreignId = (await organisations.destinations(20, other)).find(
    (d) => d.chat_id === '-2001',
  )!.id;

  await expect(
    service.prepare(actor, 'event', { ...eventInput, registrationId: foreignId }),
  ).rejects.toThrow('registrationId');
  await expect(
    service.prepare(actor, 'event', { ...eventInput, announcementIds: [foreignId] }),
  ).rejects.toThrow('недоступно');
  expect((await service.configuration(otherActor)).venues).toEqual([]);
  await expect(service.settings({ ...actor, actorId: 20 })).rejects.toThrow('права');
  await organisations.setAdmin(11, actor.organisationId, 10, false);
  await expect(service.confirm(actor, draft.id)).rejects.toThrow('права');
});
it('asks for missing defaults, unknown or ambiguous venues and multiple registration destinations', async () => {
  await save('venue', venue);
  await expect(service.prepare(actor, 'event', eventInput)).rejects.toThrow('startTime');
  await save('defaults', defaults);
  await expect(
    service.prepare(actor, 'event', { ...eventInput, venue: 'Unknown' }),
  ).rejects.toThrow('не найдена');
  await save('venue', { ...venue, name: 'Second Hall' });
  await expect(service.prepare(actor, 'event', eventInput)).rejects.toThrow('неоднозначно');
  await organisations.bind(
    10,
    actor.organisationId,
    -1001,
    9,
    'Second players',
    ['registrations'],
    false,
  );
  await expect(
    service.prepare(actor, 'event', { ...eventInput, venue: 'Test Hall' }),
  ).rejects.toThrow('registrationId');
});
it('requires an explicit next-day end date for overnight events and rejects past starts', async () => {
  await seed();
  await expect(
    service.prepare(actor, 'event', {
      ...eventInput,
      settings: { startTime: '22:00', endTime: '02:00' },
    }),
  ).rejects.toThrow('endDate');

  const draft = await service.prepare(actor, 'event', {
    ...eventInput,
    endDate: '2099-10-05',
    settings: { startTime: '22:00', endTime: '02:00' },
    announcementIds: [],
  });

  expect(draft.text).toContain('5 октября 2099');
  expect(draft.text).toContain('🕐 22:00–02:00 (Toronto)');
  await expect(
    service.prepare(actor, 'event', { ...eventInput, date: '2000-01-01' }),
  ).rejects.toThrow('будущем');
});
it('rolls back confirmation if saving the event fails and permits retry', async () => {
  await seed();
  const draft = await service.prepare(actor, 'event', eventInput);

  await pool.query(`CREATE FUNCTION reject_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Injected failure'; END $$;
    CREATE TRIGGER event_failure BEFORE INSERT ON events FOR EACH ROW EXECUTE FUNCTION reject_event();`);
  await expect(service.confirm(actor, draft.id)).rejects.toThrow('Injected failure');
  expect(
    (await pool.query('SELECT confirmed_at FROM admin_drafts WHERE id = $1', [draft.id])).rows[0]
      .confirmed_at,
  ).toBeNull();
  await pool.query('DROP TRIGGER event_failure ON events');
  expect((await service.confirm(actor, draft.id)).eventId).not.toBeNull();
  expect(await eventCount()).toBe(1);
});

it('shows readable defaults and venue previews and one exact generated registration body', async () => {
  const settings = await service.prepare(actor, 'defaults', defaults);

  expect(settings.text).toContain('💳 Оплата: Synthetic payment');
  expect(settings.text).not.toContain('"startTime"');
  await service.confirm(actor, settings.id);
  const place = await service.prepare(actor, 'venue', venue);

  expect(place.text).toContain('📍 Test Hall');
  expect(place.text).toContain('Альтернативные названия: hall');
  expect(place.text).not.toContain('"defaults"');
  await service.confirm(actor, place.id);
  const preview = await service.prepare(actor, 'event', eventInput);
  const { eventId } = await service.confirm(actor, preview.id);

  const event = (await pool.query('SELECT description,snapshot FROM events WHERE id=$1', [eventId]))
    .rows[0];

  expect(preview.text.split(event.description)).toHaveLength(2);
  expect(preview.text).toContain('4 октября 2099');
  expect(event.description).toBe(renderEvent(event.snapshot.snapshot));
  expect(
    (
      await pool.query(
        "SELECT body FROM event_publications WHERE event_id=$1 AND kind='registration'",
        [eventId],
      )
    ).rows[0].body,
  ).toBe(event.description);
  expect(await service.settings(actor)).toContain('Настройки организации:');
  expect(await service.settings(actor)).not.toContain('"aliases"');
});

it('retains old reviewed draft text and recognises legacy generated text when preparing a later edit', async () => {
  await seed();
  const preview = await service.prepare(actor, 'event', eventInput);

  const draft = (await pool.query('SELECT payload FROM admin_drafts WHERE id=$1', [preview.id]))
    .rows[0].payload;

  delete draft.event.snapshot.presentationVersion;
  await pool.query('UPDATE admin_drafts SET payload=$1 WHERE id=$2', [draft, preview.id]);
  const { eventId } = await service.confirm(actor, preview.id);

  const row = (
    await pool.query<{ snapshot: EventPayload; description: string }>(
      'SELECT snapshot,description FROM events WHERE id=$1',
      [eventId],
    )
  ).rows[0];

  expect(row.description).toContain('Дата: 2099-10-04');
  expect(row.description).not.toContain('🗓');
  expect((await service.editable(actor, eventId!)).registrationText).toBeUndefined();

  const edit = await service.prepare(actor, 'edit', {
    eventId,
    revision: 0,
    settings: { price: 30 },
  });

  await service.confirm(actor, edit.id);

  const updated = (await pool.query('SELECT description FROM events WHERE id=$1', [eventId]))
    .rows[0].description;

  expect(updated).toContain('💰 Стоимость: 30 CAD');
  expect(updated).toContain('🗓');
});

it('keeps length checks after interpolating user templates into formatted messages', async () => {
  await seed();
  const name = 'N'.repeat(100);

  await save('venue', { ...venue, name, aliases: [] });
  await expect(
    service.prepare(actor, 'event', {
      venue: name,
      date: eventInput.date,
      settings: { template: '{{venue}}'.repeat(30) },
    }),
  ).rejects.toThrow('Текст события слишком длинный');
  await expect(
    service.prepare(actor, 'event', {
      venue: name,
      date: eventInput.date,
      settings: { announcementTemplate: '{{venue}}'.repeat(35) },
    }),
  ).rejects.toThrow('Текст анонса слишком длинный');
});
