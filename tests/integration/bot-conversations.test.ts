import type { DraftActor } from '../../src/types/scope';
import { Pool } from 'pg';
import { Bot, type Context, type Transformer } from 'grammy';
import type { Message, Update, User } from 'grammy/types';
import type { GenerateContentParameters } from '@google/genai';
import { applyMigrations } from '../../src/db/migrations';
import { OrganisationService } from '../../src/features/organisations/organisationService';
import { EventDraftService } from '../../src/features/events/eventDraftService';
import { AdminSessionService } from '../../src/features/administration/adminSessionService';

import type { EventIntent } from '../../src/ai/eventIntent';

// Keep every business service real; only connect its singleton to the disposable pool.
jest.mock('../../src/db/db', () => ({ pool, getDbClient: () => pool.connect() }));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('node-fetch', () => () => {
  throw new Error('Conversation tests must not contact Telegram');
});
jest.mock('@google/genai', () => ({
  ThinkingLevel: { LOW: 'LOW' },
  GoogleGenAI: jest.fn(() => ({ models: { generateContent: generate } })),
}));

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
const sessions = new AdminSessionService(pool);
const generate = jest.fn<Promise<{ text: string }>, [GenerateContentParameters]>();

const botInfo = {
  id: 999,
  is_bot: true as const,
  first_name: 'Test Bot',
  username: 'test_bot',
  can_join_groups: true,
  can_read_all_group_messages: false,
  supports_inline_queries: false,
  can_connect_to_business: false,
  has_main_web_app: false,
};
const admin: User = { id: 10, is_bot: false, first_name: 'Admin' };
const participant: User = { id: 100, is_bot: false, first_name: 'Player' };

const intent: EventIntent = {
  action: 'create_event',
  venueRef: 'V1',
  eventRef: null,
  date: '2099-10-04',
  endDate: null,
  startTime: null,
  endTime: null,
  missing: null,
};

const settings = {
  startTime: '17:00',
  endTime: '22:00',
  price: 20,
  currency: 'CAD',
  payment: 'Synthetic payment',
  min: 2,
  max: 3,
};

type Call = { method: string; payload: Record<string, unknown> };

let bot: Bot<Context>;
let calls: Call[];
let messages: Map<string, Message.TextMessage>;
let actor: DraftActor;
let other: number;
let sequence: number;

function chat(chatId: number) {
  return chatId > 0
    ? { id: chatId, type: 'private' as const, first_name: 'Test' }
    : { id: chatId, type: 'supergroup' as const, title: 'Test club', is_forum: true as const };
}

function storedMessage(chatId: number, messageId: number): Message.TextMessage {
  const value = messages.get(`${chatId}:${messageId}`);

  if (!value) {
    throw new Error(`No synthetic Telegram message ${chatId}:${messageId}`);
  }

  return value;
}

async function createBot() {
  // Load routing after the disposable pool exists, so all singletons use that pool.
  const { setupBotCommands } = await import('../../src/bot');
  const instance = new Bot('999:synthetic-test-only', { botInfo });

  const transport = async (
    _previous: unknown,
    method: string,
    payload: Record<string, unknown>,
  ) => {
    calls.push({ method, payload });

    if (method === 'getChat') {
      return { ok: true, result: chat(Number(payload.chat_id)) };
    }

    if (method === 'getChatMember') {
      return {
        ok: true,
        result: {
          status: 'administrator',
          user:
            Number(payload.user_id) === botInfo.id
              ? botInfo
              : Number(payload.user_id) === participant.id
                ? participant
                : admin,
          can_delete_messages: true,
          can_manage_topics: true,
          can_pin_messages: true,
        },
      };
    }

    if (method === 'sendMessage' || method === 'editMessageText') {
      if (typeof payload.text !== 'string') {
        throw new Error('Synthetic Telegram requires text');
      }

      const chatId = Number(payload.chat_id);
      const id = method === 'sendMessage' ? ++sequence : Number(payload.message_id);

      const topic =
        Number(payload.message_thread_id) ||
        messages.get(`${chatId}:${id}`)?.message_thread_id ||
        0;

      const value: Message.TextMessage = {
        message_id: id,
        date: 0,
        from: botInfo,
        chat: chat(chatId),
        text: payload.text,
        ...(topic ? { message_thread_id: topic, is_topic_message: true } : {}),
      };

      messages.set(`${chatId}:${id}`, value);

      return { ok: true, result: value };
    }

    if (
      ['answerCallbackQuery', 'deleteMessage', 'editMessageReplyMarkup', 'sendChatAction'].includes(
        method,
      )
    ) {
      return { ok: true, result: true };
    }

    throw new Error(`Unexpected Telegram method: ${method}`);
  };

  // grammY's generic method/result relationship cannot be expressed by a method switch.
  instance.api.config.use(transport as Transformer);
  setupBotCommands(instance, { apiKey: 'synthetic-key', model: 'gemini-3.5-flash-lite' });

  return instance;
}

