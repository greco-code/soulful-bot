import { DraftActor } from '../../src/types/scope';
import { renderEvent, renderAnnouncement } from '../../src/features/events/eventDraftValues';
import type { EventPayload } from '../../src/features/events/eventDraftTypes';
import { Pool } from 'pg';
import { applyMigrations } from '../../src/db/migrations';
import { OrganisationService } from '../../src/features/organisations/organisationService';
import { EventDraftService } from '../../src/features/events/eventDraftService';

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
  defaults: {},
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
afterEach(() => jest.restoreAllMocks());

it('preserves exact defaults, venue, event and edit preview copy during structural changes', async () => {
  await seed();
  const configuration = await service.prepare(actor, 'defaults', { price: 25 });
  const location = await service.prepare(actor, 'venue', venue);
  const creation = await service.prepare(actor, 'event', eventInput);
  const confirmed = await service.confirm(actor, creation.id);

  if (!confirmed.eventId) {
    throw new Error('Missing confirmed event');
  }

  const editable = await service.editable(actor, confirmed.eventId);

  const editing = await service.prepare(actor, 'edit', {
    ...editable,
    settings: { ...defaults, price: 25 },
  });

  expect({
    defaults: configuration.text,
    venue: location.text,
    event: creation.text,
    edit: editing.text,
  }).toMatchInlineSnapshot(`
    {
      "defaults": "Новые параметры клуба:
    🕐 Начало: 5:00 PM
    🕐 Конец: 10:00 PM
    💰 Стоимость: 25
    Валюта: CAD
    💳 Оплата: Synthetic payment
    👥 Минимум: 2
    👥 Максимум: 20
    Шаблон события: {{venue}}: {{date}}
    Текст анонса: по умолчанию
    Ссылка в анонсе: по умолчанию",
      "edit": "Превью изменений

    📝 Пост регистрации
    Куда: Players
    ────────────
    Test Hall: 4 октября 2099

    🕐 Воскресенье, 4 октября 2099, 5:00 PM–10:00 PM

    📍 Адрес: 1 Test Road

    💰 Стоимость: $25 CAD

    🚗 Visitor spaces

    ☎️ @synthetic

    Synthetic payment
    ────────────

    ⚙️ Настройки
    Участников: от 2 до 20

    Закрепления
    ➖ Пост регистрации
    ➖ Анонс

    Уведомления
    ✅ Анонсы → News
    🔕 Минимум набран
    🔕 Меньше минимума",
      "event": "Превью события

    📝 Пост регистрации
    Куда: Players
    ────────────
    Test Hall: 4 октября 2099

    🕐 Воскресенье, 4 октября 2099, 5:00 PM–10:00 PM

    📍 Адрес: 1 Test Road

    💰 Стоимость: $20 CAD

    🚗 Visitor spaces

    ☎️ @synthetic

    Synthetic payment
    ────────────

    📣 Анонс
    Куда: News
    ────────────
    📣 Регистрация открыта!

    🗓 Воскресенье, 4 октября 2099
    🕐 5:00 PM
    📍 Test Hall
    ────────────

    ⚙️ Настройки
    Участников: от 2 до 20

    Закрепления
    ➖ Пост регистрации
    ➖ Анонс

    Уведомления
    ✅ Анонсы → News
    🔕 Минимум набран
    🔕 Меньше минимума",
      "venue": "Сохранить/заменить площадку:
    📍 Test Hall
    Адрес: 1 Test Road

    Альтернативные названия: hall

    🚗 Паркинг: Visitor spaces

    ☎️ Контакт: @synthetic

    Обычное время:
    🕐 Начало: наследуется от клуба
    🕐 Конец: наследуется от клуба",
    }
  `);
});

