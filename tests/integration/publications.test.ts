import { DraftActor } from '../../src/types/scope';
import { PinService } from '../../src/features/delivery/pinService';
import { DeliveryWorker } from '../../src/features/delivery/deliveryWorker';

jest.mock('../../src/utils/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}));
import { NotificationService } from '../../src/features/delivery/notificationService';
import { refreshRoster } from '../../src/features/delivery/rosterDelivery';
import { Pool } from 'pg';
import { GrammyError, type Api } from 'grammy';
import { applyMigrations } from '../../src/db/migrations';
import { OrganisationService } from '../../src/features/organisations/organisationService';
import { EventDraftService } from '../../src/features/events/eventDraftService';
import { PublicationService } from '../../src/features/delivery/publicationService';
import { AttendanceService } from '../../src/features/attendance/attendanceService';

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
const getChat = jest.fn<ReturnType<Api['getChat']>, Parameters<Api['getChat']>>();
const api = { sendMessage, getChat };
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
  getChat.mockReset().mockResolvedValue({
    id: -1002,
    type: 'supergroup',
    title: 'Admins',
    accent_color_id: 0,
    max_reaction_count: 0,
  });
  sendMessage.mockReset().mockImplementation(async (chatId, body) => ({
    message_id: ++messageId,
    date: 0,
    chat: { id: Number(chatId), type: 'supergroup', title: 'Test' },
    text: body,
  }));
});
afterAll(() => pool.end());

it('rejects stale reviewed publication retries before re-enabling work or sending Telegram messages', async () => {
  const { eventId } = await prepare();
  const config = await drafts.configuration(actor);

  await service.publish(actor, eventId, api);
  sendMessage.mockClear();

  await pool.query(
    "UPDATE event_publications SET pin_state='failed',pin_error_code='pin_permission_missing' WHERE event_id=$1",
    [eventId],
  );
  await drafts.confirm(
    actor,
    (await drafts.prepare(actor, 'edit', { eventId, revision: 0, settings: { price: 25 } })).id,
  );
  await expect(
    service.publish(actor, eventId, api, { settingsRevision: config.revision, eventRevision: 0 }),
  ).rejects.toThrow('изменились');
  expect(sendMessage).not.toHaveBeenCalled();
  expect(
    (
      await pool.query('SELECT DISTINCT pin_state FROM event_publications WHERE event_id=$1', [
        eventId,
      ])
    ).rows,
  ).toEqual([{ pin_state: 'failed' }]);
  await service.publish(actor, eventId, api, {
    settingsRevision: config.revision,
    eventRevision: 1,
  });
  expect(sendMessage).not.toHaveBeenCalled();
  await service.publish(actor, eventId, api, {
    settingsRevision: config.revision,
    eventRevision: 1,
  });
  expect(sendMessage).not.toHaveBeenCalled();
});

it('blocks private alerts when the saved destination became public and permits explicit retry after privacy is restored', async () => {
  const { eventId, change } = await alertSetup();

  await change(20, 'register');
  await change(20, 'add_guest');
  getChat.mockResolvedValue({
    id: -1002,
    type: 'supergroup',
    title: 'Admins',
    username: 'now_public',
    accent_color_id: 0,
    max_reaction_count: 0,
  });
  await service.recover(api);
  expect(sendMessage).not.toHaveBeenCalled();
  expect(
    (await service.status(actor, eventId)).destinations.find((d) => d.kind === 'minimum_reached'),
  ).toMatchObject({ state: 'failed', error_code: 'destination_not_private' });
  getChat.mockResolvedValue({
    id: -1002,
    type: 'supergroup',
    title: 'Admins',
    accent_color_id: 0,
    max_reaction_count: 0,
  });
  await service.publish(actor, eventId, api);
  expect(sendMessage).toHaveBeenCalledTimes(1);
});

it('fails closed on unknown destination visibility without creating an uncertain-send outcome', async () => {
  const { eventId, change } = await alertSetup();

  await change(20, 'register');
  await change(20, 'add_guest');
  getChat.mockRejectedValue(new Error('Visibility lookup unavailable'));
  await service.recover(api);
  expect(sendMessage).not.toHaveBeenCalled();
  expect(
    (await service.status(actor, eventId)).destinations.find((d) => d.kind === 'minimum_reached'),
  ).toMatchObject({ state: 'failed', error_code: 'visibility_check_failed' });
});

