import type { DraftActor } from '../../src/types/scope';
import { Pool } from 'pg';
import { Bot, type Context, type Transformer } from 'grammy';
import type { InlineKeyboardMarkup, Message, MessageEntity, Update, User } from 'grammy/types';
import { applyMigrations } from '../../src/db/migrations';
import { OrganisationService } from '../../src/features/organisations/organisationService';
import { EventDraftService } from '../../src/features/events/eventDraftService';
import { EventDiscoveryService } from '../../src/features/events/eventDiscoveryService';
import { PlayerEventService } from '../../src/features/player/playerEventService';
import { AttendanceService } from '../../src/features/attendance/attendanceService';
import { DeliveryWorker } from '../../src/features/delivery/deliveryWorker';
import { eventLabel } from '../../src/features/events/eventDiscoveryValues';
import { renderPlayerEventCard } from '../../src/features/player/playerPresentation';
import { resetAiRateLimiter } from '../../src/ai/aiGuardrails';
import { conversationMemory } from '../../src/ai/conversationMemory';

jest.mock('../../src/db/db', () => ({ pool, getDbClient: () => pool.connect() }));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../src/ai/gemini', () => ({
  interpretEvent: jest.fn(
    async (_config, _request, choices: { repliedEventRef?: string | null }) => ({
      action: 'cancel_event',
      venueRef: null,
      eventRef: choices?.repliedEventRef ?? null,
      date: null,
      endDate: null,
      startTime: null,
      endTime: null,
      missing: null,
    }),
  ),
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

const organisations = new OrganisationService(pool);
const drafts = new EventDraftService(pool);
const discovery = new EventDiscoveryService(pool);
const playerEvents = new PlayerEventService(pool);
const attendance = new AttendanceService(pool);

const botInfo = {
  id: 999,
  is_bot: true as const,
  first_name: 'Soulful Bot',
  username: 'soulful_bot',
  can_join_groups: true,
  can_read_all_group_messages: false,
  supports_inline_queries: false,
  can_connect_to_business: false,
  has_main_web_app: false,
};

const admin: User = { id: 10, is_bot: false, first_name: 'George', username: 'george_admin' };
const player: User = { id: 100, is_bot: false, first_name: 'Иван', username: 'ivan_p' };

type Call = { method: string; payload: Record<string, unknown> };

let bot: Bot<Context>;
let calls: Call[];
let messages: Map<string, Message.TextMessage>;
let sequence: number;
let orgId: number;
let regDestId: number;

function makeMessage(chatId: number, text: string, threadId?: number): Message.TextMessage {
  const id = ++sequence;

  const chat =
    chatId > 0
      ? { id: chatId, type: 'private' as const, first_name: 'User' }
      : { id: chatId, type: 'supergroup' as const, title: 'Chat' };

  const message: Message.TextMessage = {
    message_id: id,
    date: Math.floor(Date.now() / 1000),
    chat,
    from: botInfo,
    text,
    ...(threadId ? { message_thread_id: threadId } : {}),
  };

  messages.set(`${chatId}:${id}`, message);

  return message;
}

const fakeTelegram: Transformer = async (_prev, method, payload) => {
  const data = (payload ?? {}) as Record<string, unknown>;

  calls.push({ method, payload: data });

  if (method === 'sendMessage') {
    const sent = makeMessage(
      Number(data.chat_id),
      String(data.text ?? ''),
      data.message_thread_id ? Number(data.message_thread_id) : undefined,
    );

    return { ok: true, result: sent } as never;
  }

  if (method === 'editMessageText') {
    const key = `${Number(data.chat_id)}:${Number(data.message_id)}`;
    const existing = messages.get(key);

    if (existing) {
      const updated = { ...existing, text: String(data.text ?? existing.text) };

      messages.set(key, updated);

      return { ok: true, result: updated } as never;
    }

    return { ok: true, result: true } as never;
  }

  if (method === 'getChatMember') {
    return { ok: true, result: { status: 'administrator', user: botInfo } } as never;
  }

  return { ok: true, result: true } as never;
};