async function text(
  value: string,
  user = admin,
  chatId = user.id,
  topic = 0,
  reply?: Message.TextMessage,
): Promise<void> {
  const update: Update = {
    update_id: ++sequence,
    message: {
      message_id: ++sequence,
      date: 0,
      chat: chat(chatId),
      from: user,
      text: value,
      entities: value.startsWith('/')
        ? [{ type: 'bot_command', offset: 0, length: value.split(' ')[0].length }]
        : value.includes('@test_bot')
          ? [{ type: 'mention', offset: value.indexOf('@test_bot'), length: 9 }]
          : [],
      ...(topic ? { message_thread_id: topic, is_topic_message: true } : {}),
      ...(reply ? { reply_to_message: { ...reply, reply_to_message: undefined } } : {}),
    },
  };

  await bot.handleUpdate(update);
}

async function press(data: string, message: Message.TextMessage, user = admin): Promise<void> {
  await bot.handleUpdate({
    update_id: ++sequence,
    callback_query: {
      id: `callback-${sequence}`,
      from: user,
      chat_instance: 'synthetic',
      data,
      message,
    },
  });
}

async function menu(action: string, chatId = 10, topic = 0): Promise<void> {
  const session = await sessions.load(10, chatId, undefined, topic);

  if (!session.panel_message_id) {
    throw new Error('Menu has no persisted panel');
  }

  await press(`ui:${session.token}:${action}`, storedMessage(chatId, session.panel_message_id));
}

async function preview(chatId = 10, topic = 0): Promise<Message.TextMessage> {
  generate.mockResolvedValueOnce({ text: JSON.stringify(intent) });
  await text(
    `Create at Test Hall on 2099-10-04${chatId < 0 ? ' @test_bot' : ''}`,
    admin,
    chatId,
    topic,
  );
  const session = await sessions.load(10, chatId, undefined, topic);

  if (!session.form?.ai?.messageId || !session.form.draftId) {
    throw new Error('Conversation did not persist an event preview');
  }

  return storedMessage(chatId, session.form.ai.messageId);
}

async function eventCount(): Promise<number> {
  return Number((await pool.query('SELECT count(*) FROM events')).rows[0].count);
}

function publicationsSent() {
  return calls.filter(
    (call) =>
      call.method === 'sendMessage' && [-1001, -1002].includes(Number(call.payload.chat_id)),
  );
}

beforeEach(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await applyMigrations(pool);
  await organisations.bootstrapAppAdmin(1);
  const organisationId = await organisations.create(1, 'Club A', 10);

  other = await organisations.create(1, 'Club B', 20);
  actor = { organisationId, actorId: 10, chatId: 10, topicId: 0, privateChat: true };
  await organisations.setAdmin(10, organisationId, 11, true);
  await organisations.bind(10, organisationId, -1001, 5, 'Players', ['registrations'], false);
  await organisations.bind(10, organisationId, -1002, 2, 'News', ['announcements'], false);
  await organisations.bind(10, organisationId, -1003, 6, 'Admins', ['admin'], true);
  await organisations.bind(20, other, -2001, 5, 'Other players', ['registrations'], false);
  await drafts.confirm(actor, (await drafts.prepare(actor, 'defaults', settings)).id);
  await drafts.confirm(
    actor,
    (
      await drafts.prepare(actor, 'venue', {
        name: 'Test Hall',
        address: '1 Test Road',
        aliases: [],
        parking: '',
        contact: '',
        defaults: {},
      })
    ).id,
  );
  await sessions.change(await sessions.load(10, 10), { organisationId });
  sequence = 1000;
  calls = [];
  messages = new Map();
  generate.mockReset().mockImplementation(async () => {
    throw new Error('Unexpected Gemini request');
  });
  bot = await createBot();
});
afterAll(() => pool.end());

