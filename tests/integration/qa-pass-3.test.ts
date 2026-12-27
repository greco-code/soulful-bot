import type { DraftActor } from '../../src/types/scope';
import { Pool } from 'pg';
import { Bot, type Context, type Transformer } from 'grammy';
import type { Message, Update, User } from 'grammy/types';
import { applyMigrations } from '../../src/db/migrations';
import { OrganisationService } from '../../src/features/organisations/organisationService';
import { EventDraftService } from '../../src/features/events/eventDraftService';
import { EventDiscoveryService } from '../../src/features/events/eventDiscoveryService';
import { PlayerEventService } from '../../src/features/player/playerEventService';
import { AttendanceReviewService } from '../../src/features/attendance/attendanceReviewService';
import { DeliveryWorker } from '../../src/features/delivery/deliveryWorker';
import { quickDateChips } from '../../src/features/administration/commands/quickSchedule';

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
const attendanceReviews = new AttendanceReviewService(pool);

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
let adminDestId: number;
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
    'TRUNCATE organisations, destinations, events, attendees, known_users, admin_sessions, admin_drafts, event_publications, event_cards, attendance_reviews, attendee_broadcasts, player_profiles RESTART IDENTITY CASCADE',
  );
  await organisations.bootstrapAppAdmin(admin.id);

  orgId = await organisations.create(admin.id, 'Soulful Mafclub', admin.id);

  await pool.query(
    `INSERT INTO known_users (user_id, display_name, username) VALUES ($1, 'Иван', 'ivan_p')`,
    [player.id],
  );

  await organisations.bind(
    admin.id,
    orgId,
    -1001,
    0,
    'Регистрация',
    ['registrations', 'announcements'],
    false,
  );

  await organisations.bind(
    admin.id,
    orgId,
    -1002,
    0,
    'bot admin',
    ['admin', 'notifications'],
    true,
  );

  const destRows = (
    await pool.query<{ id: number; chat_id: string }>(
      'SELECT id, chat_id FROM destinations WHERE organisation_id = $1',
      [orgId],
    )
  ).rows;

  regDestId = destRows.find((r) => r.chat_id === '-1001')!.id;
  adminDestId = destRows.find((r) => r.chat_id === '-1002')!.id;

  const adminActor: DraftActor = {
    actorId: admin.id,
    organisationId: orgId,
    chatId: admin.id,
    topicId: 0,
    privateChat: true,
  };

  const venueDraft = await drafts.prepare(adminActor, 'venue', {
    name: '90 Stadium Road',
    address: '90 Stadium Road',
    parking: '',
    contact: '',
    aliases: [],
  });

  await drafts.confirm(adminActor, venueDraft.id, true);
}

beforeAll(async () => {
  await applyMigrations(pool);
});

beforeEach(async () => {
  calls = [];
  messages = new Map();
  sequence = 100;
  await resetData();

  const { setupBotCommands } = await import('../../src/bot');

  bot = new Bot('1:test', { botInfo });
  bot.api.config.use(fakeTelegram);
  setupBotCommands(bot, { apiKey: 'test-key', model: 'gemini-2.5-flash' });
});

afterAll(async () => {
  await pool.end();
});