it('honours visibility-lookup rate limits before retrying a private alert', async () => {
  const { eventId, change } = await alertSetup();

  await change(20, 'register');
  await change(20, 'add_guest');
  getChat.mockRejectedValueOnce(error(429, 60));
  await service.recover(api);
  expect(sendMessage).not.toHaveBeenCalled();
  expect(
    (await service.status(actor, eventId)).destinations.find((d) => d.kind === 'minimum_reached'),
  ).toMatchObject({ state: 'failed', error_code: 'telegram_429' });
  expect(await service.nextRetry()).toBeInstanceOf(Date);
  await service.recover(api);
  expect(getChat).toHaveBeenCalledTimes(1);
});

it('retains the new template, escaped participant names, guest nesting and bold totals during roster refresh', async () => {
  const { eventId, change, message } = await alertSetup();

  await change(20, 'register');
  await change(20, 'add_guest');

  const editMessageText = jest
    .fn<ReturnType<Api['editMessageText']>, Parameters<Api['editMessageText']>>()
    .mockResolvedValue(true);
  const getChatMember = jest.fn().mockResolvedValue({ user: { username: '<synthetic>' } });
  const db = await pool.connect();

  try {
    await refreshRoster(
      db,
      { editMessageText, getChatMember },
      eventId,
      actor.organisationId,
      -1001,
      message,
    );
  } finally {
    db.release();
  }

  expect(editMessageText.mock.calls[0][2]).toContain('💰Стоимость $20 CAD');
  expect(editMessageText.mock.calls[0][2]).toContain('1. Player 20 (@&lt;synthetic&gt;)');
  expect(editMessageText.mock.calls[0][2]).toContain("└─ Player 20's +1");
  expect(editMessageText.mock.calls[0][2]).toContain('<b>Всего участников: 2</b>');
  expect(editMessageText.mock.calls[0][2]).not.toContain('Максимум:');
});