it('publishes only after a reply-bound confirmation and persists exactly the reviewed event', async () => {
  const review = await preview();

  expect(await eventCount()).toBe(0);
  expect(publicationsSent()).toHaveLength(0);
  expect(review.text).toContain('Test Hall');
  expect(review.text).toContain('Synthetic payment');
  await text('yes', admin, 10, 0, review);
  expect(await eventCount()).toBe(1);
  const event = (await pool.query('SELECT * FROM events')).rows[0];
  const sent = publicationsSent();

  expect(
    sent.map((call) => [Number(call.payload.chat_id), call.payload.message_thread_id]),
  ).toEqual([
    [-1001, 5],
    [-1002, 2],
  ]);
  expect(event.description).toBe(sent[0].payload.text);
  expect(review.text).toContain(event.description);
  expect(event.snapshot.snapshot.settings).toMatchObject(settings);
  expect(event.snapshot.snapshot.venue.name).toBe('Test Hall');
  expect(event.organisation_id).toBe(actor.organisationId);
  expect((await pool.query('SELECT state FROM event_publications')).rows).toEqual([
    { state: 'sent' },
    { state: 'sent' },
  ]);
  expect(generate).toHaveBeenCalledTimes(1);
  const providerInput = JSON.parse(String(generate.mock.calls[0][0].contents));

  expect(providerInput.choices.venues).toEqual([{ ref: 'V1', name: 'Test Hall', aliases: [] }]);
  expect(JSON.stringify(providerInput.choices)).not.toContain('Synthetic payment');
  expect(JSON.stringify(providerInput.choices)).not.toContain('1 Test Road');
  expect(JSON.stringify(providerInput.choices)).not.toMatch(/"(actorId|organisationId|user_id)"/);
  await text('yes', admin, 10, 0, review);
  expect(await eventCount()).toBe(1);
  expect(publicationsSent()).toHaveLength(2);
});

it('routes signup, guest addition and host cancellation through transactions and roster delivery', async () => {
  const review = await preview();

  await text('yes', admin, 10, 0, review);
  const event = (await pool.query('SELECT * FROM events')).rows[0];
  const post = storedMessage(-1001, Number(event.message_id));

  for (const [action, expectedCount] of [
    ['add', 1],
    ['addGuest', 2],
    ['remove', 0],
  ] as const) {
    await press(`${action}:${event.id}`, post, participant);
    const roster = (await pool.query('SELECT * FROM attendees ORDER BY id')).rows;

    expect(roster).toHaveLength(expectedCount);

    if (expectedCount) {
      expect(roster[0]).toMatchObject({ user_id: '100', name: 'Player' });
    }

    if (expectedCount === 2) {
      expect(roster[1]).toMatchObject({ user_id: null, guest_of_user_id: '100' });
    }
  }

  expect((await pool.query('SELECT * FROM attendees')).rows).toEqual([]);
  expect(
    (await pool.query('SELECT action FROM attendance_operations ORDER BY id')).rows.map(
      (row) => row.action,
    ),
  ).toEqual(['register', 'add_guest', 'unregister']);
  expect((await pool.query('SELECT * FROM attendance_history')).rows).toHaveLength(4);
  expect(
    calls.filter((call) => call.method === 'editMessageText' && call.payload.chat_id === -1001),
  ).toHaveLength(3);
  expect(storedMessage(-1001, Number(event.message_id)).text).toContain('Всего участников: 0');
  expect(publicationsSent()).toHaveLength(2);
});

it('keeps legacy description edits immediate and scoped, without altering snapshots or announcements', async () => {
  const review = await preview();

  await text('yes', admin, 10, 0, review);
  const before = (await pool.query('SELECT * FROM events')).rows[0];
  const post = storedMessage(-1001, Number(before.message_id));

  const publicationsBefore = (
    await pool.query('SELECT id,body,state FROM event_publications ORDER BY id')
  ).rows;
  const description = '🦊 <Hall> & friends\nDeux  espaces';

  calls = [];
  await text(`/updateDescription ${description}`, admin, -1001, 5, post);
  const after = (await pool.query('SELECT * FROM events WHERE id=$1', [before.id])).rows[0];

  expect(after.description).toBe(description);
  expect(after.revision).toBe(before.revision + 1);
  expect(after.snapshot).toEqual(before.snapshot);
  expect(after.max_attendees).toBe(before.max_attendees);
  expect(
    (await pool.query('SELECT id,body,state FROM event_publications ORDER BY id')).rows,
  ).toEqual(publicationsBefore);
  expect(calls.some((call) => call.method === 'sendMessage')).toBe(false);
  expect(calls.find((call) => call.method === 'editMessageText')?.payload).toMatchObject({
    chat_id: -1001,
    message_id: Number(before.message_id),
    text: expect.stringContaining('🦊 &lt;Hall&gt; &amp; friends'),
  });
  expect(calls.some((call) => call.method === 'deleteMessage')).toBe(true);

  for (const [sender, chatId, topic] of [
    [participant, -1001, 5],
    [admin, -1001, 6],
    [admin, -2001, 5],
  ] as const) {
    await text('/updateDescription Forged change', sender, chatId, topic, post);
    expect(
      (await pool.query('SELECT description,revision FROM events WHERE id=$1', [before.id]))
        .rows[0],
    ).toEqual({
      description,
      revision: after.revision,
    });
  }
});

