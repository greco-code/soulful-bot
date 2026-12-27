import type { DraftActor } from '../../src/types/scope';
import { Pool } from 'pg';
import { Bot, type Context, type Transformer } from 'grammy';
import type { InlineKeyboardMarkup, Message, Update, User } from 'grammy/types';
import { applyMigrations } from '../../src/db/migrations';
import { OrganisationService } from '../../src/features/organisations/organisationService';
import { EventDraftService } from '../../src/features/events/eventDraftService';
import { EventDiscoveryService } from '../../src/features/events/eventDiscoveryService';
import { AttendanceService } from '../../src/features/attendance/attendanceService';
import { interpretEvent } from '../../src/ai/gemini';
import { resetAiRateLimiter } from '../../src/ai/aiGuardrails';
import { conversationMemory } from '../../src/ai/conversationMemory';

jest.mock('../../src/db/db', () => ({ pool, getDbClient: () => pool.connect() }));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../src/ai/gemini', () => ({
  interpretEvent: jest.fn(),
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
const player: User = { id: 100, is_bot: false, first_name: 'Анна', username: 'anna_p' };

type Call = { method: string; payload: Record<string, unknown> };

let bot: Bot<Context>;
let calls: Call[];
let messages: Map<string, Message.TextMessage>;
let sequence: number;
let orgId: number;
let venue1Id: number;
let venue2Id: number;
let loungeVenueId: number;

function adminActor(): DraftActor {
  return {
    actorId: admin.id,
    organisationId: orgId,
    chatId: admin.id,
    topicId: 0,
    privateChat: true,
  };
}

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
    return {
      ok: true,
      result: makeMessage(
        Number(data.chat_id),
        String(data.text ?? ''),
        data.message_thread_id ? Number(data.message_thread_id) : undefined,
      ),
    } as never;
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

  if (method === 'getChat') {
    const chatId = Number(data.chat_id);

    return {
      ok: true,
      result: { id: chatId, type: chatId > 0 ? 'private' : 'supergroup' },
    } as never;
  }

  return { ok: true, result: true } as never;
};

async function resetData(): Promise<void> {
  jest.mocked(interpretEvent).mockReset();
  await pool.query(
    'TRUNCATE organisations, destinations, events, attendees, known_users, admin_sessions, admin_drafts, event_publications, event_cards, attendance_reviews, attendee_broadcasts, player_profiles, venues RESTART IDENTITY CASCADE',
  );
  await organisations.bootstrapAppAdmin(admin.id);

  orgId = await organisations.create(admin.id, 'Soulful Mafclub', admin.id);
  resetAiRateLimiter();
  conversationMemory.clear();

  await pool.query(
    `INSERT INTO known_users (user_id, display_name, username) VALUES ($1, 'Анна', 'anna_p')`,
    [player.id],
  );

  await organisations.bind(
    admin.id,
    orgId,
    -1004487594579,
    3,
    'Games Topic',
    ['registrations', 'announcements'],
    false,
  );

  const actor = adminActor();

  const defaultsDraft = await drafts.prepare(actor, 'defaults', {
    startTime: '19:00',
    endTime: '23:00',
    min: 8,
    max: 14,
    price: 20,
    currency: 'CAD',
    payment: 'E-transfer на test@example.com',
    template: 'Мафия',
  });

  await drafts.confirm(actor, defaultsDraft.id, true);

  for (const venue of [
    {
      name: '50 High Park Ave',
      address: '50 High Park Ave, Toronto',
      parking: '',
      contact: '',
      aliases: ['High Park'],
    },
    {
      name: '90 Stadium Road',
      address: '90 Stadium Road, Toronto',
      parking: '',
      contact: '',
      aliases: ['Stadium'],
    },
    {
      name: '[QA-TEST] AI Lounge',
      address: '123 Lounge Ave',
      parking: '',
      contact: '',
      aliases: [],
    },
  ]) {
    const draft = await drafts.prepare(actor, 'venue', venue);

    await drafts.confirm(actor, draft.id, true);
  }

  const venueRows = (
    await pool.query<{ id: number; name: string }>(
      'SELECT id, name FROM venues WHERE organisation_id = $1 ORDER BY id',
      [orgId],
    )
  ).rows;

  venue1Id = venueRows.find((r) => r.name === '50 High Park Ave')!.id;
  venue2Id = venueRows.find((r) => r.name === '90 Stadium Road')!.id;
  loungeVenueId = venueRows.find((r) => r.name === '[QA-TEST] AI Lounge')!.id;

  await drafts.setDefaultVenue(actor, venue1Id);

  await pool.query(
    `INSERT INTO admin_sessions (actor_id, chat_id, topic_id, organisation_id, token)
     VALUES ($1, $1, 0, $2, 'abcd1234abcd1234')`,
    [admin.id, orgId],
  );
}