async function resetData(): Promise<void> {
  await pool.query(
    'TRUNCATE organisations, destinations, events, attendees, known_users, admin_sessions, admin_drafts, event_publications, event_cards, attendance_reviews, attendee_broadcasts, player_profiles, venues RESTART IDENTITY CASCADE',
  );
  await organisations.bootstrapAppAdmin(admin.id);

  orgId = await organisations.create(admin.id, 'Soulful Mafclub', admin.id);

  await pool.query(
    `INSERT INTO known_users (user_id, display_name, username) VALUES ($1, 'Иван', 'ivan_p')`,
    [player.id],
  );

  // Use supergroup ID -1004487594579 + topic 3 to mirror live staging `t.me/c/4487594579/3/86`
  await organisations.bind(
    admin.id,
    orgId,
    -1004487594579,
    3,
    'sign-in',
    ['registrations', 'announcements'],
    false,
  );

  await organisations.bind(
    admin.id,
    orgId,
    -1004487594579,
    0,
    'main-sign-in',
    ['registrations'],
    false,
  );

  const destRows = (
    await pool.query<{ id: number; chat_id: string; topic_id: number }>(
      'SELECT id, chat_id, topic_id FROM destinations WHERE organisation_id = $1',
      [orgId],
    )
  ).rows;

  regDestId = destRows.find((r) => r.topic_id === 3)!.id;

  const adminActor: DraftActor = {
    actorId: admin.id,
    organisationId: orgId,
    chatId: admin.id,
    topicId: 0,
    privateChat: true,
  };

  for (const venue of [
    {
      name: '50 High Park Ave',
      address: '50 High Park Ave, Toronto, ON',
      parking: '',
      contact: '',
      aliases: ['High Park', 'HP'],
    },
    {
      name: '90 Stadium Road',
      address: '90 Stadium Rd, Toronto, ON',
      parking: '',
      contact: '',
      aliases: ['Stadium'],
    },
  ]) {
    const draft = await drafts.prepare(adminActor, 'venue', venue);

    await drafts.confirm(adminActor, draft.id, true);
  }

  // Initialise admin DM session with selected organisation
  resetAiRateLimiter();
  conversationMemory.clear();
  await pool.query(
    `INSERT INTO admin_sessions (actor_id, chat_id, topic_id, organisation_id, token)
     VALUES ($1, $1, 0, $2, 'abcd1234abcd1234')`,
    [admin.id, orgId],
  );
}

beforeAll(async () => {
  await applyMigrations(pool);
});

beforeEach(async () => {
  calls = [];
  messages = new Map();
  sequence = 1000;
  await resetData();

  const { setupBotCommands } = await import('../../src/bot');

  bot = new Bot('1:test', { botInfo });
  bot.api.config.use(fakeTelegram);
  setupBotCommands(bot, { apiKey: 'test-key', model: 'gemini-2.5-flash' });
});

afterAll(async () => {
  await pool.end();
});

async function replyInDmToBotMessage(
  replyText: string,
  botMessage: {
    text: string;
    entities?: MessageEntity[];
    reply_markup?: InlineKeyboardMarkup;
  },
): Promise<{ confirmSend: Call | undefined; allSentTexts: string[] }> {
  const startIdx = calls.length;

  // Reset any prior AI form/panel so each path test starts cleanly
  await pool.query(
    'UPDATE admin_sessions SET form = NULL, form_expires_at = NULL, panel_message_id = NULL WHERE actor_id = $1 AND chat_id = $1',
    [admin.id],
  );

  const repliedMsg = {
    message_id: ++sequence,
    date: Math.floor(Date.now() / 1000),
    chat: { id: admin.id, type: 'private' as const, first_name: 'George' },
    from: botInfo,
    text: botMessage.text,
    ...(botMessage.entities ? { entities: botMessage.entities } : {}),
    ...(botMessage.reply_markup ? { reply_markup: botMessage.reply_markup } : {}),
  };

  const update: Update = {
    update_id: ++sequence,
    message: {
      message_id: ++sequence,
      date: Math.floor(Date.now() / 1000),
      chat: { id: admin.id, type: 'private', first_name: 'George' },
      from: admin,
      text: replyText,
      reply_to_message: repliedMsg as never,
    },
  };

  await bot.handleUpdate(update);

  const newSends = calls
    .slice(startIdx)
    .filter(
      (c) =>
        (c.method === 'sendMessage' || c.method === 'editMessageText') &&
        Number(c.payload.chat_id) === admin.id,
    );

  return {
    confirmSend: newSends.find((c) => String(c.payload.text ?? '').includes('🗑 Отменить игру?')),
    allSentTexts: newSends.map((c) => String(c.payload.text ?? '')),
  };
}