it('rejects an in-flight legacy description edit after the admin is revoked', async () => {
  const {
    EventService,
  }: typeof import('../../src/features/events/eventService') = require('../../src/features/events/eventService');
  const review = await preview();

  await text('yes', admin, 10, 0, review);

  const event = (await pool.query('SELECT * FROM events')).rows[0];
  const post = storedMessage(-1001, Number(event.message_id));

  calls = [];
  const originalLookup = EventService.getEventByMessageId.bind(EventService);
  let resume!: () => void;
  let reached!: () => void;

  const paused = new Promise<void>((resolve) => {
    resume = resolve;
  });

  const entered = new Promise<void>((resolve) => {
    reached = resolve;
  });

  const lookup = jest
    .spyOn(EventService, 'getEventByMessageId')
    .mockImplementation(async (...args) => {
      const found = await originalLookup(...args);

      reached();
      await paused;

      return found;
    });
  const updating = text('/updateDescription Revoked edit', admin, -1001, 5, post);

  try {
    await entered;
    await organisations.setAdmin(11, actor.organisationId, 10, false);
    resume();
    await updating;
  } finally {
    resume();
    lookup.mockRestore();
  }

  expect(
    (await pool.query('SELECT description,revision FROM events WHERE id=$1', [event.id])).rows[0],
  ).toEqual({ description: event.description, revision: event.revision });
  expect(calls.some((call) => call.method === 'editMessageText')).toBe(false);
});

it('notifies real registered accounts immediately, excluding guests and preserving legacy repeats', async () => {
  const review = await preview();

  await text('yes', admin, 10, 0, review);
  const event = (await pool.query('SELECT * FROM events')).rows[0];
  const post = storedMessage(-1001, Number(event.message_id));

  await press(`add:${event.id}`, post, participant);
  await press(`addGuest:${event.id}`, post, participant);
  expect(Number((await pool.query('SELECT count(*) FROM attendees')).rows[0].count)).toBe(2);

  calls = [];

  for (let attempt = 0; attempt < 2; attempt++) {
    await text('/notifyAll 🦊 <Hello>', admin, -1001, 5, post);
  }

  const sent = calls.filter((call) => call.method === 'sendMessage');

  expect(sent).toHaveLength(2);

  for (const call of sent) {
    expect(call.payload).toMatchObject({
      chat_id: -1001,
      message_thread_id: 5,
      text: '🦊 <Hello>\n\nPlayer',
      entities: [
        { type: 'text_mention', offset: '🦊 <Hello>\n\n'.length, length: 6, user: participant },
      ],
    });
  }

  expect(calls.filter((call) => call.method === 'getChatMember')).toHaveLength(0);
  expect(calls.filter((call) => call.method === 'deleteMessage')).toHaveLength(2);
  expect(Number((await pool.query('SELECT count(*) FROM attendee_broadcasts')).rows[0].count)).toBe(
    0,
  );
  expect(Number((await pool.query('SELECT count(*) FROM attendees')).rows[0].count)).toBe(2);
});

it('creates from an admin topic and rejects a confirmation from another topic or organisation', async () => {
  await text('/menu', admin, -1003, 6);
  const review = await preview(-1003, 6);

  await sessions.change(await sessions.load(20, 20), { organisationId: other });
  await text('yes', admin, -1003, 7, review);
  await text('yes', { ...admin, id: 20 }, 20, 0, { ...review, chat: chat(20) });
  expect(await eventCount()).toBe(0);
  expect(publicationsSent()).toHaveLength(0);
  await text('yes', admin, -1003, 6, review);
  expect(await eventCount()).toBe(1);
  expect(publicationsSent()).toHaveLength(2);
});