it('refreshes a full long-name roster successfully without shortening stored names or event instructions', async () => {
  const description = 'x'.repeat(2500);
  const { eventId } = await prepare({ registrationText: description, settings: { max: 25 } });

  await service.publish(actor, eventId, api);

  for (let i = 0; i < 25; i++) {
    await pool.query('INSERT INTO attendees(event_id,name) VALUES ($1,$2)', [
      eventId,
      `${String(i).padStart(2, '0')}${'A'.repeat(98)}`,
    ]);
  }

  await pool.query('UPDATE events SET roster_dirty=TRUE WHERE id=$1', [eventId]);

  const editMessageText = jest
    .fn<ReturnType<Api['editMessageText']>, Parameters<Api['editMessageText']>>()
    .mockResolvedValue(true);
  const event = (await pool.query('SELECT message_id FROM events WHERE id=$1', [eventId])).rows[0];
  const db = await pool.connect();

  try {
    await refreshRoster(
      db,
      { editMessageText, getChatMember: jest.fn() },
      eventId,
      actor.organisationId,
      -1001,
      Number(event.message_id),
    );
  } finally {
    db.release();
  }

  const body = String(editMessageText.mock.calls[0][2]);

  expect(body.length).toBeLessThanOrEqual(4096);
  expect(body).toContain(description);
  expect(body).toContain('Всего участников: 25');
  expect(
    (await pool.query('SELECT roster_dirty FROM events WHERE id=$1', [eventId])).rows[0]
      .roster_dirty,
  ).toBe(false);
  expect(
    (
      await pool.query('SELECT length(name) AS length FROM attendees WHERE event_id=$1', [eventId])
    ).rows.every((row) => row.length === 100),
  ).toBe(true);
});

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
  await pool.query(
    "UPDATE telegram_chat_limits SET retry_at=CURRENT_TIMESTAMP - INTERVAL '1 second'",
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

const notifications = new NotificationService(pool);

async function alertSetup() {
  await organisations.bind(
    10,
    actor.organisationId,
    -1002,
    9,
    'Private alerts',
    ['notifications'],
    true,
  );

  const destination = (await organisations.destinations(10, actor.organisationId)).find(
    (d) => d.topic_id === 9,
  )!;

  await notifications.configure(actor, null, {
    minimum_reached: { enabled: true, destinationIds: [destination.id] },
    below_minimum: { enabled: true, destinationIds: [destination.id] },
  });
  const { eventId } = await prepare();

  await service.publish(actor, eventId, api);

  const message = (await pool.query('SELECT message_id FROM events WHERE id=$1', [eventId])).rows[0]
    .message_id;
  const attendance = new AttendanceService(pool);

  const change = (
    id: number,
    kind: 'register' | 'unregister' | 'add_guest',
    key = `${kind}:${id}`,
  ) =>
    attendance.change({
      organisationId: actor.organisationId,
      eventId,
      actorId: id,
      requestKey: key,
      source: { chatId: -1001, topicId: 5, messageId: Number(message) },
      action: kind === 'unregister' ? { kind } : { kind, name: `Player ${id}` },
    });

  sendMessage.mockClear();

  return { eventId, change, destination, message: Number(message) };
}

it('queues only minimum crossings atomically, including guests and cancellation details; restart sends once', async () => {
  const { eventId, change } = await alertSetup();

  await change(20, 'register');
  await change(20, 'add_guest');
  await change(20, 'add_guest'); // replay
  await change(21, 'register'); // unchanged threshold state
  await change(20, 'unregister'); // host and guest leave: 3 -> 1

  const queued = (await service.status(actor, eventId)).destinations.filter((d) =>
    d.kind.includes('minimum'),
  );

  expect(queued.map((d) => d.kind)).toEqual(['minimum_reached', 'below_minimum']);
  expect(queued[0].body).toMatch(/^🟢 Минимум участников набран\n\n/);
  expect(queued[1].body).toMatch(/^🔴 Участников меньше минимума\n\n/);
  expect(queued[1].body).toContain('Участников: 1 / минимум 2');
  expect(queued[1].body).toContain("Вышел: Player 20's +1");
  await new PublicationService(pool).recover(api);
  await new PublicationService(pool).recover(api);
  expect(sendMessage).toHaveBeenCalledTimes(2);
  expect(
    sendMessage.mock.calls.every((call) => call[0] === '-1002' && call[2]?.message_thread_id === 9),
  ).toBe(true);
});

it('rolls back attendance and history if notification intent cannot be saved', async () => {
  const { eventId, change } = await alertSetup();

  await change(20, 'register');
  await pool.query(`CREATE FUNCTION reject_alert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF NEW.kind='minimum_reached' THEN RAISE EXCEPTION 'synthetic'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER reject_alert BEFORE INSERT ON event_publications FOR EACH ROW EXECUTE FUNCTION reject_alert()`);
  await expect(change(21, 'register')).rejects.toThrow('synthetic');
  expect(
    (await pool.query('SELECT count(*) FROM attendees WHERE event_id=$1', [eventId])).rows[0].count,
  ).toBe('1');
  expect(
    (await pool.query('SELECT count(*) FROM attendance_history WHERE event_id=$1', [eventId]))
      .rows[0].count,
  ).toBe('1');
});

it('cancels unsent alerts on disable, never replays them on re-enable, and supports event overrides', async () => {
  const { eventId, change } = await alertSetup();

  await change(20, 'register');
  await change(21, 'register');

  const selected = (await notifications.configure(actor, null)).effective.minimum_reached
    .destinationIds;

  await notifications.configure(actor, null, { minimum_reached: { enabled: true } });
  expect(
    (await notifications.configure(actor, null)).effective.minimum_reached.destinationIds,
  ).toEqual(selected);
  await notifications.configure(actor, eventId, { minimum_reached: { enabled: false } });
  await notifications.configure(actor, eventId, { minimum_reached: { enabled: true } });
  await service.recover(api);
  expect(sendMessage).not.toHaveBeenCalled();
  expect(
    (await service.status(actor, eventId)).destinations.find((d) => d.kind === 'minimum_reached')
      ?.state,
  ).toBe('cancelled');
  await notifications.configure(actor, null, { below_minimum: { enabled: false } });
  await notifications.configure(actor, eventId, { below_minimum: { enabled: true } });
  await change(21, 'unregister');
  await service.recover(api);
  expect(sendMessage).toHaveBeenCalledTimes(1);
});

it('rejects foreign events, foreign destinations, public alert destinations and unauthorised settings', async () => {
  const { eventId } = await alertSetup();

  const news = (await organisations.destinations(10, actor.organisationId)).find(
    (d) => d.name === 'News',
  )!;

  await expect(
    notifications.configure(actor, null, { minimum_reached: { destinationIds: [news.id] } }),
  ).rejects.toThrow();
  await expect(notifications.configure({ ...actor, actorId: 50 }, eventId, {})).rejects.toThrow();
  await expect(notifications.configure({ ...actor, topicId: 0 }, eventId, {})).rejects.toThrow();
  const second = await organisations.create(1, 'Foreign', 10);

  await organisations.bind(
    10,
    second,
    -10099,
    0,
    'Foreign admin',
    ['admin', 'notifications'],
    true,
  );
  const foreign = (await organisations.destinations(10, second))[0];

  await expect(
    notifications.configure(actor, null, { minimum_reached: { destinationIds: [foreign.id] } }),
  ).rejects.toThrow();
  await expect(
    notifications.configure(
      { ...actor, organisationId: second, chatId: -10099, topicId: 0 },
      eventId,
      {},
    ),
  ).rejects.toThrow();
});

it('revalidates alert destination privacy/purpose at delivery and parks permission failures', async () => {
  const { change, destination } = await alertSetup();

  await change(20, 'register');
  await change(21, 'register');
  await organisations.bind(
    10,
    actor.organisationId,
    Number(destination.chat_id),
    destination.topic_id,
    destination.name,
    ['admin'],
    true,
  );
  await service.recover(api);
  expect(sendMessage).not.toHaveBeenCalled();
  expect(await service.nextRetry()).toBeNull();
});

it('respects organisation announcement selection in previews and cancels queued announcements without rewriting sent messages', async () => {
  const news = (await organisations.destinations(10, actor.organisationId)).find(
    (d) => d.name === 'News',
  )!;

  await notifications.configure(actor, null, { announcement: { destinationIds: [news.id] } });
  const first = await prepare();

  expect(first.preview.text).not.toContain('Other news');
  await notifications.configure(actor, first.eventId, { announcement: { enabled: false } });
  await service.recover(api);
  expect(sendMessage).toHaveBeenCalledTimes(1);
  await notifications.configure(actor, first.eventId, { announcement: { enabled: true } });
  await service.recover(api);
  expect(sendMessage).toHaveBeenCalledTimes(1);
  const second = await prepare();

  await service.recover(api);
  expect(sendMessage).toHaveBeenCalledTimes(3);
  expect(
    (await service.status(actor, second.eventId)).destinations.every((d) => d.state === 'sent'),
  ).toBe(true);
});

it('recovers pending publication after restart, delays rate-limited chats and never retries uncertain sends', async () => {
  const { eventId } = await prepare();

  sendMessage.mockRejectedValueOnce(error(429, 60));
  await service.recover(api);
  await service.recover(api);
  expect(sendMessage).toHaveBeenCalledTimes(1);
  expect((await service.nextRetry())!.getTime()).toBeGreaterThan(Date.now());
  await pool.query(
    "UPDATE telegram_chat_limits SET retry_at=CURRENT_TIMESTAMP-INTERVAL '1 second'",
  );
  await pool.query("UPDATE event_publications SET retry_at=CURRENT_TIMESTAMP-INTERVAL '1 second'");
  sendMessage.mockRejectedValueOnce(new Error('timeout'));
  await new PublicationService(pool).recover(api);
  await service.recover(api);
  expect(sendMessage).toHaveBeenCalledTimes(2);
  expect(await service.nextRetry()).toBeNull();
  expect((await service.status(actor, eventId)).destinations[0].state).toBe('uncertain');
});

it('does not repeatedly retry permanent Telegram rejections automatically', async () => {
  await prepare();
  sendMessage.mockRejectedValueOnce(error(403));
  await service.recover(api);
  await service.recover(api);
  expect(sendMessage).toHaveBeenCalledTimes(1);
  expect(await service.nextRetry()).toBeNull();
});

it('serialises roster edits with attendance so the final edit contains the latest roster', async () => {
  const { eventId, change, message } = await alertSetup();

  await change(20, 'register');
  let release!: () => void;
  let started!: () => void;

  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });

  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });

  const editMessageText = jest
    .fn<ReturnType<Api['editMessageText']>, Parameters<Api['editMessageText']>>()
    .mockImplementationOnce(async () => {
      started();
      await gate;

      return true;
    })
    .mockResolvedValue(true);
  const getChatMember = jest.fn().mockRejectedValue(new Error('Not available'));
  const first = await pool.connect();

  const updating = refreshRoster(
    first,
    { editMessageText, getChatMember },
    eventId,
    actor.organisationId,
    -1001,
    message,
  );

  await entered;
  const addition = change(21, 'register');

  release();
  await updating;
  first.release();
  await addition;
  const second = await pool.connect();

  try {
    await refreshRoster(
      second,
      { editMessageText, getChatMember },
      eventId,
      actor.organisationId,
      -1001,
      message,
    );
    await refreshRoster(
      second,
      { editMessageText, getChatMember },
      eventId,
      actor.organisationId,
      -1001,
      message,
    );
  } finally {
    second.release();
  }

  expect(editMessageText).toHaveBeenCalledTimes(2);
  expect(editMessageText.mock.calls[1][2]).toContain('Player 21');
  expect(editMessageText.mock.calls[1][2]).toContain('Всего участников: 2');
  expect(
    (await pool.query('SELECT roster_dirty FROM events WHERE id=$1', [eventId])).rows[0]
      .roster_dirty,
  ).toBe(false);
});