it('ignores old venue financial overrides, snapshots event overrides and keeps another organisation isolated', async () => {
  await seed();
  await pool.query('UPDATE venues SET defaults=$1 WHERE organisation_id=$2', [
    {
      startTime: '18:00',
      endTime: '23:00',
      price: 0,
      payment: 'Old venue payment',
      min: 1,
      max: 3,
    },
    actor.organisationId,
  ]);
  await save('defaults', {
    template: 'Записываемся!',
    min: 12,
    max: 25,
    payment: 'Payment ${{price}} {{currency}}\n\nEmail для перевода:\n\npayment@example.test',
  });
  expect((await service.configuration(actor)).venues[0].defaults).toEqual({
    startTime: '18:00',
    endTime: '23:00',
  });
  const preview = await service.prepare(actor, 'event', { ...eventInput, settings: { price: 30 } });
  const { eventId } = await service.confirm(actor, preview.id);

  const row = (await pool.query('SELECT description,snapshot FROM events WHERE id=$1', [eventId]))
    .rows[0];

  expect(row.description).toContain('💰 Стоимость: $30 CAD');
  expect(row.description).toContain('Payment $30 CAD');
  expect(row.description).not.toMatch(/Минимум|Максимум|Old venue/);
  expect(preview.text).toContain('Участников: от 12 до 25');
  const other = await organisations.create(1, 'Other', 20);

  const otherActor = {
    organisationId: other,
    actorId: 20,
    chatId: 20,
    topicId: 0,
    privateChat: true,
  };

  expect((await service.configuration(otherActor)).defaults).toEqual({});
  await expect(service.prepare(otherActor, 'event', eventInput)).rejects.toThrow('не найдена');
  await expect(
    service.prepare(actor, 'venue', { ...venue, defaults: { price: 1 } }),
  ).rejects.toThrow('только время начала и окончания');
});

it('confirms previously reviewed version-2 drafts with their exact old body and announcement', async () => {
  await seed();
  const preview = await service.prepare(actor, 'event', eventInput);

  const payload = (await pool.query('SELECT payload FROM admin_drafts WHERE id=$1', [preview.id]))
    .rows[0].payload as { kind: 'event'; event: EventPayload };

  payload.event.snapshot.presentationVersion = 2;
  const expected = renderEvent(payload.event.snapshot);

  await pool.query('UPDATE admin_drafts SET payload=$1 WHERE id=$2', [payload, preview.id]);
  const { eventId } = await service.confirm(actor, preview.id);

  const body = (await pool.query('SELECT description FROM events WHERE id=$1', [eventId])).rows[0]
    .description;

  expect(body).toBe(expected);
  expect(body).toContain('💰 Стоимость: 20 CAD');
  expect(
    (
      await pool.query(
        "SELECT body FROM event_publications WHERE event_id=$1 AND kind='announcement'",
        [eventId],
      )
    ).rows[0].body,
  ).toBe(renderAnnouncement(payload.event.snapshot));
  expect((await service.editable(actor, eventId!)).registrationText).toBeUndefined();
});

it('persists inferred dates and venue hours in reviewed snapshots without replacing explicit hours', async () => {
  jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-08T16:00:00Z'));
  await seed();
  await save('venue', { ...venue, defaults: { startTime: '18:00', endTime: '23:00' } });
  const preview = await service.prepare(actor, 'event', { venue: 'hall', date: '11.10' });

  expect(preview.text).toContain('11 октября 2026');
  expect(preview.text).toContain('6:00 PM–11:00 PM');
  expect(preview.text).not.toContain('(по Торонто)');
  const { eventId } = await service.confirm(actor, preview.id);

  const saved = (await pool.query('SELECT snapshot FROM events WHERE id=$1', [eventId])).rows[0]
    .snapshot;

  expect(saved.snapshot).toMatchObject({
    date: '2026-10-11',
    endDate: '2026-10-11',
    settings: { startTime: '18:00', endTime: '23:00' },
  });

  const explicit = await service.prepare(actor, 'event', {
    venue: 'hall',
    date: '12/10',
    settings: { startTime: '19:00' },
  });

  expect(explicit.text).toContain('7:00 PM–11:00 PM');
  expect(explicit.text).not.toContain('(по Торонто)');
});

it('resolves overnight end dates from the inferred start year and finds leap-year dates', async () => {
  jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-30T16:00:00Z'));
  await seed();

  const overnight = await service.prepare(actor, 'event', {
    venue: 'hall',
    date: '31-12',
    endDate: '1.1',
    settings: { startTime: '22:00', endTime: '02:00' },
  });

  const payload = (await pool.query('SELECT payload FROM admin_drafts WHERE id=$1', [overnight.id]))
    .rows[0].payload;

  expect(payload.event.snapshot).toMatchObject({ date: '2026-12-31', endDate: '2027-01-01' });
  const leap = await service.prepare(actor, 'event', { venue: 'hall', date: '29.02' });

  expect(leap.text).toContain('29 февраля 2028');
  await expect(service.prepare(actor, 'event', { venue: 'hall', date: '31.04' })).rejects.toThrow();
});