it('keeps typed form input ahead of AI interpretation in private and admin-topic conversations', async () => {
  for (const [chatId, topic] of [
    [10, 0],
    [-1003, 6],
  ]) {
    await text('/menu', admin, chatId, topic);
    await menu('newvenue', chatId, topic);
    await menu('field:name', chatId, topic);
    const waiting = await sessions.load(10, chatId, undefined, topic);

    const reply =
      chatId < 0 && waiting.input_message_id
        ? storedMessage(chatId, waiting.input_message_id)
        : undefined;

    await text('Create Hall', admin, chatId, topic, reply);
    const updated = await sessions.load(10, chatId, undefined, topic);

    expect(updated.form?.values.name).toBe('Create Hall');
    expect(updated.form?.field).toBeNull();
  }

  expect(generate).not.toHaveBeenCalled();
  expect(await eventCount()).toBe(0);
  expect(publicationsSent()).toHaveLength(0);
});

it('rejects stale previews and revoked administrators without publishing', async () => {
  const stale = await preview();

  await text('/menu');
  await menu('cancel');
  await text('yes', admin, 10, 0, stale);
  expect(await eventCount()).toBe(0);
  const review = await preview();

  await organisations.setAdmin(11, actor.organisationId, 10, false);
  await text('yes', admin, 10, 0, review);
  expect(await eventCount()).toBe(0);
  expect(publicationsSent()).toHaveLength(0);
  expect(
    (await pool.query("SELECT * FROM admin_drafts WHERE confirmed_at IS NOT NULL AND kind='event'"))
      .rows,
  ).toHaveLength(0);
});

it('rejects varied malformed callbacks and forged signup sources without changing attendance', async () => {
  const review = await preview();

  await text('yes', admin, 10, 0, review);
  const event = (await pool.query('SELECT * FROM events')).rows[0];
  const post = storedMessage(-1001, Number(event.message_id));

  for (const data of [
    '',
    'add',
    'add:0',
    'add:-1',
    'add:1.5',
    'add:1e2',
    'add:9007199254740992',
    `add:${event.id}:extra`,
    `unknown:${event.id}`,
    'add:NaN',
  ]) {
    await press(data, post, participant);
  }

  await press(`add:${event.id}`, { ...post, chat: chat(-2001) }, participant);
  await press(`add:${event.id}`, { ...post, message_thread_id: 6 }, participant);
  await press(`add:${event.id}`, { ...post, message_id: post.message_id + 1 }, participant);
  expect((await pool.query('SELECT * FROM attendees')).rows).toEqual([]);
  expect((await pool.query('SELECT * FROM attendance_operations')).rows).toEqual([]);
  expect((await pool.query('SELECT * FROM attendance_history')).rows).toEqual([]);
  expect(publicationsSent()).toHaveLength(2);
  await press(`add:${event.id}`, post, participant);
  expect((await pool.query('SELECT user_id FROM attendees')).rows).toEqual([{ user_id: '100' }]);
});

it('preserves the original relative scheduling clock across delayed clarification and bot reload', async () => {
  jest.useFakeTimers({
    doNotFake: [
      'nextTick',
      'setImmediate',
      'clearImmediate',
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'hrtime',
      'performance',
      'queueMicrotask',
    ],
  });

  try {
    const originalClock = '2030-10-12T15:00:00.000Z';
    const relative = { startInMinutes: 60, durationMinutes: 180 };

    jest.setSystemTime(new Date(originalClock));
    generate.mockResolvedValueOnce({
      text: JSON.stringify({
        ...intent,
        action: 'clarify',
        venueRef: null,
        date: null,
        missing: 'venue',
        eventPatch: relative,
      }),
    });
    await text('Create an event in an hour for three hours');
    const restored = await new AdminSessionService(pool).load(10, 10);

    expect(restored.form?.ai?.referenceTime).toBe(originalClock);
    expect(restored.form?.ai?.request).toBe('Create an event in an hour for three hours');
    expect(await eventCount()).toBe(0);
    bot = await createBot();
    jest.setSystemTime(new Date('2030-10-12T15:12:00.000Z'));
    generate.mockResolvedValueOnce({
      text: JSON.stringify({ ...intent, date: null, eventPatch: relative }),
    });
    await text('Test Hall');
    const previewed = await sessions.load(10, 10);

    expect(previewed.form?.draftId).toBeDefined();
    expect(previewed.form?.values).toMatchObject({
      date: '2030-10-12',
      settings: { startTime: '12:00', endTime: '15:00' },
    });
    expect(generate).toHaveBeenCalledTimes(2);
    const providerInput = JSON.parse(String(generate.mock.calls[1][0].contents));

    expect(providerInput.choices.now).toBe(originalClock);
    expect(providerInput.request).toContain('Create an event in an hour for three hours');
    expect(providerInput.request).toContain('Test Hall');
    expect(publicationsSent()).toHaveLength(0);
    const reviewId = previewed.form?.ai?.messageId;

    if (!reviewId) {
      throw new Error('Missing reviewed event message');
    }

    await text('yes', admin, 10, 0, storedMessage(10, reviewId));
    const saved = (await pool.query('SELECT starts_at,ends_at FROM events')).rows;

    expect(saved).toEqual([
      {
        starts_at: new Date('2030-10-12T16:00:00.000Z'),
        ends_at: new Date('2030-10-12T19:00:00.000Z'),
      },
    ]);
    expect(publicationsSent()).toHaveLength(2);
  } finally {
    jest.useRealTimers();
  }
});