it('retains failed roster edits for safe retry and treats a missing post as terminal without losing attendance', async () => {
  const { eventId, change, message } = await alertSetup();

  await change(20, 'register');

  const editMessageText = jest
    .fn<ReturnType<Api['editMessageText']>, Parameters<Api['editMessageText']>>()
    .mockRejectedValueOnce(error(429, 60))
    .mockRejectedValueOnce(
      new GrammyError(
        'test',
        {
          ok: false,
          error_code: 400,
          description: 'Bad Request: message to edit not found',
        },
        'editMessageText',
        {},
      ),
    );
  const getChatMember = jest.fn().mockRejectedValue(new Error('Not available'));
  const client = await pool.connect();

  try {
    await refreshRoster(
      client,
      { editMessageText, getChatMember },
      eventId,
      actor.organisationId,
      -1001,
      message,
    );
    await refreshRoster(
      client,
      { editMessageText, getChatMember },
      eventId,
      actor.organisationId,
      -1001,
      message,
    );
    expect(editMessageText).toHaveBeenCalledTimes(1);
    expect(
      (await pool.query('SELECT roster_dirty FROM events WHERE id=$1', [eventId])).rows[0]
        .roster_dirty,
    ).toBe(true);
    await pool.query(
      "UPDATE telegram_chat_limits SET retry_at=CURRENT_TIMESTAMP-INTERVAL '1 second'",
    );
    await pool.query("UPDATE events SET roster_retry_at=CURRENT_TIMESTAMP-INTERVAL '1 second'");
    await refreshRoster(
      client,
      { editMessageText, getChatMember },
      eventId,
      actor.organisationId,
      -1001,
      message,
    );
  } finally {
    client.release();
  }

  expect(
    (
      await pool.query('SELECT registration_deleted, roster_dirty FROM events WHERE id=$1', [
        eventId,
      ])
    ).rows[0],
  ).toEqual({ registration_deleted: true, roster_dirty: false });
  expect(
    (await pool.query('SELECT count(*) FROM attendees WHERE event_id=$1', [eventId])).rows[0].count,
  ).toBe('1');
});