it('rejects passed starts both at preview and confirmation without creating publication intents', async () => {
  const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-08T20:59:00Z'));

  await seed();
  const preview = await service.prepare(actor, 'event', { venue: 'hall', date: '8.10' });

  clock.mockReturnValue(Date.parse('2026-10-08T21:00:00Z'));
  await expect(service.confirm(actor, preview.id)).rejects.toThrow('будущем');
  await expect(service.prepare(actor, 'event', { venue: 'hall', date: '8.10' })).rejects.toThrow(
    'будущем',
  );
  expect(await eventCount()).toBe(0);
  expect((await pool.query('SELECT count(*) FROM event_publications')).rows[0].count).toBe('0');
});

it('rejects moving future events into the past but allows corrections to already-started events', async () => {
  const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-08T16:00:00Z'));

  await seed();

  const { eventId } = await service.confirm(
    actor,
    (await service.prepare(actor, 'event', eventInput)).id,
  );

  await expect(
    service.prepare(actor, 'edit', { eventId, revision: 0, date: '2026-10-07' }),
  ).rejects.toThrow('будущем');
  clock.mockReturnValue(Date.parse('2099-10-04T22:00:00Z'));

  const correction = await service.prepare(actor, 'edit', {
    eventId,
    revision: 0,
    settings: { price: 30 },
  });

  await service.confirm(actor, correction.id);

  const updated = (await pool.query('SELECT revision,snapshot FROM events WHERE id=$1', [eventId]))
    .rows[0];

  expect(updated.revision).toBe(1);
  expect(updated.snapshot.snapshot.settings.price).toBe(30);
});

it('revalidates an edited start time at confirmation while the original event is still future', async () => {
  const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2099-10-02T16:00:00Z'));

  await seed();

  const { eventId } = await service.confirm(
    actor,
    (await service.prepare(actor, 'event', eventInput)).id,
  );
  const edit = await service.prepare(actor, 'edit', { eventId, revision: 0, date: '2099-10-03' });

  clock.mockReturnValue(Date.parse('2099-10-03T21:00:00Z'));
  await expect(service.confirm(actor, edit.id)).rejects.toThrow('будущем');

  const original = (await pool.query('SELECT revision,snapshot FROM events WHERE id=$1', [eventId]))
    .rows[0];

  expect(original.revision).toBe(0);
  expect(original.snapshot.snapshot.date).toBe(eventInput.date);
});