it('filters past events identically to cancelled events and closes ended posts via DeliveryWorker', async () => {
  const futureRes = await pool.query<{ id: number }>(
    `INSERT INTO events (organisation_id, chat_id, topic_id, message_id, description, max_attendees, starts_at, ends_at, snapshot)
     VALUES ($1, -1001, 0, 201, 'Будущая игра', 14, CURRENT_TIMESTAMP + INTERVAL '2 days', CURRENT_TIMESTAMP + INTERVAL '2 days 4 hours', '{"snapshot":{"venue":{"name":"90 Stadium Road"}}}'::jsonb)
     RETURNING id`,
    [orgId],
  );
  const futureId = futureRes.rows[0].id;

  const endedRes = await pool.query<{ id: number }>(
    `INSERT INTO events (organisation_id, chat_id, topic_id, message_id, description, max_attendees, starts_at, ends_at, snapshot)
     VALUES ($1, -1001, 0, 202, 'Прошедшая игра', 14, CURRENT_TIMESTAMP - INTERVAL '5 hours', CURRENT_TIMESTAMP - INTERVAL '1 hour', '{"snapshot":{"venue":{"name":"90 Stadium Road"}}}'::jsonb)
     RETURNING id`,
    [orgId],
  );
  const endedId = endedRes.rows[0].id;

  await pool.query(`INSERT INTO attendees (event_id, user_id, name) VALUES ($1, $2, 'Иван')`, [
    endedId,
    player.id,
  ]);
  await pool.query(
    `INSERT INTO event_publications (organisation_id, event_id, destination_id, destination_name, chat_id, topic_id, kind, body, state)
     VALUES ($1, $2, $3, 'Регистрация', -1001, 0, 'announcement', 'Анонс', 'pending')`,
    [orgId, endedId, regDestId],
  );

  // Admin & Player upcoming lists both exclude the past event identically to cancelled events
  const adminActor: DraftActor = {
    actorId: admin.id,
    organisationId: orgId,
    chatId: admin.id,
    topicId: 0,
    privateChat: true,
  };

  const upcomingAdmin = await discovery.list(adminActor, false);
  const pastAdmin = await discovery.list(adminActor, true);

  expect(upcomingAdmin.map((row) => row.id)).toEqual([futureId]);
  expect(pastAdmin.map((row) => row.id)).toEqual([endedId]);

  const upcomingPlayer = await playerEvents.upcoming(player.id, 0);

  expect(upcomingPlayer.items.map((row) => row.id)).toEqual([futureId]);

  // DeliveryWorker closes the ended post text with completed copy, removes buttons, and cancels pending publications
  const worker = new DeliveryWorker(pool, bot.api);

  worker.wake();
  await new Promise((resolve) => setTimeout(resolve, 150));
  await worker.stop();

  const editCall = calls.find(
    (c) => c.method === 'editMessageText' && Number(c.payload.message_id) === 202,
  );

  expect(editCall).toBeDefined();
  expect(String(editCall!.payload.text)).toContain('🏁 <b>Игра завершена</b>');
  expect(String(editCall!.payload.text)).toContain('1. Иван (@ivan_p)');
  expect(String(editCall!.payload.text)).toContain('🔒 Запись закрыта');
  expect(editCall!.payload.reply_markup).toEqual({ inline_keyboard: [] });

  const closedRow = (
    await pool.query<{ closed: boolean; pub_state: string }>(
      `SELECT COALESCE((e.snapshot->>'buttons_closed')::boolean, false) AS closed, p.state AS pub_state
       FROM events e JOIN event_publications p ON p.event_id = e.id WHERE e.id = $1`,
      [endedId],
    )
  ).rows[0];

  expect(closedRow.closed).toBe(true);
  expect(closedRow.pub_state).toBe('cancelled');
});