it('allows reviewed per-event announcement and alert overrides before immediate publication', async () => {
  await notifications.configure(actor, null, { announcement: { enabled: false } });

  const news = (await organisations.destinations(10, actor.organisationId)).find(
    (d) => d.name === 'News',
  )!;

  const { eventId, preview } = await prepare({
    notifications: { announcement: { enabled: true, destinationIds: [news.id] } },
  });

  expect(preview.text).toContain('✅ Анонсы');
  expect(preview.text).not.toContain('Other news');
  await service.recover(api);
  expect(sendMessage).toHaveBeenCalledTimes(2);
  expect((await notifications.configure(actor, eventId)).effective.announcement.enabled).toBe(true);
  await expect(
    prepare({ notifications: { minimum_reached: { destinationIds: [news.id] } } }),
  ).rejects.toThrow();
});

it('queues one crossing under concurrent signups and counts manual players', async () => {
  const { eventId, change, message } = await alertSetup();

  await Promise.all([change(20, 'register'), change(21, 'register'), change(22, 'register')]);
  expect(
    (await service.status(actor, eventId)).destinations.filter((d) => d.kind === 'minimum_reached'),
  ).toHaveLength(1);
  await change(20, 'unregister');
  await change(21, 'unregister');
  await new AttendanceService(pool).change({
    organisationId: actor.organisationId,
    eventId,
    actorId: 10,
    requestKey: 'manual',
    source: { chatId: -1001, topicId: 5, messageId: message },
    action: { kind: 'manual_add', name: 'Manual player' },
  });

  const alerts = (await service.status(actor, eventId)).destinations.filter(
    (d) => d.kind === 'minimum_reached',
  );

  expect(alerts).toHaveLength(2);
  expect(alerts[1].body).toContain('Добавлен: Manual player');
});

