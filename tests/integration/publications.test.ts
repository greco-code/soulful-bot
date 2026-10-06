import { Pool } from 'pg';
import { GrammyError, type Api } from 'grammy';
import { applyMigrations } from '../../src/db/migrations';
import { OrganisationService } from '../../src/services/organisationService';
import { EventDraftService, DraftActor } from '../../src/services/eventDraftService';
import { PublicationService } from '../../src/services/publicationService';
import { AttendanceService } from '../../src/services/attendanceService';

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
const drafts = new EventDraftService(pool);
const service = new PublicationService(pool);
const sendMessage = jest.fn<ReturnType<Api['sendMessage']>, Parameters<Api['sendMessage']>>();
const api = { sendMessage };
let actor: DraftActor;
let messageId: number;

const defaults = {
  startTime: '17:00',
  endTime: '22:00',
  price: 20,
  currency: 'CAD',
  payment: 'Synthetic payment',
  min: 2,
  max: 20,
  announcementTemplate: 'Запись открыта: {{date}} <{{venue}}>!',
  announcementLink: true,
};

const venue = {
  name: 'Test Hall',
  aliases: [],
  address: '1 Test Road',
  parking: '',
  contact: '',
  defaults: {},
};

async function prepare(input: Record<string, unknown> = {}) {
  const preview = await drafts.prepare(actor, 'event', {
    venue: 'Test Hall',
    date: '2099-10-04',
    ...input,
  });
  const result = await drafts.confirm(actor, preview.id);

  if (!result.eventId) {
    throw new Error('Missing event');
  }

  return { eventId: result.eventId, preview };
}

const error = (code: number, retry_after?: number) =>
  new GrammyError(
    'test',
    {
      ok: false,
      error_code: code,
      description: 'Synthetic rejection',
      parameters: { retry_after },
    },
    'sendMessage',
    {},
  );

beforeEach(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await applyMigrations(pool);
  await organisations.bootstrapAppAdmin(1);
  const org = await organisations.create(1, 'Test', 10);

  actor = { organisationId: org, actorId: 10, chatId: -1002, topicId: 6 };
  await organisations.bind(10, org, -1002, 6, 'Admin', ['admin'], true);
  await organisations.bind(10, org, -1001, 5, 'Players', ['registrations'], false);
  await organisations.bind(10, org, -1001, 8, 'News', ['announcements'], false);
  await organisations.bind(10, org, -1003, 0, 'Other news', ['announcements'], false);

  for (const [kind, input] of [
    ['defaults', defaults],
    ['venue', venue],
  ] as const) {
    const preview = await drafts.prepare(actor, kind, input);

    await drafts.confirm(actor, preview.id);
  }

  messageId = 70;
  sendMessage.mockReset().mockImplementation(async (chatId, body) => ({
    message_id: ++messageId,
    date: 0,
    chat: { id: Number(chatId), type: 'supergroup', title: 'Test' },
    text: body,
  }));
});
afterAll(() => pool.end());