it('resolves replied-to events across alerts, announcements, broadcasts, explicit ID (with org isolation), and date+venue, and handles NL cancel in admin group', async () => {
  const nextSunday = quickDateChips(new Date(), { requireFuture: true })[0].date;

  const eventRes = await pool.query<{ id: number }>(
    `INSERT INTO events (organisation_id, chat_id, topic_id, message_id, description, max_attendees, starts_at, ends_at, snapshot)
     VALUES ($1, -1001, 0, 301, 'Игра на Стадиум Роуд', 14, ($2 || ' 18:00:00 America/Toronto')::timestamptz, ($2 || ' 23:00:00 America/Toronto')::timestamptz, '{"snapshot":{"venue":{"name":"90 Stadium Road"}}}'::jsonb)
     RETURNING id`,
    [orgId, nextSunday],
  );
  const eventId = eventRes.rows[0].id;

  // Another organisation's event — must NEVER be resolved via explicit ID!
  const otherOrgId = await organisations.create(admin.id, 'Other Club', admin.id);

  await organisations.bind(
    admin.id,
    otherOrgId,
    -2001,
    0,
    'Чужая регистрация',
    ['registrations'],
    false,
  );

  const foreignRes = await pool.query<{ id: number }>(
    `INSERT INTO events (organisation_id, chat_id, topic_id, message_id, description, max_attendees, starts_at, ends_at)
     VALUES ($1, -2001, 0, 901, 'Чужая игра', 10, CURRENT_TIMESTAMP + INTERVAL '3 days', CURRENT_TIMESTAMP + INTERVAL '3 days 4 hours')
     RETURNING id`,
    [otherOrgId],
  );
  const foreignEventId = foreignRes.rows[0].id;

  await pool.query(`INSERT INTO attendees (event_id, user_id, name) VALUES ($1, $2, 'Иван')`, [
    eventId,
    player.id,
  ]);

  // Seed below_minimum alert stored in event_publications (exact George screenshot scenario!)
  const opRes = await pool.query<{ id: string }>(
    `INSERT INTO attendance_operations (organisation_id, event_id, request_key, fingerprint, actor_id, action, result)
     VALUES ($1, $2, 'test-alert-op', 'fp-1', $3, 'unregister', '{"status":"changed","before":10,"after":9}'::jsonb)
     RETURNING id`,
    [orgId, eventId, player.id],
  );

  await pool.query(
    `INSERT INTO event_publications (organisation_id, event_id, operation_id, destination_id, destination_name, chat_id, topic_id, kind, body, state, message_id)
     VALUES ($1, $2, $3, $4, 'bot admin', -1002, 0, 'below_minimum', '🔴 Участников меньше минимума', 'sent', 401)`,
    [orgId, eventId, opRes.rows[0].id, adminDestId],
  );

  // Seed attendee broadcast
  await pool.query(
    `INSERT INTO attendee_broadcasts (id, organisation_id, event_id, actor_id, source_chat_id, source_topic_id, settings_revision, event_revision, chat_id, topic_id, destination_name, body, recipients, state, message_id)
     VALUES ('11111111-1111-4111-8111-111111111111', $1, $2, $3, -1002, 0, 0, 1, -1001, 0, 'Регистрация', 'Напоминание', '[]'::jsonb, 'sent', 402)`,
    [orgId, eventId, admin.id],
  );

  const groupAdminActor: DraftActor = {
    actorId: admin.id,
    organisationId: orgId,
    chatId: -1002,
    topicId: 0,
    privateChat: false,
  };

  // (a) DB message link via event_publications (below_minimum alert)
  expect(await discovery.lookup(groupAdminActor, 401)).toBe(eventId);

  // (a) DB message link via attendee_broadcasts in registration chat
  expect(
    await attendanceReviews.resolveReplyEvent(
      {
        actorId: player.id,
        organisationId: orgId,
        chatId: -1001,
        topicId: 0,
        privateChat: false,
        adminSource: false,
      },
      { messageId: 402, text: 'Напоминание', fromBot: true },
    ),
  ).toBe(eventId);

  // (b) Explicit ID parsed from bot message text (even if message_id isn't in DB)
  expect(
    await discovery.lookup(groupAdminActor, 9999, {
      text: `🔴 Участников меньше минимума\nID события: ${eventId}`,
      fromBot: true,
    }),
  ).toBe(eventId);

  // (b) Org isolation: foreign event ID in text MUST NOT resolve!
  expect(
    await discovery.lookup(groupAdminActor, 9998, {
      text: `ID события: ${foreignEventId}`,
      fromBot: true,
    }),
  ).toBeNull();

  // (c) Date + venue fallback from bot message text
  expect(
    await discovery.lookup(groupAdminActor, 9997, {
      text: `Напоминание об игре ${nextSunday}\n📍 90 Stadium Road`,
      fromBot: true,
    }),
  ).toBe(eventId);

  // End-to-end NL Cancel Event in `bot admin` replying to the below_minimum alert
  const alertMessage = {
    message_id: 401,
    date: Math.floor(Date.now() / 1000),
    chat: { id: -1002, type: 'supergroup' as const, title: 'bot admin' },
    from: botInfo,
    text: `🔴 Участников меньше минимума\n\n🗓 ${nextSunday}\n📍 90 Stadium Road\n\nID события: ${eventId}`,
  };

  const replyUpdate: Update = {
    update_id: ++sequence,
    message: {
      message_id: ++sequence,
      date: Math.floor(Date.now() / 1000),
      chat: { id: -1002, type: 'supergroup', title: 'bot admin' },
      from: admin,
      text: 'отмени это событие',
      reply_to_message: alertMessage as never,
    },
  };

  await bot.handleUpdate(replyUpdate);

  // Must NOT ask "Какое событие изменить?" — must show 2-step cancel confirmation!
  const confirmSend = calls.find(
    (c) =>
      c.method === 'sendMessage' &&
      Number(c.payload.chat_id) === -1002 &&
      String(c.payload.text ?? '').includes('🗑 Отменить игру?'),
  );

  expect(confirmSend).toBeDefined();
  expect(String(confirmSend!.payload.text)).toContain('90 Stadium Road');

  const confirmMarkup = (
    confirmSend!.payload.reply_markup as {
      inline_keyboard: { text: string; callback_data: string }[][];
    }
  ).inline_keyboard;
  const confirmBtn = confirmMarkup.flat().find((b) => b.text === '🗑 Отменить игру');

  expect(confirmBtn).toBeDefined();
  expect(confirmMarkup.flat().some((b) => b.text === '✖ Отмена')).toBe(true);

  // Click [ 🗑 Отменить игру ] -> cancels the event, updates group registration post, notifies player!
  const confirmMessageId = [...messages.values()].find((m) =>
    m.text.includes('🗑 Отменить игру?'),
  )!.message_id;

  await bot.handleUpdate({
    update_id: ++sequence,
    callback_query: {
      id: `cb-${sequence}`,
      from: admin,
      chat_instance: 'ci-admin',
      data: confirmBtn!.callback_data,
      message: messages.get(`-1002:${confirmMessageId}`),
    },
  });

  const cancelledRow = (
    await pool.query<{ registration_deleted: boolean; cancelled: boolean }>(
      `SELECT registration_deleted, COALESCE((snapshot->>'cancelled')::boolean, false) AS cancelled FROM events WHERE id = $1`,
      [eventId],
    )
  ).rows[0];

  expect(cancelledRow).toEqual({ registration_deleted: true, cancelled: true });

  const updatedRegPost = calls.find(
    (c) => c.method === 'editMessageText' && Number(c.payload.message_id) === 301,
  );

  expect(updatedRegPost).toBeDefined();
  expect(String(updatedRegPost!.payload.text)).toContain('🚫 <b>Игра отменена</b>');
  expect(updatedRegPost!.payload.reply_markup).toEqual({ inline_keyboard: [] });

  const dmSent = calls.find(
    (c) =>
      c.method === 'sendMessage' &&
      Number(c.payload.chat_id) === player.id &&
      String(c.payload.text ?? '').includes('🚫 Игра отменена'),
  );

  expect(dmSent).toBeDefined();
});