it('saves settings only after actor confirmation, shows payment for review and rejects replay', async () => {
  const preview = await service.prepare(actor, 'defaults', defaults);

  expect(preview.text).toContain('Synthetic payment');
  expect((await service.configuration(actor)).defaults).toEqual({});
  await service.confirm(actor, preview.id);
  expect((await service.configuration(actor)).defaults).toEqual(defaults);
  await expect(service.confirm(actor, preview.id)).rejects.toThrow('подтверждён');
});
it('creates one event snapshot with shared defaults and event overrides and no attendees or live post', async () => {
  await seed();
  const draft = await service.prepare(actor, 'event', { ...eventInput, settings: { max: 30 } });

  expect(draft.text).not.toContain('Регистрация: Players');
  expect(draft.text).toContain('📣 Анонс');
  expect(draft.text).toContain('────────────');
  expect(draft.text).not.toContain('Проверьте все данные');
  expect(draft.text).toContain('4 октября 2099');
  expect(await eventCount()).toBe(0);
  const result = await service.confirm(actor, draft.id);
  const event = (await pool.query('SELECT * FROM events WHERE id = $1', [result.eventId])).rows[0];

  expect(event.message_id).toBeNull();
  expect(event.starts_at.toISOString()).toBe(event.snapshot.snapshot.startsAt);
  expect(event.ends_at.toISOString()).toBe(event.snapshot.snapshot.endsAt);
  expect(event.snapshot.snapshot.settings).toMatchObject({
    price: 20,
    max: 30,
    payment: 'Synthetic payment',
  });
  expect(event.snapshot.announcements[0].topic_id).toBe(8);
  expect((await pool.query('SELECT count(*) FROM attendees')).rows[0].count).toBe('0');
  await save('venue', { ...venue, parking: 'Changed later', defaults: { startTime: '18:00' } });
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
  ).rejects.toThrow('чат регистрации');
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
  await expect(service.prepare(actor, 'event', eventInput)).rejects.toThrow('время начала');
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
  ).rejects.toThrow('чат регистрации');
});
it('requires an explicit next-day end date for overnight events and rejects past starts', async () => {
  await seed();
  await expect(
    service.prepare(actor, 'event', {
      ...eventInput,
      settings: { startTime: '22:00', endTime: '02:00' },
    }),
  ).rejects.toThrow('дату окончания');

  const draft = await service.prepare(actor, 'event', {
    ...eventInput,
    endDate: '2099-10-05',
    settings: { startTime: '22:00', endTime: '02:00' },
    announcementIds: [],
  });

  expect(draft.text).toContain('5 октября 2099');
  expect(draft.text).toContain('10:00 PM');
  expect(draft.text).toContain('2:00 AM');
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
  expect(await service.settings(actor)).toContain('Настройки клуба:');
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

  expect(row.description).toContain('Дата: 4 октября 2099, 5:00 PM');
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

  expect(updated).toContain('💰 Стоимость: $30 CAD');
  expect(updated).toContain('🕐');
});