it('persists the event and destinations before any send, then publishes registration before one announcement per destination', async () => {
  const { eventId, preview } = await prepare();

  expect(sendMessage).not.toHaveBeenCalled();
  expect((await service.status(actor, eventId)).destinations.map((d) => d.state)).toEqual([
    'pending',
    'pending',
    'pending',
  ]);
  expect(preview.text).toContain('Запись открыта: 2099-10-04 <Test Hall>!');
  const result = await service.publish(actor, eventId, api);

  expect(result.destinations.map((d) => d.state)).toEqual(['sent', 'sent', 'sent']);
  expect(sendMessage.mock.calls[0][0]).toBe('-1001');
  expect(sendMessage.mock.calls[0][2]).toMatchObject({
    message_thread_id: 5,
    reply_markup: expect.anything(),
  });
  expect(sendMessage.mock.calls[1]).toEqual([
    '-1001',
    'Запись открыта: 2099-10-04 <Test Hall>!\n\nhttps://t.me/c/1/5/71',
    expect.objectContaining({ message_thread_id: 8 }),
  ]);
  expect(sendMessage.mock.calls[2][2]?.message_thread_id).toBeUndefined();
  expect(sendMessage.mock.calls[1][2]?.parse_mode).toBeUndefined();
  const event = (await pool.query('SELECT message_id FROM events WHERE id=$1', [eventId])).rows[0];

  expect(event.message_id).toBe('71');
  expect((await drafts.confirm(actor, preview.id)).eventId).toBe(eventId);
  await new PublicationService(pool).publish(actor, eventId, api);
  expect(sendMessage).toHaveBeenCalledTimes(3);
});
it('publishes new announcements for a new event without editing or resending the previous ones', async () => {
  const first = await prepare();

  await service.publish(actor, first.eventId, api);
  const saved = await service.status(actor, first.eventId);

  const second = await prepare({
    date: '2099-10-11',
    settings: { announcementLink: false, announcementTemplate: 'Next Sunday is open!' },
  });

  await service.publish(actor, second.eventId, api);
  expect(sendMessage).toHaveBeenCalledTimes(6);
  expect(sendMessage.mock.calls[4][1]).toBe('Next Sunday is open!');
  expect(await service.status(actor, first.eventId)).toEqual(saved);
});
it('retries only a definitely rejected destination while preserving successful sends', async () => {
  const { eventId } = await prepare();
  const normal = sendMessage.getMockImplementation()!;

  sendMessage.mockImplementationOnce(normal).mockRejectedValueOnce(error(403));
  const first = await service.publish(actor, eventId, api);

  expect(first.destinations.map((d) => d.state)).toEqual(['sent', 'failed', 'sent']);
  expect(
    (await service.publish(actor, eventId, api)).destinations.every((d) => d.state === 'sent'),
  ).toBe(true);
  expect(sendMessage).toHaveBeenCalledTimes(4);
  expect(sendMessage.mock.calls[3][2]?.message_thread_id).toBe(8);
});
it.each([new Error('timeout'), error(500)])(
  'does not retry uncertain registration sends or send announcements after them',
  async (failure) => {
    const { eventId } = await prepare();

    sendMessage.mockRejectedValueOnce(failure);
    expect((await service.publish(actor, eventId, api)).destinations.map((d) => d.state)).toEqual([
      'uncertain',
      'pending',
      'pending',
    ]);
    await new PublicationService(pool).publish(actor, eventId, api);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  },
);
it('honours retry_after and leaves announcements pending until registration is confirmed', async () => {
  const { eventId } = await prepare();

  sendMessage.mockRejectedValueOnce(error(429, 120));
  expect((await service.publish(actor, eventId, api)).destinations.map((d) => d.state)).toEqual([
    'failed',
    'pending',
    'pending',
  ]);
  await service.publish(actor, eventId, api);
  expect(sendMessage).toHaveBeenCalledTimes(1);
  await pool.query(
    "UPDATE event_publications SET retry_at=CURRENT_TIMESTAMP - INTERVAL '1 second' WHERE event_id=$1",
    [eventId],
  );
  expect(
    (await service.publish(actor, eventId, api)).destinations.every((d) => d.state === 'sent'),
  ).toBe(true);
  expect(sendMessage).toHaveBeenCalledTimes(4);
});
it('permits only one sender when concurrent publishers claim the same event', async () => {
  const { eventId } = await prepare();

  await Promise.all([
    service.publish(actor, eventId, api),
    new PublicationService(pool).publish(actor, eventId, api),
  ]);
  await service.publish(actor, eventId, api);
  expect(sendMessage).toHaveBeenCalledTimes(3);
});
it('preserves an uncertain send after Telegram success followed by a database failure', async () => {
  const { eventId } = await prepare();

  await pool.query(`CREATE FUNCTION reject_sent() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.state='sent' THEN RAISE EXCEPTION 'Injected failure'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER reject_sent BEFORE UPDATE ON event_publications FOR EACH ROW EXECUTE FUNCTION reject_sent();`);
  await expect(service.publish(actor, eventId, api)).rejects.toThrow('Injected failure');
  expect((await service.status(actor, eventId)).destinations.map((d) => d.state)).toEqual([
    'sending',
    'pending',
    'pending',
  ]);
  await pool.query('DROP TRIGGER reject_sent ON event_publications');
  await new PublicationService(pool).publish(actor, eventId, api);
  expect(sendMessage).toHaveBeenCalledTimes(1);
  expect(
    (await pool.query('SELECT message_id FROM events WHERE id=$1', [eventId])).rows[0].message_id,
  ).toBeNull();
});
it('revalidates source, organisation, current role and destination purpose before sending', async () => {
  const { eventId } = await prepare();

  await expect(service.publish({ ...actor, actorId: 20 }, eventId, api)).rejects.toThrow(
    'недоступно',
  );
  await expect(service.publish({ ...actor, topicId: 0 }, eventId, api)).rejects.toThrow(
    'недоступно',
  );
  const other = await organisations.create(1, 'Other', 20);

  await organisations.bind(20, other, -2001, 0, 'Other admin', ['admin'], true);
  await expect(
    service.publish(
      { organisationId: other, actorId: 20, chatId: -2001, topicId: 0 },
      eventId,
      api,
    ),
  ).rejects.toThrow('недоступно');
  await organisations.bind(
    10,
    actor.organisationId,
    -1001,
    5,
    'Former players',
    ['announcements'],
    false,
  );
  expect((await service.publish(actor, eventId, api)).destinations[0]).toMatchObject({
    state: 'failed',
    error_code: 'destination_changed',
  });
  expect(sendMessage).not.toHaveBeenCalled();
});
it('never reposts known deleted registrations and retains attendance/history', async () => {
  const { eventId } = await prepare();

  await service.publish(actor, eventId, api);
  const attendance = new AttendanceService(pool);

  const request = {
    organisationId: actor.organisationId,
    eventId,
    actorId: 100,
    requestKey: 'signup',
    source: { chatId: -1001, topicId: 5, messageId: 71 },
    action: { kind: 'register' as const, name: 'Player' },
  };

  await attendance.change(request);
  const before = await service.status(actor, eventId);

  await pool.query('UPDATE events SET registration_deleted=TRUE WHERE id=$1', [eventId]);
  expect((await service.publish(actor, eventId, api)).deleted).toBe(true);
  expect(sendMessage).toHaveBeenCalledTimes(3);
  expect((await service.status(actor, eventId)).destinations).toEqual(before.destinations);
  expect((await pool.query('SELECT count(*) FROM attendees')).rows[0].count).toBe('1');
  expect((await pool.query('SELECT count(*) FROM attendance_history')).rows[0].count).toBe('1');
  await expect(attendance.change({ ...request, requestKey: 'late' })).rejects.toThrow(
    'unavailable',
  );
});
it('makes legacy event creation idempotent and binds buttons without a follow-up markup edit', async () => {
  const legacy = { ...actor, chatId: -1001, topicId: 5 };

  const ids = await Promise.all([
    service.createLegacy(legacy, '<Night>', 20, 'telegram:999:1'),
    service.createLegacy(legacy, '<Night>', 20, 'telegram:999:1'),
  ]);

  expect(ids[0]).toBe(ids[1]);
  await service.publish(legacy, ids[0], api);
  expect(sendMessage).toHaveBeenCalledTimes(1);
  expect(sendMessage.mock.calls[0][1]).toBe('<Night>');
  expect(sendMessage.mock.calls[0][2]?.reply_markup).toMatchObject({
    inline_keyboard: expect.any(Array),
  });
});
it('does not enqueue publications when saving the confirmed event transaction fails', async () => {
  const draft = await drafts.prepare(actor, 'event', { venue: 'Test Hall', date: '2099-10-04' });

  await pool.query(`CREATE FUNCTION reject_queue() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Injected queue failure'; END $$;
    CREATE TRIGGER reject_queue BEFORE INSERT ON event_publications FOR EACH ROW EXECUTE FUNCTION reject_queue();`);
  await expect(drafts.confirm(actor, draft.id)).rejects.toThrow('Injected queue failure');
  expect((await pool.query('SELECT count(*) FROM events')).rows[0].count).toBe('0');
  expect((await pool.query('SELECT count(*) FROM event_publications')).rows[0].count).toBe('0');
  expect(
    (await pool.query('SELECT confirmed_at FROM admin_drafts WHERE id=$1', [draft.id])).rows[0]
      .confirmed_at,
  ).toBeNull();
});