async function createEvent(
  date: string,
  startTime: string,
  endTime: string,
  venueId: number,
  maxAttendees = 14,
): Promise<number> {
  const actor = adminActor();

  const draft = await drafts.prepare(actor, 'event', {
    venueId,
    date,
    endDate: date,
    settings: {
      startTime,
      endTime,
      min: 2,
      max: maxAttendees,
      price: 20,
      currency: 'CAD',
      template: `Игра ${date}`,
    },
  });

  const created = await drafts.confirm(actor, draft.id, true);

  if (!created.eventId) {
    throw new Error('Expected created event');
  }

  await pool.query(
    `UPDATE events SET chat_id = '-1004487594579', topic_id = 3, message_id = $2 WHERE id = $1`,
    [created.eventId, ++sequence],
  );

  return created.eventId;
}

async function sendAdminDm(text: string, replyToMessageId?: number): Promise<void> {
  const replyMessage = replyToMessageId
    ? messages.get(`${admin.id}:${replyToMessageId}`)
    : undefined;

  const update: Update = {
    update_id: ++sequence,
    message: {
      message_id: ++sequence,
      date: Math.floor(Date.now() / 1000),
      chat: { id: admin.id, type: 'private', first_name: admin.first_name },
      from: admin,
      text,
      ...(replyMessage
        ? { reply_to_message: { ...replyMessage, reply_to_message: undefined } }
        : {}),
    },
  };

  await bot.handleUpdate(update);
}

async function clickButton(data: string, messageId: number): Promise<void> {
  const update: Update = {
    update_id: ++sequence,
    callback_query: {
      id: `cb-${++sequence}`,
      from: admin,
      chat_instance: 'ci-1',
      data,
      message: messages.get(`${admin.id}:${messageId}`),
    },
  };

  await bot.handleUpdate(update);
}

function findCallback(match: (text: string) => boolean): { data: string; messageId: number } {
  for (let i = calls.length - 1; i >= 0; i -= 1) {
    const call = calls[i];

    if (call.method !== 'sendMessage' && call.method !== 'editMessageText') {
      continue;
    }

    const markup = call.payload.reply_markup as InlineKeyboardMarkup | undefined;

    if (!markup?.inline_keyboard) {
      continue;
    }

    for (const row of markup.inline_keyboard) {
      for (const button of row) {
        if ('callback_data' in button && match(button.text)) {
          const msgId =
            call.method === 'editMessageText'
              ? Number(call.payload.message_id)
              : ([...messages.values()]
                  .filter((m) => m.chat.id === admin.id)
                  .sort((a, b) => b.message_id - a.message_id)[0]?.message_id ?? 1);

          return { data: button.callback_data, messageId: msgId };
        }
      }
    }
  }

  throw new Error('Matching button not found');
}

function allDmTexts(): string {
  return calls
    .filter(
      (c) =>
        (c.method === 'sendMessage' || c.method === 'editMessageText') &&
        Number(c.payload.chat_id) === admin.id,
    )
    .map((c) => String(c.payload.text ?? ''))
    .join('\n---\n');
}

async function attendeeNames(eventId: number): Promise<string[]> {
  const { rows } = await pool.query<{ name: string }>(
    'SELECT name FROM attendees WHERE event_id = $1 ORDER BY id',
    [eventId],
  );

  return rows.map((r) => r.name);
}

beforeAll(async () => {
  await applyMigrations(pool);
});

beforeEach(async () => {
  jest.clearAllMocks();
  calls = [];
  messages = new Map();
  sequence = 1000;
  await resetData();

  const { setupBotCommands } = await import('../../src/bot');

  bot = new Bot<Context>('1:test', { botInfo });
  bot.api.config.use(fakeTelegram);
  setupBotCommands(bot, { apiKey: 'synthetic', model: 'gemini-3.5-flash-lite' });
});

afterAll(async () => {
  await pool.end();
});