it('keeps a legacy description change when a later structured edit changes another field', async () => {
  await seed();

  const created = await service.prepare(actor, 'event', {
    ...eventInput,
    registrationText: 'Original custom text',
  });
  const { eventId } = await service.confirm(actor, created.id);

  await pool.query(
    'UPDATE events SET description=$1,revision=revision+1 WHERE id=$2 AND organisation_id=$3',
    ['Revised custom text', eventId, actor.organisationId],
  );

  const editable = await service.editable(actor, eventId!);

  expect(editable.registrationText).toBe('Revised custom text');

  const directEdit = await service.prepare(actor, 'edit', {
    eventId,
    revision: editable.revision,
    settings: { price: 30 },
  });

  expect(directEdit.text).toContain('Revised custom text');

  await service.confirm(actor, directEdit.id);

  expect(
    (await pool.query('SELECT description FROM events WHERE id=$1', [eventId])).rows[0].description,
  ).toBe('Revised custom text');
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

it('confirms a one-off free location without saving a venue or changing shared defaults and preserves it on edit', async () => {
  await seed();

  const preview = await service.prepare(actor, 'event', {
    venue: 'High Park',
    oneOffVenue: {
      name: 'High Park',
      address: 'High Park',
      aliases: [],
      parking: '',
      contact: '',
      defaults: {},
    },
    date: '2099-10-18',
    settings: { price: 0, startTime: '18:00', endTime: '21:00' },
  });
  const { eventId } = await service.confirm(actor, preview.id);

  const saved = (await pool.query('SELECT snapshot FROM events WHERE id=$1', [eventId])).rows[0]
    .snapshot.snapshot;

  expect(saved.venue.address).toBe('High Park');
  expect(saved.settings.price).toBe(0);
  expect((await service.configuration(actor)).venues).toHaveLength(1);
  expect((await service.configuration(actor)).defaults.price).toBe(20);
  const editable = await service.editable(actor, eventId!);

  const edit = await service.prepare(actor, 'edit', {
    ...editable,
    settings: { ...saved.settings, endTime: '22:00' },
  });

  await service.confirm(actor, edit.id);
  expect(
    (await pool.query('SELECT snapshot FROM events WHERE id=$1', [eventId])).rows[0].snapshot
      .snapshot.venue.address,
  ).toBe('High Park');
  await expect(
    service.prepare(actor, 'event', {
      venue: 'High Park',
      venueId: 1,
      oneOffVenue: saved.venue,
      date: '2099-10-18',
    }),
  ).rejects.toThrow('одно место');
});

it('uses the organisation default venue and its hours only when creation omits a venue', async () => {
  await seed();
  await save('venue', {
    ...venue,
    name: 'High Park',
    address: '50 High Park Ave',
    aliases: [],
    defaults: { startTime: '17:00', endTime: '22:00' },
  });
  const saved = (await pool.query("SELECT id FROM venues WHERE name='High Park'")).rows[0];

  await pool.query('UPDATE organisations SET default_venue_id=$1 WHERE id=$2', [
    saved.id,
    actor.organisationId,
  ]);
  expect((await service.configuration(actor)).defaultVenueId).toBe(saved.id);
  const implicit = await service.prepare(actor, 'event', { date: '2099-10-04' });

  expect(implicit.text).toContain('50 High Park Ave');
  expect(implicit.text).toContain('5:00 PM–10:00 PM');
  expect(implicit.text).not.toContain('(по Торонто)');
  const explicit = await service.prepare(actor, 'event', eventInput);

  expect(explicit.text).toContain('1 Test Road');
  await expect(
    service.prepare(actor, 'event', { venue: 'Unknown place', date: '2099-10-04' }),
  ).rejects.toThrow();
});

it('retains an existing event venue when an edit omits it despite a different organisation default', async () => {
  await seed();

  const created = await service.confirm(
    actor,
    (await service.prepare(actor, 'event', eventInput)).id,
  );

  await save('venue', { ...venue, name: 'High Park', address: '50 High Park Ave', aliases: [] });
  await pool.query(
    "UPDATE organisations SET default_venue_id=(SELECT id FROM venues WHERE name='High Park') WHERE id=$1",
    [actor.organisationId],
  );

  const edited = await service.prepare(actor, 'edit', {
    eventId: created.eventId,
    revision: (await service.editable(actor, created.eventId!)).revision,
    date: '2099-10-05',
  });

  expect(edited.text).toContain('1 Test Road');
  expect(edited.text).not.toContain('50 High Park Ave');
});

it('P15-BUG-01: time-edit preview re-renders a legacy 24h auto post with the new 12-hour schedule', async () => {
  await seed();

  const created = await service.prepare(actor, 'event', {
    ...eventInput,
    date: '2099-01-03',
    settings: { startTime: '18:00', endTime: '23:00' },
  });
  const { eventId } = await service.confirm(actor, created.id);

  const saved = (
    await pool.query('SELECT snapshot, description FROM events WHERE id=$1', [eventId])
  ).rows[0] as { snapshot: EventPayload; description: string };

  const legacy = saved.description
    .replace('6:00 PM–11:00 PM', '18:00–23:00')
    .replace(/🕐 ([^\n]+)/u, '🕐 $1 (по Торонто)');

  expect(legacy).toContain('18:00–23:00 (по Торонто)');

  await pool.query('UPDATE events SET description=$1 WHERE id=$2', [legacy, eventId]);

  const editable = await service.editable(actor, eventId!);

  expect(editable.registrationText).toBeUndefined();

  const preview = await service.prepare(actor, 'edit', {
    ...editable,
    settings: { ...(editable.settings as object), startTime: '20:00', endTime: '23:00' },
  });

  expect(preview.text).toContain('8:00 PM–11:00 PM');
  expect(preview.text).not.toContain('18:00–23:00');
  expect(preview.text).not.toContain('(по Торонто)');

  const payload = (await pool.query('SELECT payload FROM admin_drafts WHERE id=$1', [preview.id]))
    .rows[0].payload as { event: EventPayload };

  expect(payload.event.registrationText).toBeUndefined();
});

it('does not assign a default venue when editing a legacy event without a snapshot', async () => {
  await seed();

  const created = await service.confirm(
    actor,
    (await service.prepare(actor, 'event', eventInput)).id,
  );

  await pool.query('UPDATE events SET snapshot=NULL WHERE id=$1', [created.eventId]);
  await pool.query(
    'UPDATE organisations SET default_venue_id=(SELECT id FROM venues WHERE organisation_id=$1 LIMIT 1) WHERE id=$1',
    [actor.organisationId],
  );
  const editable = await service.editable(actor, created.eventId!);

  await expect(
    service.prepare(actor, 'edit', { ...editable, date: '2099-10-05' }),
  ).rejects.toThrow();
});