it('P4-BUG-01 (QA-64): resolves DM reply "отмени это событие" / "отмени игру" to Player DM Event Card via reply_markup, entities text_link, plain t.me/c URL, and Russian date+venue (name, address, aliases)', async () => {
  const eventRes = await pool.query<{ id: number }>(
    `INSERT INTO events (organisation_id, chat_id, topic_id, message_id, description, max_attendees, starts_at, ends_at, snapshot)
     VALUES (
       $1,
       -1004487594579,
       3,
       86,
       '[QA-TEST] Pass 4 Interactive',
       4,
       '2099-12-30 19:00:00 America/Toronto'::timestamptz,
       '2099-12-30 23:00:00 America/Toronto'::timestamptz,
       '{"snapshot":{"venue":{"name":"50 High Park Ave","address":"50 High Park Ave, Toronto, ON","aliases":["High Park","HP"]}}}'::jsonb
     )
     RETURNING id`,
    [orgId],
  );
  const eventId = eventRes.rows[0].id;

  // Second event on the SAME date at a DIFFERENT venue (proves venue disambiguation!)
  const secondEventRes = await pool.query<{ id: number }>(
    `INSERT INTO events (organisation_id, chat_id, topic_id, message_id, description, max_attendees, starts_at, ends_at, snapshot)
     VALUES (
       $1,
       -1004487594579,
       0,
       92,
       'Другая игра на Стадиум',
       10,
       '2099-12-30 18:00:00 America/Toronto'::timestamptz,
       '2099-12-30 22:00:00 America/Toronto'::timestamptz,
       '{"snapshot":{"venue":{"name":"90 Stadium Road","address":"90 Stadium Rd, Toronto, ON","aliases":["Stadium"]}}}'::jsonb
     )
     RETURNING id`,
    [orgId],
  );
  const secondEventId = secondEventRes.rows[0].id;

  // Publication row for eventId in topic 3 (message 86)
  await pool.query(
    `INSERT INTO event_publications (organisation_id, event_id, destination_id, destination_name, chat_id, topic_id, kind, body, state, message_id)
     VALUES ($1, $2, $3, 'bot topics — sign-in', -1004487594579, 3, 'registration', 'Пост', 'sent', 86)`,
    [orgId, eventId, regDestId],
  );

  // Path 1: reply_markup inline_keyboard ONLY (no ID, no URL, no date/venue)
  const viaMarkup = await replyInDmToBotMessage('отмени это событие', {
    text: 'Карточка игрока без даты и ссылки',
    reply_markup: {
      inline_keyboard: [
        [{ text: '👍 Записаться', callback_data: `p:a:r:${eventId}:ev:0` }],
        [
          { text: '🔄 Обновить', callback_data: `p:a:f:${eventId}:ev:0` },
          { text: '← Назад', callback_data: 'p:ev:0' },
        ],
      ],
    },
  });

  expect(viaMarkup.confirmSend).toBeDefined();
  expect(String(viaMarkup.confirmSend!.payload.text)).toContain('50 High Park Ave');

  // Path 2: entities text_link ONLY (HTML <a href="https://t.me/c/4487594579/3/86">Пост в чате</a> — URL not in plain text, no reply_markup, no date/venue)
  const viaTextLink = await replyInDmToBotMessage('отмени игру', {
    text: '🔗 Пост в чате',
    entities: [
      {
        type: 'text_link',
        offset: 3,
        length: 11,
        url: 'https://t.me/c/4487594579/3/86',
      },
    ],
  });

  expect(viaTextLink.confirmSend).toBeDefined();
  expect(String(viaTextLink.confirmSend!.payload.text)).toContain('50 High Park Ave');

  // Path 3a: plain t.me/c/<chat>/<topic>/<msg> URL ONLY
  const viaPlainTopicUrl = await replyInDmToBotMessage('отмени это событие', {
    text: '🔗 Пост в чате:\nhttps://t.me/c/4487594579/3/86',
  });

  expect(viaPlainTopicUrl.confirmSend).toBeDefined();
  expect(String(viaPlainTopicUrl.confirmSend!.payload.text)).toContain('50 High Park Ave');

  // Path 3b: plain t.me/c/<chat>/<msg> URL WITHOUT topic (matches secondEventId in topic 0)
  const viaPlainNoTopicUrl = await replyInDmToBotMessage('отмени игру', {
    text: '🔗 Пост в чате:\nhttps://t.me/c/4487594579/92',
  });

  expect(viaPlainNoTopicUrl.confirmSend).toBeDefined();
  expect(String(viaPlainNoTopicUrl.confirmSend!.payload.text)).toContain('90 Stadium Road');

  // Path 4a: Russian date + venue name WITHOUT ID, reply_markup, or link ("Среда, 30 декабря 2099" — no г.)
  const viaRuDateVenue = await replyInDmToBotMessage('отмени это событие', {
    text: [
      '🎲 Soulful Mafclub',
      '📝 [QA-TEST] Pass 4 Interactive',
      '🗓 Среда, 30 декабря 2099\n🕐 19:00–23:00 (по Торонто)',
      '📍 50 High Park Ave',
      '👥 Участников: 0/4\nВы не записаны',
    ].join('\n\n'),
  });

  expect(viaRuDateVenue.confirmSend).toBeDefined();
  expect(String(viaRuDateVenue.confirmSend!.payload.text)).toContain('50 High Park Ave');

  // Path 4b: Russian date WITH "г." + venue alias ("HP") disambiguates between the two Dec 30 events!
  const viaRuDateAlias = await replyInDmToBotMessage('отмени игру', {
    text: '🗓 30 декабря 2099 г.\n📍 HP\n🕐 19:00–23:00',
  });

  expect(viaRuDateAlias.confirmSend).toBeDefined();
  expect(String(viaRuDateAlias.confirmSend!.payload.text)).toContain('50 High Park Ave');

  // Path 4c: Russian date + venue address ("90 Stadium Rd, Toronto, ON") resolves secondEventId!
  const viaRuDateAddress = await replyInDmToBotMessage('отмени это событие', {
    text: '🗓 30 декабря 2099 г.\n📍 Адрес: 90 Stadium Rd, Toronto, ON',
  });

  expect(viaRuDateAddress.confirmSend).toBeDefined();
  expect(String(viaRuDateAddress.confirmSend!.payload.text)).toContain('90 Stadium Road');

  // Org isolation check: foreign org's event ID in reply_markup or link MUST NOT resolve!
  const otherOrgId = await organisations.create(admin.id, 'Foreign Club', admin.id);

  await organisations.bind(
    admin.id,
    otherOrgId,
    -1009999999,
    0,
    'Foreign Reg',
    ['registrations'],
    false,
  );

  const foreignRes = await pool.query<{ id: number }>(
    `INSERT INTO events (organisation_id, chat_id, topic_id, message_id, description, max_attendees, starts_at, ends_at)
     VALUES ($1, -1009999999, 0, 777, 'Foreign Game', 10, CURRENT_TIMESTAMP + INTERVAL '5 days', CURRENT_TIMESTAMP + INTERVAL '5 days 3 hours')
     RETURNING id`,
    [otherOrgId],
  );
  const foreignId = foreignRes.rows[0].id;

  const adminActor: DraftActor = {
    actorId: admin.id,
    organisationId: orgId,
    chatId: admin.id,
    topicId: 0,
    privateChat: true,
  };

  expect(
    await discovery.lookup(adminActor, 99999, {
      text: 'https://t.me/c/9999999/777',
      replyMarkup: {
        inline_keyboard: [[{ text: '👍', callback_data: `p:a:r:${foreignId}:ev:0` }]],
      },
      fromBot: true,
    }),
  ).toBeNull();

  // Real rendered Player DM Event Card end-to-end repro (exact QA-64 flow!)
  const realCard = renderPlayerEventCard(
    {
      id: eventId,
      organisationId: orgId,
      organisationName: 'Soulful Mafclub',
      title: '[QA-TEST] Pass 4 Interactive',
      description: '[QA-TEST] Pass 4 Interactive',
      startsAt: new Date('2099-12-31T00:00:00Z'),
      endsAt: new Date('2099-12-31T04:00:00Z'),
      venueName: '50 High Park Ave',
      address: '50 High Park Ave, Toronto, ON',
      parking: null,
      contact: null,
      price: 20,
      currency: 'CAD',
      payment: null,
      date: '2099-12-30',
      endDate: '2099-12-30',
      startTime: '19:00',
      endTime: '23:00',
      postLink: 'https://t.me/c/4487594579/3/86',
      maxAttendees: 4,
      attendance: 0,
      registered: false,
      guestCount: 0,
      chatId: '-1004487594579',
      topicId: 3,
      messageId: '86',
      roster: [],
    },
    'ev',
    0,
  );

  expect(realCard.text).not.toContain('ID события:');

  const fullRepro = await replyInDmToBotMessage('отмени это событие', {
    text: realCard.text,
    reply_markup: realCard.keyboard,
  });

  expect(fullRepro.confirmSend).toBeDefined();
  expect(fullRepro.allSentTexts.join('\n')).not.toContain('Какое событие отменить?');
  expect(secondEventId).toBeGreaterThan(0);
});