it('keeps reviewed buttons and legacy commands usable after provider failure without partial AI writes', async () => {
  generate.mockRejectedValueOnce({ status: 429, message: 'Synthetic quota rejection' });
  await text('Create an event at Test Hall on 2099-10-04');
  expect(await eventCount()).toBe(0);
  expect(publicationsSent()).toHaveLength(0);
  expect((await sessions.load(10, 10)).form).toBeNull();
  expect(
    calls.some(
      (call) =>
        call.method === 'sendMessage' &&
        typeof call.payload.text === 'string' &&
        call.payload.text ===
          'Лимит бесплатного ИИ исчерпан. Попробуйте позже или используйте /menu.',
    ),
  ).toBe(true);
  await text('/menu');
  await menu('newvenue');
  expect((await sessions.load(10, 10)).form?.kind).toBe('venue');
  await text('/event "Backup event" 3', admin, -1001, 5);
  expect(await eventCount()).toBe(1);
  expect(publicationsSent()).toHaveLength(2);
  expect(publicationsSent()[0].payload.text).toContain('Backup event');
  expect(publicationsSent()[1].payload.text).toContain('✅ Опубликовано');
  expect((await pool.query('SELECT kind,state FROM event_publications')).rows).toEqual([
    { kind: 'registration', state: 'sent' },
  ]);
  expect(generate).toHaveBeenCalledTimes(1);
});

async function setDefaultHall(): Promise<number> {
  const venue = (
    await pool.query('SELECT id FROM venues WHERE organisation_id=$1', [actor.organisationId])
  ).rows[0];

  await pool.query('UPDATE organisations SET default_venue_id=$1 WHERE id=$2', [
    venue.id,
    actor.organisationId,
  ]);

  return venue.id;
}

it('prefills the default venue in a new menu event and uses its inherited hours', async () => {
  const venueId = await setDefaultHall();

  await text('/menu');
  await menu('new');
  const session = await sessions.load(10, 10);

  expect(session.form?.values).toMatchObject({ venueId, venue: 'Test Hall' });
  expect(storedMessage(10, session.panel_message_id!).text).toContain('17:00');
  expect(await eventCount()).toBe(0);
});

it('creates a reviewed AI draft using the default venue when the request omits a location', async () => {
  await setDefaultHall();
  generate.mockResolvedValueOnce({ text: JSON.stringify({ ...intent, venueRef: null }) });
  await text('Create an event on 2099-10-04');
  const session = await sessions.load(10, 10);

  expect(session.form?.draftId).toBeTruthy();
  expect(session.form?.values).toMatchObject({ venue: 'Test Hall' });
  const choices = JSON.parse(String(generate.mock.calls[0][0].contents)).choices;

  expect(choices.defaultVenueRef).toBe('V1');
  expect(await eventCount()).toBe(0);
  expect(publicationsSent()).toHaveLength(0);
});

it('does not replace an explicit AI one-off location with the default venue', async () => {
  await setDefaultHall();
  generate.mockResolvedValueOnce({
    text: JSON.stringify({ ...intent, venueRef: null, eventPatch: { location: 'Other Hall' } }),
  });
  await text('Create an event at Other Hall on 2099-10-04');
  const session = await sessions.load(10, 10);

  expect(session.form?.draftId).toBeTruthy();
  expect(session.form?.values).toMatchObject({ venue: 'Other Hall' });
});