it('recovers a persisted dirty roster with a new worker and leaves it clean', async () => {
  const { eventId, change } = await alertSetup();

  await change(20, 'register');
  let edited!: () => void;

  const completed = new Promise<void>((resolve) => {
    edited = resolve;
  });

  const editMessageText = jest
    .fn<ReturnType<Api['editMessageText']>, Parameters<Api['editMessageText']>>()
    .mockImplementation(async () => {
      edited();

      return true;
    });
  const getChatMember = jest.fn().mockRejectedValue(new Error('Unavailable'));
  const worker = new DeliveryWorker(pool, { sendMessage, editMessageText, getChatMember, getChat });

  worker.wake();
  await completed;
  await worker.stop();
  expect(editMessageText).toHaveBeenCalledTimes(1);
  expect(
    (await pool.query('SELECT roster_dirty FROM events WHERE id=$1', [eventId])).rows[0]
      .roster_dirty,
  ).toBe(false);
});

it('reports parked roster failures and allows an authorised explicit retry', async () => {
  const { eventId } = await alertSetup();

  await pool.query('UPDATE events SET roster_dirty=TRUE, roster_attempts=5 WHERE id=$1', [eventId]);
  expect((await service.status(actor, eventId)).roster).toBe('failed');
  await expect(service.publish({ ...actor, actorId: 999 }, eventId, api)).rejects.toThrow();
  expect((await service.status(actor, eventId)).roster).toBe('failed');
  await service.publish(actor, eventId, api);
  expect((await service.status(actor, eventId)).roster).toBe('pending');
  expect(sendMessage).not.toHaveBeenCalled();
});

// Pinning is independent of message delivery and is safe to recover after restart.
const pins = new PinService(pool);

const pinApi: import('../../src/features/delivery/pinService').PinApi = {
  getMe: jest.fn(),
  getChat: jest.fn(),
  getChatMember: jest.fn(),
  pinChatMessage: jest.fn(),
};

function resetPins() {
  jest.mocked(pinApi.getMe).mockReset().mockResolvedValue({
    id: 999,
    is_bot: true,
    first_name: 'Test',
    username: 'test_bot',
    can_join_groups: true,
    can_read_all_group_messages: true,
    supports_inline_queries: false,
    can_connect_to_business: false,
    has_main_web_app: false,
  });
  jest.mocked(pinApi.getChat).mockReset().mockResolvedValue({
    id: -1001,
    type: 'supergroup',
    title: 'Test',
    accent_color_id: 0,
    max_reaction_count: 0,
  });
  jest
    .mocked(pinApi.getChatMember)
    .mockReset()
    .mockResolvedValue({
      status: 'creator',
      is_anonymous: false,
      user: { id: 999, is_bot: true, first_name: 'Test' },
    });
  jest.mocked(pinApi.pinChatMessage).mockReset().mockResolvedValue(true);
}

it('leaves pinning off by default and applies reviewed per-event overrides independently', async () => {
  resetPins();
  const first = await prepare();

  await service.publish(actor, first.eventId, { ...api, ...pinApi });
  expect(pinApi.pinChatMessage).not.toHaveBeenCalled();
  await pins.configure(actor, null, { registration: true, announcement: true });
  const second = await prepare({ pins: { registration: false } });

  expect(second.preview.text).toContain('➖ Пост регистрации\n📌 Анонс');
  await service.publish(actor, second.eventId, { ...api, ...pinApi });
  expect(pinApi.pinChatMessage).toHaveBeenCalledTimes(2);
  expect(
    (await service.status(actor, second.eventId)).destinations.map((d) => d.pin_state),
  ).toEqual([null, 'pinned', 'pinned']);
});