it('P2-UX-01: processes rapid sequential player DM taps (register -> +1 -> +1 -> -1 -> unregister -> register) with non-empty Russian toasts and cache_time: 0', async () => {
  const eventRes = await pool.query<{ id: number }>(
    `INSERT INTO events (organisation_id, chat_id, topic_id, message_id, description, max_attendees, starts_at, ends_at, snapshot)
     VALUES ($1, -1001, 0, 501, 'Быстрые клики', 4, CURRENT_TIMESTAMP + INTERVAL '2 days', CURRENT_TIMESTAMP + INTERVAL '2 days 4 hours', '{"snapshot":{"venue":{"name":"90 Stadium Road"}}}'::jsonb)
     RETURNING id`,
    [orgId],
  );
  const eventId = eventRes.rows[0].id;

  const dmCard = makeMessage(player.id, 'Карточка игры');

  const tap = async (data: string) => {
    const startIdx = calls.length;

    await bot.handleUpdate({
      update_id: ++sequence,
      callback_query: {
        id: `cb-${sequence}`,
        from: player,
        chat_instance: 'ci-player',
        data,
        message: dmCard,
      },
    });

    const newCalls = calls.slice(startIdx);
    const ack = newCalls.find((c) => c.method === 'answerCallbackQuery');

    return ack?.payload;
  };

  // Rapid sequential taps with zero delay between them:
  // 1. Записаться (0 -> 1)
  const ackRegister = await tap(`p:a:r:${eventId}:ev:0`);

  expect(ackRegister).toMatchObject({ text: 'Вы записаны.', cache_time: 0 });

  // 2. +1 #1 immediately after Записаться (1 -> 2)
  const ackGuest1 = await tap(`p:a:g:${eventId}:ev:0`);

  expect(ackGuest1).toMatchObject({ text: '+1 добавлен.', cache_time: 0 });

  // 3. +1 #2 immediately after +1 #1 (2 -> 3)
  const ackGuest2 = await tap(`p:a:g:${eventId}:ev:0`);

  expect(ackGuest2).toMatchObject({ text: '+1 добавлен.', cache_time: 0 });

  // 4. -1 immediately after +1 #2 (3 -> 2)
  const ackRemoveGuest = await tap(`p:a:d:${eventId}:ev:0`);

  expect(ackRemoveGuest).toMatchObject({ text: '+1 удалён.', cache_time: 0 });

  // 5. Да, отменить (2 -> 0)
  const ackUnregister = await tap(`p:a:uk:${eventId}:ev:0`);

  expect(ackUnregister).toMatchObject({
    text: 'Запись и ваши гости (+1) отменены.',
    cache_time: 0,
  });

  // 6. Записаться immediately after Да, отменить (0 -> 1)
  const ackReRegister = await tap(`p:a:r:${eventId}:ev:0`);

  expect(ackReRegister).toMatchObject({ text: 'Вы записаны.', cache_time: 0 });

  const count = Number(
    (await pool.query('SELECT count(*) FROM attendees WHERE event_id = $1', [eventId])).rows[0]
      .count,
  );

  expect(count).toBe(1);
});