it('blocks revoked publishers even after their event was confirmed', async () => {
  const { eventId, preview } = await prepare();

  await organisations.setAdmin(10, actor.organisationId, 11, true);
  await organisations.setAdmin(11, actor.organisationId, 10, false);
  await expect(service.publish(actor, eventId, api)).rejects.toThrow('недоступно');
  await expect(drafts.confirm(actor, preview.id)).rejects.toThrow('права');
  expect(sendMessage).not.toHaveBeenCalled();
});
it('never resends an uncertain announcement while allowing independent destinations to finish', async () => {
  const { eventId } = await prepare();
  const normal = sendMessage.getMockImplementation()!;

  sendMessage.mockImplementationOnce(normal).mockRejectedValueOnce(new Error('timeout'));
  expect((await service.publish(actor, eventId, api)).destinations.map((d) => d.state)).toEqual([
    'sent',
    'uncertain',
    'sent',
  ]);
  await service.publish(actor, eventId, api);
  expect(sendMessage).toHaveBeenCalledTimes(3);
});
it('requires an opt-out of links for basic groups and rejects oversized rendered announcements', async () => {
  await organisations.bind(
    10,
    actor.organisationId,
    -123,
    0,
    'Basic group',
    ['registrations'],
    false,
  );
  const destinations = await organisations.destinations(10, actor.organisationId);
  const registrationId = destinations.find((d) => d.chat_id === '-123')!.id;

  await expect(prepare({ registrationId })).rejects.toThrow('Ссылка доступна');
  const basic = await prepare({ registrationId, settings: { announcementLink: false } });

  await service.publish(actor, basic.eventId, api);
  expect(sendMessage.mock.calls[1][1]).not.toContain('https://');
  const updatedVenue = await drafts.prepare(actor, 'venue', { ...venue, name: 'Long'.repeat(25) });

  await drafts.confirm(actor, updatedVenue.id);
  await expect(
    prepare({
      venue: 'Long'.repeat(25),
      registrationId,
      settings: { announcementLink: false, announcementTemplate: '{{venue}}'.repeat(50) },
    }),
  ).rejects.toThrow('слишком длинный');
});