it('persists pin intent with the successful send and recovers silently without another send', async () => {
  resetPins();
  await pins.configure(actor, null, { registration: true });
  const { eventId } = await prepare();

  await service.publish(actor, eventId, api);
  expect((await service.status(actor, eventId)).destinations[0].pin_state).toBe('pending');
  await new PinService(pool).recover(pinApi);
  await pins.recover(pinApi);
  expect(sendMessage).toHaveBeenCalledTimes(3);
  expect(pinApi.pinChatMessage).toHaveBeenCalledTimes(1);
  expect(pinApi.pinChatMessage).toHaveBeenCalledWith(
    '-1001',
    71,
    { disable_notification: true },
    expect.anything(),
  );
});

it('reports missing pin permission separately and explicit retry pins without resending the post', async () => {
  resetPins();
  jest
    .mocked(pinApi.getChatMember)
    .mockResolvedValue({ status: 'member', user: { id: 999, is_bot: true, first_name: 'Test' } });
  await pins.configure(actor, null, { registration: true });
  const { eventId } = await prepare();

  const failed = await service.publish(actor, eventId, { ...api, ...pinApi });

  expect(failed.destinations[0]).toMatchObject({
    state: 'sent',
    pin_state: 'failed',
    pin_error_code: 'pin_permission_missing',
  });
  expect(pinApi.pinChatMessage).not.toHaveBeenCalled();
  resetPins();
  await service.publish(actor, eventId, { ...api, ...pinApi });
  expect(sendMessage).toHaveBeenCalledTimes(3);
  expect(pinApi.pinChatMessage).toHaveBeenCalledTimes(1);
});

it('cancels pending pins on disable, never unpins and does not replay cancelled pins when enabled', async () => {
  resetPins();
  await pins.configure(actor, null, { registration: true });
  const { eventId } = await prepare();

  await service.publish(actor, eventId, api);
  await pins.configure(actor, null, { registration: false });
  expect((await service.status(actor, eventId)).destinations[0].pin_state).toBe('cancelled');
  await pins.configure(actor, eventId, { registration: true });
  await service.publish(actor, eventId, { ...api, ...pinApi });
  expect(pinApi.pinChatMessage).not.toHaveBeenCalled();
  expect(sendMessage).toHaveBeenCalledTimes(3);
});

it('retries transient pin errors within a bound and honours durable Telegram chat cooldowns', async () => {
  resetPins();
  await pins.configure(actor, null, { registration: true });
  const { eventId } = await prepare();

  await service.publish(actor, eventId, api);
  jest.mocked(pinApi.pinChatMessage).mockRejectedValueOnce(error(429, 60));
  await pins.recover(pinApi);
  expect((await service.status(actor, eventId)).destinations[0]).toMatchObject({
    state: 'sent',
    pin_state: 'pending',
    pin_error_code: 'telegram_429',
  });
  expect((await pins.nextRetry())!.getTime()).toBeGreaterThan(Date.now());
  await pins.recover(pinApi);
  expect(pinApi.pinChatMessage).toHaveBeenCalledTimes(1);
  await pool.query('DELETE FROM telegram_chat_limits');
  await pool.query('UPDATE event_publications SET pin_retry_at=NULL');
  jest.mocked(pinApi.pinChatMessage).mockRejectedValue(new Error('Timeout'));

  for (let i = 0; i < 4; i++) {
    await pins.recover(pinApi);
    await pool.query('UPDATE event_publications SET pin_retry_at=NULL');
  }

  expect((await service.status(actor, eventId)).destinations[0].pin_state).toBe('failed');
  await pins.recover(pinApi);
  expect(pinApi.pinChatMessage).toHaveBeenCalledTimes(5);
  expect(sendMessage).toHaveBeenCalledTimes(3);
});

it('rechecks destination and deleted-post state before pinning and enforces configuration isolation', async () => {
  resetPins();
  await expect(
    pins.configure({ ...actor, actorId: 20 }, null, { registration: true }),
  ).rejects.toThrow();
  await expect(pins.configure(actor, 999, { registration: true })).rejects.toThrow();
  await expect(pins.configure(actor, null, { registration: 'yes' })).rejects.toThrow();
  await pins.configure(actor, null, { registration: true, announcement: true });
  const { eventId } = await prepare();

  await service.publish(actor, eventId, api);
  await pool.query('UPDATE events SET registration_deleted=TRUE WHERE id=$1', [eventId]);
  await pool.query("UPDATE destinations SET purposes=ARRAY['admin'] WHERE chat_id=-1003");
  await pins.recover(pinApi);
  expect((await service.status(actor, eventId)).destinations.map((d) => d.pin_state)).toEqual([
    'cancelled',
    'pinned',
    'failed',
  ]);
  expect(pinApi.pinChatMessage).toHaveBeenCalledTimes(1);
  expect(sendMessage).toHaveBeenCalledTimes(3);
});