describe('Pass 6 PostgreSQL integration regressions', () => {
  it('P6-BUG-05 & P6-BUG-03: manual_add with +1 inserts 2 atomic slots, respects capacity, shows in live roster query, and direct remove works', async () => {
    const dec28Id = await createEvent('2029-12-28', '20:00', '23:30', venue2Id, 3);

    const { rows: evRows } = await pool.query<{ message_id: number }>(
      'SELECT message_id FROM events WHERE id = $1',
      [dec28Id],
    );

    await attendance.change({
      organisationId: orgId,
      eventId: dec28Id,
      actorId: player.id,
      actorName: 'Анна',
      actorUsername: 'anna_p',
      requestKey: 'seed-anna',
      source: { chatId: -1004487594579, topicId: 3, messageId: evRows[0].message_id },
      action: { kind: 'register', name: 'Анна' },
    });

    // 1/3 taken -> adding "Тест Игрок +1" executes immediately and takes 2 slots -> 3/3 full
    jest.mocked(interpretEvent).mockResolvedValueOnce({
      action: 'attendance',
      venueRef: null,
      eventRef: 'E1',
      date: null,
      endDate: null,
      startTime: null,
      endTime: null,
      missing: null,
      attendance: { kind: 'manual_add', name: 'Тест Игрок', guests: 1 },
    });
    await sendAdminDm('Добавь Тест Игрок +1 на игру 28 декабря 2029');

    expect(await attendeeNames(dec28Id)).toEqual(['Анна', 'Тест Игрок', 'Тест Игрок (+1)']);

    // Capacity is now 3/3 -> adding another +1 must fail atomically with 0 partial rows inserted
    const fullResult = await attendance.change({
      organisationId: orgId,
      eventId: dec28Id,
      actorId: admin.id,
      requestKey: 'overflow-add',
      source: { chatId: -1004487594579, topicId: 3, messageId: evRows[0].message_id },
      action: { kind: 'manual_add', name: 'Лишний', guests: 1 },
    });

    expect(fullResult.status).toBe('full');
    expect(await attendeeNames(dec28Id)).toHaveLength(3);

    // P6-BUG-03: Natural Russian roster query returns all 3 attendees
    calls = [];
    jest.mocked(interpretEvent).mockResolvedValueOnce({
      action: 'attendance_query',
      venueRef: null,
      eventRef: 'E1',
      date: null,
      endDate: null,
      startTime: null,
      endTime: null,
      missing: null,
      attendanceQuery: { kind: 'roster', page: 0 },
    });
    await sendAdminDm('кто записан на игру 28 декабря 2029?');

    const dm = allDmTexts();

    expect(dm).toContain('Анна');
    expect(dm).toContain('Тест Игрок');
    expect(dm).toContain('Тест Игрок (+1)');
    expect(dm).toContain('3/3');

    // Direct Russian remove works immediately without reply_to_message or Да/Нет confirmation
    calls = [];
    jest.mocked(interpretEvent).mockResolvedValueOnce({
      action: 'attendance',
      venueRef: null,
      eventRef: 'E1',
      date: null,
      endDate: null,
      startTime: null,
      endTime: null,
      missing: null,
      attendance: { kind: 'manual_remove', name: 'Анна' },
    });
    await sendAdminDm('Убери Анна с игры 28 декабря 2029');

    expect(await attendeeNames(dec28Id)).toEqual(['Тест Игрок', 'Тест Игрок (+1)']);
  });

  it('P6-BUG-07 & P6-BUG-06: Dec 27 & Dec 28 events resolve strictly by Toronto date for broadcast & cancel without silent fallback', async () => {
    const dec27Id = await createEvent('2029-12-27', '17:00', '22:00', venue1Id);
    const dec28Id = await createEvent('2029-12-28', '20:00', '23:30', venue2Id);

    // 1. Broadcast targeting a non-existent date (29 декабря) must NEVER fall back to Dec 27!
    jest.mocked(interpretEvent).mockResolvedValueOnce({
      action: 'notify_attendees',
      venueRef: null,
      eventRef: 'E1',
      date: null,
      endDate: null,
      startTime: null,
      endTime: null,
      missing: null,
      broadcast: { text: 'Проверка' },
    });
    await sendAdminDm('Напиши участникам игры 29 декабря 2029: Проверка');
    expect(allDmTexts()).toContain('29 декабря 2029');
    expect(allDmTexts()).toContain('не найдено');

    // 2. Direct cancel for Dec 28 resolves ONLY dec28Id and leaves dec27Id active
    calls = [];
    jest.mocked(interpretEvent).mockResolvedValueOnce({
      action: 'cancel_event',
      venueRef: null,
      eventRef: 'E2',
      date: '2029-12-28',
      endDate: null,
      startTime: null,
      endTime: null,
      missing: null,
    });
    await sendAdminDm('отмени игру 28 декабря 2029');

    const cancelConfirm = findCallback(
      (t) => t.includes('Отменить игру') || t.includes('Подтвердить'),
    );

    await clickButton(cancelConfirm.data, cancelConfirm.messageId);

    const { rows } = await pool.query<{ id: number; cancelled: boolean }>(
      `SELECT id, COALESCE((snapshot->>'cancelled')::boolean, false) AS cancelled FROM events ORDER BY id`,
    );

    expect(rows).toEqual([
      { id: dec27Id, cancelled: false },
      { id: dec28Id, cancelled: true },
    ]);
  });

  it('P6-BUG-01, P6-BUG-04 & P6-UX-02: NL create + multi-turn follow-up saves exact Toronto date/time, CAD currency, custom title, and refined price in Postgres', async () => {
    jest
      .mocked(interpretEvent)
      .mockResolvedValueOnce({
        action: 'create_event',
        venueRef: 'V1',
        eventRef: null,
        date: '2029-12-28', // hallucinated date
        endDate: null,
        startTime: null,
        endTime: null,
        missing: null,
        eventPatch: {
          startInMinutes: 1140, // hallucinated offset
          durationMinutes: 240,
          min: 2,
          max: 6,
          price: 15,
          currency: 'USD', // hallucinated USD for bare 15$
        },
      })
      .mockResolvedValueOnce({
        action: 'edit_event',
        venueRef: null,
        eventRef: null,
        date: null,
        endDate: null,
        startTime: null,
        endTime: null,
        missing: null,
        eventPatch: {
          price: 25,
          currency: 'USD', // hallucinated USD for bare 25$
        },
      });

    await sendAdminDm(
      'Создай игру [QA-TEST] AI Game на 31 декабря 2029 с 19:00 до 23:00, площадка 50 High Park Ave, минимум 2 максимум 6, цена 15$',
    );

    // Follow-up refinement on the open Create Preview!
    calls = [];
    await sendAdminDm('поменяй цену на 25$');

    const saveBtn = findCallback(
      (t) => t.includes('Сохранить') || t.includes('Создать') || t.includes('Опубликовать'),
    );

    await clickButton(saveBtn.data, saveBtn.messageId);

    const { rows } = await pool.query<{
      starts_at: Date;
      ends_at: Date;
      max_attendees: number;
      description: string;
      snapshot: { snapshot?: { settings?: Record<string, unknown> } };
    }>(
      'SELECT starts_at, ends_at, max_attendees, description, snapshot FROM events ORDER BY id DESC LIMIT 1',
    );

    expect(rows).toHaveLength(1);
    // 2029-12-31 19:00-23:00 America/Toronto (EST, UTC-5) -> 2030-01-01T00:00:00Z .. 04:00:00Z
    expect(rows[0].starts_at.toISOString()).toBe('2030-01-01T00:00:00.000Z');
    expect(rows[0].ends_at.toISOString()).toBe('2030-01-01T04:00:00.000Z');
    expect(rows[0].max_attendees).toBe(6);
    expect(rows[0].snapshot.snapshot?.settings?.min).toBe(2);
    expect(rows[0].snapshot.snapshot?.settings?.price).toBe(25);
    expect(rows[0].snapshot.snapshot?.settings?.currency).toBe('CAD');
    expect(rows[0].description).toContain('[QA-TEST] AI Game');
  });

  it('P6-UX-01: NL venue delete blocks default/active venues and deletes unused venue after 2-step confirmation', async () => {
    await createEvent('2029-12-28', '20:00', '23:30', venue2Id);

    // 1. Default venue blocked
    jest.mocked(interpretEvent).mockResolvedValueOnce({
      action: 'delete_venue',
      venueRef: 'V1',
      eventRef: null,
      date: null,
      endDate: null,
      startTime: null,
      endTime: null,
      missing: null,
    });
    await sendAdminDm('удали площадку 50 High Park Ave');
    expect(allDmTexts()).toContain('по умолчанию');

    // 2. Venue with active upcoming game blocked
    calls = [];
    jest.mocked(interpretEvent).mockResolvedValueOnce({
      action: 'delete_venue',
      venueRef: 'V2',
      eventRef: null,
      date: null,
      endDate: null,
      startTime: null,
      endTime: null,
      missing: null,
    });
    await sendAdminDm('удали площадку 90 Stadium Road');
    expect(allDmTexts()).toContain('предстоящих играх');

    // 3. Unused venue opens 2-step confirm and deletes cleanly from Postgres
    calls = [];
    jest.mocked(interpretEvent).mockResolvedValueOnce({
      action: 'delete_venue',
      venueRef: 'V3',
      eventRef: null,
      date: null,
      endDate: null,
      startTime: null,
      endTime: null,
      missing: null,
    });
    await sendAdminDm('удали площадку [QA-TEST] AI Lounge');

    const deleteConfirm = findCallback((t) => t.includes('Удалить площадку'));

    await clickButton(deleteConfirm.data, deleteConfirm.messageId);

    const { rows } = await pool.query<{ id: number }>('SELECT id FROM venues WHERE id = $1', [
      loungeVenueId,
    ]);

    expect(rows).toHaveLength(0);
  });

  it('P7-BUG-02: manual_add +1 reports игроков: 1, гостей: 1 and manual_remove cascades to delete both rows leaving 0 attendees', async () => {
    const dec31Id = await createEvent('2029-12-31', '19:00', '23:00', venue1Id, 8);

    // 1. Add manual player +1 via NL (executes immediately)
    jest.mocked(interpretEvent).mockResolvedValueOnce({
      action: 'attendance',
      venueRef: null,
      eventRef: 'E1',
      date: '2029-12-31',
      endDate: null,
      startTime: null,
      endTime: null,
      missing: null,
      attendance: { kind: 'manual_add', name: 'Тест Игрок', guests: 1 },
    });
    await sendAdminDm('Добавь Тест Игрок +1 на игру 31 декабря 2029');

    expect(await attendeeNames(dec31Id)).toEqual(['Тест Игрок', 'Тест Игрок (+1)']);

    // Verify Admin card & summary report игроков: 1 (registered: 0 + manual: 1), гостей: 1
    const card = await discovery.event(adminActor(), dec31Id);

    expect(card.attendance).toBe(2);
    expect(card.registered).toBe(0);
    expect(card.manual).toBe(1);
    expect(card.guests).toBe(1);

    const summary = await discovery.attendanceSummary(adminActor(), dec31Id);

    expect(summary.manual).toBe(1);
    expect(summary.guests).toBe(1);

    // Verify removableAttendees links the +1 guest under Тест Игрок (not an unlinked second player)
    const removable = await discovery.removableAttendees(adminActor(), dec31Id);

    expect(removable).toHaveLength(1);
    expect(removable[0]).toMatchObject({ name: 'Тест Игрок', guests: 1 });

    // 2. Remove manual player via NL -> MUST cascade-delete Тест Игрок (+1) immediately (0/8, zero orphans!)
    calls = [];
    jest.mocked(interpretEvent).mockResolvedValueOnce({
      action: 'attendance',
      venueRef: null,
      eventRef: 'E1',
      date: '2029-12-31',
      endDate: null,
      startTime: null,
      endTime: null,
      missing: null,
      attendance: { kind: 'manual_remove', name: 'Тест Игрок' },
    });
    await sendAdminDm('Убери Тест Игрок с игры 31 декабря 2029');

    expect(await attendeeNames(dec31Id)).toEqual([]);

    const cardAfter = await discovery.event(adminActor(), dec31Id);

    expect(cardAfter.attendance).toBe(0);
    expect(cardAfter.manual).toBe(0);
    expect(cardAfter.guests).toBe(0);
  });

  it('P7-BUG-01: complete NL create_event succeeds even when Gemini emits reformatted template, synthesized registrationText, and echoed defaults', async () => {
    jest.mocked(interpretEvent).mockResolvedValueOnce({
      action: 'create_event',
      venueRef: 'V1',
      eventRef: null,
      date: '2029-12-31',
      endDate: null,
      startTime: '19:00',
      endTime: '23:00',
      missing: null,
      eventPatch: {
        min: 2,
        max: 6,
        price: 15,
        currency: 'USD',
        template: 'Игра [QA-TEST] AI Game!',
        registrationText: '[QA-TEST] AI Game 31.12.2029 19:00-23:00',
        payment: '$15 CAD',
        announcementTemplate: 'Записываемся!',
      },
    });

    await sendAdminDm(
      'Создай игру [QA-TEST] AI Game на 31 декабря 2029 с 19:00 до 23:00, площадка 50 High Park Ave, минимум 2 максимум 6, цена 15$',
    );

    expect(allDmTexts()).not.toContain('Новый текст должен быть указан явно');

    const saveBtn = findCallback(
      (t) => t.includes('Сохранить') || t.includes('Создать') || t.includes('Опубликовать'),
    );

    await clickButton(saveBtn.data, saveBtn.messageId);

    const { rows } = await pool.query<{
      starts_at: Date;
      ends_at: Date;
      max_attendees: number;
      description: string;
      snapshot: { snapshot?: { settings?: Record<string, unknown> } };
    }>(
      'SELECT starts_at, ends_at, max_attendees, description, snapshot FROM events ORDER BY id DESC LIMIT 1',
    );

    expect(rows).toHaveLength(1);
    expect(rows[0].starts_at.toISOString()).toBe('2030-01-01T00:00:00.000Z');
    expect(rows[0].ends_at.toISOString()).toBe('2030-01-01T04:00:00.000Z');
    expect(rows[0].max_attendees).toBe(6);
    expect(rows[0].snapshot.snapshot?.settings?.min).toBe(2);
    expect(rows[0].snapshot.snapshot?.settings?.price).toBe(15);
    expect(rows[0].snapshot.snapshot?.settings?.currency).toBe('CAD');
    expect(rows[0].snapshot.snapshot?.settings?.payment).toBe('E-transfer на test@example.com');
    expect(rows[0].description).toContain('[QA-TEST] AI Game');
  });

  it('P12-BUG-01: textless notify_attendees rejects 0-recipient games immediately and handles native-reply broadcast preview for >=1 recipients', async () => {
    const jan1Id = await createEvent('2030-01-01', '18:00', '22:00', venue1Id, 25);

    // 1. 0 recipients -> rejects immediately without asking for message text or edit_event prompt
    jest.mocked(interpretEvent).mockResolvedValueOnce({
      action: 'notify_attendees',
      venueRef: null,
      eventRef: 'E1',
      date: null,
      endDate: null,
      startTime: null,
      endTime: null,
      missing: null,
      broadcast: null,
    });
    await sendAdminDm('Напиши всем участникам игры 1 января 2030');

    expect(allDmTexts()).toContain('Нет зарегистрированных участников с аккаунтами Telegram');
    expect(allDmTexts()).not.toContain('Что изменить');

    // 2. Register 1 Telegram player -> textless notify_attendees prompts for text, native Telegram Reply opens broadcast preview!
    const evRows = (
      await pool.query<{ message_id: number }>('SELECT message_id FROM events WHERE id = $1', [
        jan1Id,
      ])
    ).rows;

    await attendance.change({
      organisationId: orgId,
      eventId: jan1Id,
      actorId: player.id,
      actorName: 'Анна',
      actorUsername: 'anna_p',
      requestKey: 'p12-bcast-anna',
      source: { chatId: -1004487594579, topicId: 3, messageId: evRows[0].message_id },
      action: { kind: 'register', name: 'Анна' },
    });

    calls = [];
    jest.mocked(interpretEvent).mockResolvedValueOnce({
      action: 'notify_attendees',
      venueRef: null,
      eventRef: 'E1',
      date: null,
      endDate: null,
      startTime: null,
      endTime: null,
      missing: null,
      broadcast: null,
    });
    await sendAdminDm('Напиши всем участникам игры 1 января 2030');

    expect(allDmTexts()).toContain('Пришлите точный текст сообщения участникам.');

    const promptMsg = [...messages.values()]
      .reverse()
      .find((m) => m.text.includes('Пришлите точный текст сообщения участникам.'));

    expect(promptMsg).toBeDefined();

    // Native Telegram Reply to the prompt -> opens broadcast confirmation preview with Publish button!
    calls = [];
    await sendAdminDm('[QA-TEST] Проверка reply-to-prompt', promptMsg!.message_id);

    expect(allDmTexts()).toContain('[QA-TEST] Проверка reply-to-prompt');
    expect(allDmTexts()).toContain('Упоминаний: 1');

    const publishBtn = findCallback((t) => t.includes('Опубликовать в чат'));

    expect(publishBtn.data).toBeTruthy();
  });

  it('P12-UX-01: ambiguous roster query shows clickable 2-game inline picker, renders chosen roster, and supports "еще раз" follow-up', async () => {
    const dec28Id = await createEvent('2029-12-28', '17:00', '22:00', venue1Id, 25);

    await createEvent('2030-01-03', '18:00', '23:00', venue2Id, 25);

    const evRows = (
      await pool.query<{ message_id: number }>('SELECT message_id FROM events WHERE id = $1', [
        dec28Id,
      ])
    ).rows;

    await attendance.change({
      organisationId: orgId,
      eventId: dec28Id,
      actorId: player.id,
      actorName: 'Анна',
      actorUsername: 'anna_p',
      requestKey: 'p12-ux01-anna',
      source: { chatId: -1004487594579, topicId: 3, messageId: evRows[0].message_id },
      action: { kind: 'register', name: 'Анна' },
    });

    calls = [];
    jest.mocked(interpretEvent).mockResolvedValueOnce({
      action: 'attendance_query',
      venueRef: null,
      eventRef: null,
      date: null,
      endDate: null,
      startTime: null,
      endTime: null,
      missing: null,
      attendanceQuery: { kind: 'roster', page: 0 },
    });
    await sendAdminDm('Пока список участников');

    const dec28Btn = findCallback((t) => t.includes('50 High Park'));

    expect(dec28Btn.data).toBe(`ev:qpick:r:${dec28Id}`);

    // Tap the Dec 28 picker button -> immediately displays Dec 28 roster!
    calls = [];
    await clickButton(dec28Btn.data, dec28Btn.messageId);
    expect(allDmTexts()).toContain('Текущий состав');
    expect(allDmTexts()).toContain('Анна');

    // Follow-up "еще раз" receives recentTurns + contextEventRef and repeats Dec 28 roster!
    calls = [];
    jest.mocked(interpretEvent).mockResolvedValueOnce({
      action: 'attendance_query',
      venueRef: null,
      eventRef: 'E1',
      date: null,
      endDate: null,
      startTime: null,
      endTime: null,
      missing: null,
      attendanceQuery: { kind: 'roster', page: 0 },
    });
    await sendAdminDm('еще раз');
    expect(allDmTexts()).toContain('Текущий состав');
    expect(allDmTexts()).toContain('Анна');
  });

  it('P12-UX-02: explicit own-nickname NL ("Мой ник Vesper" / "Удали мой ник") applies immediately and syncs active upcoming games', async () => {
    const dec28Id = await createEvent('2029-12-28', '17:00', '22:00', venue1Id, 25);

    const evRows = (
      await pool.query<{ message_id: number }>('SELECT message_id FROM events WHERE id = $1', [
        dec28Id,
      ])
    ).rows;

    await attendance.change({
      organisationId: orgId,
      eventId: dec28Id,
      actorId: admin.id,
      actorName: 'George',
      actorUsername: 'george_admin',
      requestKey: 'p12-ux02-reg',
      source: { chatId: -1004487594579, topicId: 3, messageId: evRows[0].message_id },
      action: { kind: 'register', name: 'George' },
    });

    calls = [];
    jest.mocked(interpretEvent).mockResolvedValueOnce({
      action: 'set_nickname',
      venueRef: null,
      eventRef: null,
      date: null,
      endDate: null,
      startTime: null,
      endTime: null,
      missing: null,
      profilePatch: { nickname: 'Vesper' },
    });
    await sendAdminDm('Мой ник Vesper');

    expect(allDmTexts()).toContain('Игровой ник сохранён: Vesper');
    expect(allDmTexts()).not.toContain('Сохранить изменения?');
    expect(await attendeeNames(dec28Id)).toEqual(['Vesper']);

    calls = [];
    jest.mocked(interpretEvent).mockResolvedValueOnce({
      action: 'clear_nickname',
      venueRef: null,
      eventRef: null,
      date: null,
      endDate: null,
      startTime: null,
      endTime: null,
      missing: null,
      profilePatch: null,
    });
    await sendAdminDm('Удали мой ник');

    expect(allDmTexts()).toContain('Игровой ник удалён');
    expect(allDmTexts()).not.toContain('Сохранить изменения?');
    expect(await attendeeNames(dec28Id)).toEqual(['George']);
  });
});