it('P4-UX-01 (QA-63): keeps an in-progress game (starts_at < now < ends_at) in BOTH Admin Предстоящие and Player Ближайшие игры, then transitions uniformly everywhere once ends_at <= now', async () => {
  const futureRes = await pool.query<{ id: number }>(
    `INSERT INTO events (organisation_id, chat_id, topic_id, message_id, description, max_attendees, starts_at, ends_at, snapshot)
     VALUES ($1, -1004487594579, 3, 201, 'Будущая игра', 14, CURRENT_TIMESTAMP + INTERVAL '2 days', CURRENT_TIMESTAMP + INTERVAL '2 days 4 hours', '{"snapshot":{"venue":{"name":"50 High Park Ave"}}}'::jsonb)
     RETURNING id`,
    [orgId],
  );
  const futureId = futureRes.rows[0].id;

  const inProgressRes = await pool.query<{ id: number }>(
    `INSERT INTO events (organisation_id, chat_id, topic_id, message_id, description, max_attendees, starts_at, ends_at, snapshot)
     VALUES ($1, -1004487594579, 3, 202, 'Идёт прямо сейчас', 14, CURRENT_TIMESTAMP - INTERVAL '30 minutes', CURRENT_TIMESTAMP + INTERVAL '30 minutes', '{"snapshot":{"venue":{"name":"50 High Park Ave"}}}'::jsonb)
     RETURNING id`,
    [orgId],
  );
  const inProgressId = inProgressRes.rows[0].id;

  const endedRes = await pool.query<{ id: number }>(
    `INSERT INTO events (organisation_id, chat_id, topic_id, message_id, description, max_attendees, starts_at, ends_at, snapshot)
     VALUES ($1, -1004487594579, 3, 203, 'Уже завершилась', 14, CURRENT_TIMESTAMP - INTERVAL '3 hours', CURRENT_TIMESTAMP - INTERVAL '5 minutes', '{"snapshot":{"venue":{"name":"50 High Park Ave"}}}'::jsonb)
     RETURNING id`,
    [orgId],
  );
  const endedId = endedRes.rows[0].id;

  const adminActor: DraftActor = {
    actorId: admin.id,
    organisationId: orgId,
    chatId: admin.id,
    topicId: 0,
    privateChat: true,
  };

  // Phase 1: While starts_at < now < ends_at, Admin and Player views AGREE 100%!
  const adminUpcoming1 = await discovery.list(adminActor, false);
  const adminPast1 = await discovery.list(adminActor, true);
  const playerUpcoming1 = await playerEvents.upcoming(player.id, 0);
  const playerCard1 = await playerEvents.event(player.id, inProgressId);

  expect(adminUpcoming1.map((row) => row.id)).toEqual([inProgressId, futureId]);
  expect(adminPast1.map((row) => row.id)).toEqual([endedId]);
  expect(playerUpcoming1.items.map((row) => row.id)).toEqual([inProgressId, futureId]);
  expect(playerCard1).not.toBeNull();
  expect(eventLabel(adminUpcoming1[0])).not.toContain('🏁');
  expect(eventLabel(adminPast1[0])).toContain('🏁 [Завершена]');

  // Player can still register while the game is in progress
  const signup = await attendance.change({
    organisationId: orgId,
    eventId: inProgressId,
    actorId: player.id,
    actorName: 'Иван',
    actorUsername: 'ivan_p',
    requestKey: 'in-progress-reg-1',
    source: { chatId: -1004487594579, topicId: 3, messageId: 202 },
    action: { kind: 'register', name: 'Иван' },
  });

  expect(signup.status).toBe('changed');

  // DeliveryWorker closes ONLY endedId (203), leaving inProgressId (202) open!
  const worker1 = new DeliveryWorker(pool, bot.api);

  worker1.wake();
  await new Promise((resolve) => setTimeout(resolve, 150));
  await worker1.stop();

  const statesAfterSweep1 = (
    await pool.query<{ id: number; closed: boolean }>(
      `SELECT id, COALESCE((snapshot->>'buttons_closed')::boolean, false) AS closed
       FROM events WHERE id IN ($1, $2) ORDER BY id`,
      [inProgressId, endedId],
    )
  ).rows;

  expect(statesAfterSweep1).toEqual([
    { id: inProgressId, closed: false },
    { id: endedId, closed: true },
  ]);

  // Phase 2: Once ends_at <= now, inProgressId flips to past/ended UNIFORMLY EVERYWHERE!
  await pool.query(
    `UPDATE events SET ends_at = CURRENT_TIMESTAMP - INTERVAL '1 minute' WHERE id = $1`,
    [inProgressId],
  );

  const adminUpcoming2 = await discovery.list(adminActor, false);
  const adminPast2 = await discovery.list(adminActor, true);
  const playerUpcoming2 = await playerEvents.upcoming(player.id, 0);
  const playerCard2 = await playerEvents.event(player.id, inProgressId);

  expect(adminUpcoming2.map((row) => row.id)).toEqual([futureId]);
  expect(adminPast2.map((row) => row.id)).toEqual([inProgressId, endedId]);
  expect(playerUpcoming2.items.map((row) => row.id)).toEqual([futureId]);
  expect(playerCard2).toBeNull();
  expect(eventLabel(adminPast2.find((row) => row.id === inProgressId)!)).toContain(
    '🏁 [Завершена]',
  );

  // Late player registration is now uniformly rejected
  await expect(
    attendance.change({
      organisationId: orgId,
      eventId: inProgressId,
      actorId: player.id,
      actorName: 'Иван',
      actorUsername: 'ivan_p',
      requestKey: 'after-end-reg-2',
      source: { chatId: -1004487594579, topicId: 3, messageId: 202 },
      action: { kind: 'add_guest', name: 'Иван' },
    }),
  ).rejects.toThrow('Игра уже прошла, запись закрыта.');

  // DeliveryWorker closes the newly ended post text and strips buttons
  calls = [];
  const worker2 = new DeliveryWorker(pool, bot.api);

  worker2.wake();
  await new Promise((resolve) => setTimeout(resolve, 150));
  await worker2.stop();

  const editEndedCall = calls.find(
    (c) => c.method === 'editMessageText' && Number(c.payload.message_id) === 202,
  );

  expect(editEndedCall).toBeDefined();
  expect(String(editEndedCall!.payload.text)).toContain('🏁 <b>Игра завершена</b>');
  expect(String(editEndedCall!.payload.text)).toContain('1. Иван (@ivan_p)');
  expect(editEndedCall!.payload.reply_markup).toEqual({ inline_keyboard: [] });
});