it('recovers pin intents in the existing worker at startup without resending any publication', async () => {
  resetPins();
  await pins.configure(actor, null, { registration: true });
  const { eventId } = await prepare();

  await service.publish(actor, eventId, api);
  const worker = new DeliveryWorker(pool, { ...api, ...pinApi, editMessageText: jest.fn() });

  worker.wake();

  try {
    for (let i = 0; i < 100; i++) {
      if ((await service.status(actor, eventId)).destinations[0].pin_state === 'pinned') {
        break;
      }

      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    expect((await service.status(actor, eventId)).destinations[0].pin_state).toBe('pinned');
    expect(sendMessage).toHaveBeenCalledTimes(3);
    expect(pinApi.pinChatMessage).toHaveBeenCalledTimes(1);
  } finally {
    await worker.stop();
  }
});

it('serialises concurrent pins and can repeat a silent pin after persistence failure without duplicating messages', async () => {
  resetPins();
  await pins.configure(actor, null, { registration: true });
  const { eventId } = await prepare();

  await service.publish(actor, eventId, api);
  await Promise.all([pins.recover(pinApi), new PinService(pool).recover(pinApi)]);
  expect(pinApi.pinChatMessage).toHaveBeenCalledTimes(1);
  await pool.query("UPDATE event_publications SET pin_state='pending' WHERE kind='registration'");
  await pool.query(
    `CREATE FUNCTION reject_pin() RETURNS trigger AS $$ BEGIN IF NEW.pin_state='pinned' THEN RAISE EXCEPTION 'Injected pin persistence failure'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql`,
  );
  await pool.query(
    'CREATE TRIGGER reject_pin BEFORE UPDATE ON event_publications FOR EACH ROW EXECUTE FUNCTION reject_pin()',
  );
  await expect(pins.recover(pinApi)).rejects.toThrow('Injected pin persistence failure');
  expect((await service.status(actor, eventId)).destinations[0].pin_state).toBe('pending');
  await pool.query('DROP TRIGGER reject_pin ON event_publications');
  await pins.recover(pinApi);
  expect((await service.status(actor, eventId)).destinations[0].pin_state).toBe('pinned');
  expect(sendMessage).toHaveBeenCalledTimes(3);
});

it('uses channel edit rights rather than group pin rights and preserves event inheritance', async () => {
  resetPins();
  jest.mocked(pinApi.getChat).mockResolvedValue({
    id: -1001,
    type: 'channel',
    title: 'Test',
    accent_color_id: 0,
    max_reaction_count: 0,
  });
  jest.mocked(pinApi.getChatMember).mockResolvedValue({
    status: 'administrator',
    can_be_edited: false,
    user: { id: 999, is_bot: true, first_name: 'Test' },
    is_anonymous: false,
    can_manage_chat: true,
    can_delete_messages: false,
    can_manage_video_chats: false,
    can_restrict_members: false,
    can_promote_members: false,
    can_change_info: false,
    can_invite_users: false,
    can_post_stories: false,
    can_edit_stories: false,
    can_delete_stories: false,
    can_edit_messages: true,
    can_pin_messages: false,
  });
  await pins.configure(actor, null, { announcement: true });
  const { eventId } = await prepare({ pins: { announcement: false } });

  expect((await pins.configure(actor, eventId)).effective.announcement).toBe(false);
  await pins.configure(actor, eventId, { announcement: null });
  expect((await pins.configure(actor, eventId)).effective.announcement).toBe(true);
  await service.publish(actor, eventId, { ...api, ...pinApi });
  expect(pinApi.pinChatMessage).toHaveBeenCalledTimes(2);
  expect(
    (await service.status(actor, eventId)).destinations.every(
      (d) => !d.pin_state || d.pin_state === 'pinned',
    ),
  ).toBe(true);
});
