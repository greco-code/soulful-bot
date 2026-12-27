import type { DraftActor } from '../../src/types/scope';
import { Pool } from 'pg';
import { Bot, type Context, type Transformer } from 'grammy';
import type { Message, Update, User } from 'grammy/types';
import type { GenerateContentParameters } from '@google/genai';
import { applyMigrations } from '../../src/db/migrations';
import { OrganisationService } from '../../src/features/organisations/organisationService';
import { EventDraftService } from '../../src/features/events/eventDraftService';
import { PublicationService } from '../../src/features/delivery/publicationService';
import { AdminSessionService } from '../../src/features/administration/adminSessionService';

jest.mock('../../src/db/db', () => ({ pool, getDbClient: () => pool.connect() }));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('node-fetch', () => () => {
  throw new Error('Integration tests must not contact Telegram');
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
const publications = new PublicationService(pool);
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
const player: User = { id: 100, is_bot: false, first_name: 'Иван', username: 'ivan_p' };
const otherPlayer: User = { id: 101, is_bot: false, first_name: 'Ольга', username: 'olga_p' };

type Call = { method: string; payload: Record<string, unknown> };

let bot: Bot<Context>;
let calls: Call[];
let messages: Map<string, Message.TextMessage>;
let sequence: number;
let orgId: number;
let eventId: number;
let regMessage: Message.TextMessage;

function chat(chatId: number) {
  return chatId > 0
    ? { id: chatId, type: 'private' as const, first_name: 'Test' }
    : {
        id: chatId,
        type: 'supergroup' as const,
        title: 'Soulful Mafclub',
        is_forum: true as const,
      };
}

function storedMessage(chatId: number, messageId: number): Message.TextMessage {
  const value = messages.get(`${chatId}:${messageId}`);

  if (!value) {
    throw new Error(`No synthetic message ${chatId}:${messageId}`);
  }

  return value;
}

async function createBot() {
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

    if (method === 'sendMessage' || method === 'editMessageText') {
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
        text: String(payload.text ?? ''),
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

  instance.api.config.use(transport as Transformer);
  setupBotCommands(instance, { apiKey: 'synthetic-key', model: 'gemini-3.5-flash-lite' });

  return instance;
}

async function sendText(
  value: string,
  from: User,
  chatId = from.id,
  topic = 0,
  reply?: Message.TextMessage,
): Promise<void> {
  const update: Update = {
    update_id: ++sequence,
    message: {
      message_id: ++sequence,
      date: 0,
      chat: chat(chatId),
      from,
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

async function press(data: string, msg: Message.TextMessage, from: User): Promise<void> {
  await bot.handleUpdate({
    update_id: ++sequence,
    callback_query: {
      id: `cb-${sequence}`,
      from,
      chat_instance: 'synthetic',
      data,
      message: msg,
    },
  });
}

async function publishEvent(
  organisationId: number,
  chatId: number,
  topicId: number,
  max = 2,
): Promise<{ id: number; regMessageId: number }> {
  const actor: DraftActor = {
    organisationId,
    actorId: admin.id,
    chatId: admin.id,
    topicId: 0,
    privateChat: true,
  };

  const defaultsDraft = await drafts.prepare(actor, 'defaults', {
    startTime: '17:00',
    endTime: '22:00',
    price: 20,
    currency: 'CAD',
    payment: 'E-transfer ${{price}} {{currency}}',
    min: 1,
    max,
  });

  await drafts.confirm(actor, defaultsDraft.id);

  const venueDraft = await drafts.prepare(actor, 'venue', {
    name: '50 High Park Ave',
    aliases: ['HP'],
    address: '50 High Park Ave, Toronto',
    parking: 'Бесплатная парковка',
    contact: '@host',
  });

  await drafts.confirm(actor, venueDraft.id);

  const eventDraft = await drafts.prepare(actor, 'event', {
    venue: '50 High Park Ave',
    date: '2099-12-28',
  });

  const confirmed = await drafts.confirm(actor, eventDraft.id);
  const id = confirmed.eventId!;

  await publications.publish(actor, id, bot.api);

  const row = (
    await pool.query<{ message_id: string }>('SELECT message_id FROM events WHERE id=$1', [id])
  ).rows[0];

  return { id, regMessageId: Number(row.message_id) };
}

beforeAll(async () => {
  await applyMigrations(pool);
  bot = await createBot();
});

beforeEach(async () => {
  calls = [];
  messages = new Map();
  sequence = 0;
  generate.mockReset();

  await pool.query(
    `TRUNCATE organisations, app_admins, known_users, player_profiles, telegram_chat_limits RESTART IDENTITY CASCADE`,
  );
  await organisations.bootstrapAppAdmin(admin.id);
  orgId = await organisations.create(admin.id, 'Soulful Mafclub', admin.id);
  await organisations.bind(admin.id, orgId, -100500, 10, 'Регистрация', ['registrations'], false);
  await organisations.bind(admin.id, orgId, -100500, 20, 'Админ', ['admin'], true);

  const created = await publishEvent(orgId, -100500, 10, 2);

  eventId = created.id;
  regMessage = storedMessage(-100500, created.regMessageId);
  calls = [];
});

afterAll(async () => {
  await pool.end();
});

it('runs full Player DM self-service: Home, Upcoming, Event Card, signup + roster refresh, +1, cancel with guests, nickname edit/delete, and Help', async () => {
  // 1. Open Player Home via /start
  await sendText('/start', player);
  const dmSend = calls.find((c) => c.method === 'sendMessage' && c.payload.chat_id === player.id);

  expect(dmSend).toBeDefined();
  expect(String(dmSend!.payload.text)).toContain('Soulful Mafclub');
  expect(String(dmSend!.payload.text)).toContain('50 High Park Ave');

  const panelId = [...messages.values()].find((m) => m.chat.id === player.id)!.message_id;
  const panel = () => storedMessage(player.id, panelId);

  // 2. Open Upcoming Games (edited in place)
  calls = [];
  await press('p:ev:0', panel(), player);
  expect(
    calls.some((c) => c.method === 'editMessageText' && c.payload.message_id === panelId),
  ).toBe(true);
  expect(calls.some((c) => c.method === 'sendMessage')).toBe(false);

  // 3. Open Player Event Card
  calls = [];
  await press(`p:c:${eventId}:ev:0`, panel(), player);
  expect(panel().text).toContain('50 High Park Ave, Toronto');
  expect(panel().text).toContain('Бесплатная парковка');
  expect(panel().text).toContain('$20 CAD');
  expect(panel().text).toContain('Вы не записаны');

  // 4. Register from DM and confirm group registration post refreshes live
  calls = [];
  await press(`p:a:r:${eventId}:ev:0`, panel(), player);
  expect(panel().text).toContain('Вы записаны · гостей: 0');
  expect(
    calls.some(
      (c) =>
        c.method === 'editMessageText' &&
        c.payload.chat_id === -100500 &&
        c.payload.message_id === regMessage.message_id &&
        String(c.payload.text).includes('Иван'),
    ),
  ).toBe(true);

  // 5. Add +1 guest from DM -> reaches capacity 2/2
  calls = [];
  await press(`p:a:g:${eventId}:ev:0`, panel(), player);
  expect(panel().text).toContain('Вы записаны · гостей: 1');
  expect(panel().text).toContain('2/2');

  // 6. Another player trying to sign up via legacy group button gets full toast with exact capacity
  calls = [];
  await press(`add:${eventId}`, regMessage, otherPlayer);
  expect(calls).toContainEqual(
    expect.objectContaining({
      method: 'answerCallbackQuery',
      payload: expect.objectContaining({ text: 'Места закончились (2/2).' }),
    }),
  );

  // 7. View My Registrations shows (+1)
  calls = [];
  await press('p:my:0', panel(), player);
  expect(JSON.stringify(calls)).toContain('(+1)');

  // 8. Cancel registration with guest from DM -> shows confirmation, then confirms & updates group post
  calls = [];
  await press(`p:a:u:${eventId}:my:0`, panel(), player);
  expect(panel().text).toContain('Отменить запись на игру?');
  expect(panel().text).toContain('гости (+1)');

  calls = [];
  await press(`p:a:uk:${eventId}:my:0`, panel(), player);
  expect(calls).toContainEqual(
    expect.objectContaining({
      method: 'answerCallbackQuery',
      payload: expect.objectContaining({ text: 'Запись и ваши гости (+1) отменены.' }),
    }),
  );
  expect(panel().text).toContain('Вы не записаны');

  // 9. Nickname flow: edit in place (no force_reply, no extra messages) -> type valid nickname -> edits same panel
  calls = [];
  await press('p:nick', panel(), player);
  expect(panel().text).toContain('Используется для новых записей');

  calls = [];
  await press('p:nick:edit', panel(), player);
  expect(calls.some((c) => c.method === 'sendMessage')).toBe(false);
  expect(JSON.stringify(calls)).not.toContain('force_reply');
  expect(JSON.stringify(calls)).toContain('p:nick:cancel');

  calls = [];
  await sendText('Vesper', player);
  expect(calls.some((c) => c.method === 'sendMessage')).toBe(false);
  expect(panel().text).toContain('✅ Ник сохранён: Vesper');

  // 10. Register again -> group post displays saved nickname
  calls = [];
  await press(`p:a:r:${eventId}:ev:0`, panel(), player);
  expect(
    calls.some(
      (c) =>
        c.method === 'editMessageText' &&
        c.payload.chat_id === -100500 &&
        String(c.payload.text).includes('Vesper'),
    ),
  ).toBe(true);

  // 11. 2-step delete nickname
  calls = [];
  await press('p:nick', panel(), player);
  await press('p:nick:del', panel(), player);
  expect(panel().text).toContain('Удалить игровой ник?');
  await press('p:nick:delok', panel(), player);
  expect(panel().text).toContain('✅ Ник удалён');

  // 12. Help in DM is player-only and has Back button
  calls = [];
  await sendText('/help', player);
  const helpOut = JSON.stringify(calls);

  expect(helpOut).toContain('Как пользоваться Soulful Bot');
  expect(helpOut).toContain('p:home');
  expect(helpOut).not.toContain('/org_create');
  expect(helpOut).not.toContain('/event_preview');
});

it('enforces multi-club isolation for players and blocks forged admin callbacks', async () => {
  const clubB = await organisations.create(admin.id, 'Club B Private', admin.id);

  await organisations.bind(admin.id, clubB, -100600, 10, 'Club B Reg', ['registrations'], false);
  const clubBEvent = await publishEvent(clubB, -100600, 10, 10);

  // Register player only in Club A
  await press(`add:${eventId}`, regMessage, player);
  calls = [];

  await sendText('/events', player);
  const out = JSON.stringify(calls);

  expect(out).toContain(`p:c:${eventId}:ev:0`);
  expect(out).not.toContain(`p:c:${clubBEvent.id}:`);

  // Attempt to forge direct card open and registration on Club B
  const panelId = [...messages.values()].find((m) => m.chat.id === player.id)!.message_id;

  calls = [];
  await press(`p:a:r:${clubBEvent.id}:ev:0`, storedMessage(player.id, panelId), player);

  const countB = (
    await pool.query<{ count: number }>(
      'SELECT count(*)::INTEGER AS count FROM attendees WHERE event_id=$1',
      [clubBEvent.id],
    )
  ).rows[0].count;

  expect(countB).toBe(0);

  // Non-admin cannot forge admin callbacks
  calls = [];
  await press('ui:0000000000000000:new', storedMessage(player.id, panelId), player);
  expect(
    (await pool.query('SELECT 1 FROM events WHERE organisation_id=$1', [orgId])).rowCount,
  ).toBe(1);
});

it('handles group AI attendance inline buttons with strict actor verification and in-place result', async () => {
  // Seed a second upcoming event so "@test_bot запиши меня" without reply is genuinely ambiguous -> renders 1-tap inline event buttons
  await pool.query(
    `INSERT INTO events (organisation_id, description, chat_id, topic_id, message_id, starts_at, ends_at, max_attendees, snapshot)
     VALUES ($1, 'Second Game', -100500, 10, 888, '2099-10-12T22:00:00Z', '2099-10-13T03:00:00Z', 20,
     jsonb_build_object('snapshot', jsonb_build_object('venue', jsonb_build_object('name', 'Club B'))))`,
    [orgId],
  );

  generate.mockResolvedValueOnce({
    text: JSON.stringify({
      action: 'attendance',
      attendance: { kind: 'register' },
      eventRef: null,
      venueRef: null,
      date: null,
      endDate: null,
      startTime: null,
      endTime: null,
      missing: null,
    }),
  });

  await sendText('@test_bot запиши меня', player, -100500, 10);

  const confirmCall = calls.find(
    (c) => c.method === 'sendMessage' && JSON.stringify(c.payload).includes(`aiatt:e:`),
  );

  expect(confirmCall).toBeDefined();

  const keyboard = (
    confirmCall!.payload.reply_markup as {
      inline_keyboard: { text: string; callback_data: string }[][];
    }
  ).inline_keyboard;

  const pickData = keyboard
    .flat()
    .find((btn) => btn.callback_data.endsWith(`:${eventId}`))!.callback_data;

  const confirmMsg = [...messages.values()].find(
    (m) => m.chat.id === -100500 && m.text.includes('Выберите игру'),
  )!;

  // Foreign user taps event button -> rejected with exact toast, no DB mutation
  calls = [];
  await press(pickData, confirmMsg, otherPlayer);
  expect(calls).toContainEqual(
    expect.objectContaining({
      method: 'answerCallbackQuery',
      payload: expect.objectContaining({ text: 'Подтвердить может только автор запроса.' }),
    }),
  );
  expect((await pool.query('SELECT 1 FROM attendees WHERE event_id=$1', [eventId])).rowCount).toBe(
    0,
  );

  // Requesting player taps event button -> registered, roster refreshed, message edited in place
  calls = [];
  await press(pickData, confirmMsg, player);
  expect(
    (
      await pool.query('SELECT 1 FROM attendees WHERE event_id=$1 AND user_id=$2', [
        eventId,
        player.id,
      ])
    ).rowCount,
  ).toBe(1);
  expect(
    calls.some(
      (c) =>
        c.method === 'editMessageText' &&
        c.payload.chat_id === -100500 &&
        c.payload.message_id === confirmMsg.message_id &&
        String(c.payload.text).includes('Вы записаны.'),
    ),
  ).toBe(true);
  expect(calls.some((c) => c.method === 'sendMessage')).toBe(false);
});

it('recovers stale admin panels cleanly via nav:home and switches 1-tap between Admin Home and Player Home', async () => {
  await sendText('/menu', admin);
  const firstSession = await sessions.load(admin.id, admin.id);
  const firstPanel = storedMessage(admin.id, firstSession.panel_message_id!);

  // Open a second /menu so firstPanel is now stale
  await sendText('/menu', admin);
  calls = [];

  await press(`ui:${firstSession.token}:events`, firstPanel, admin);
  expect(calls).toContainEqual(
    expect.objectContaining({
      method: 'answerCallbackQuery',
      payload: expect.objectContaining({ text: 'Меню обновилось' }),
    }),
  );
  expect(JSON.stringify(calls)).toContain('nav:home');

  const recoveryMsg = [...messages.values()]
    .filter((m) => m.chat.id === admin.id && m.text.includes('Меню обновилось'))
    .pop()!;

  // Tapping nav:home opens Admin Home in place
  calls = [];
  await press('nav:home', recoveryMsg, admin);
  expect(storedMessage(admin.id, recoveryMsg.message_id).text).toContain('Выберите');

  // Switch to Player Mode -> shows ⚙️ Панель администратора button -> switch back to Admin Home
  calls = [];
  await press('p:home', storedMessage(admin.id, recoveryMsg.message_id), admin);
  expect(storedMessage(admin.id, recoveryMsg.message_id).text).toContain('Soulful Mafclub');
  expect(JSON.stringify(calls)).toContain('profile:menu');

  calls = [];
  await press('profile:menu', storedMessage(admin.id, recoveryMsg.message_id), admin);
  expect(storedMessage(admin.id, recoveryMsg.message_id).text).toContain('Выберите');
});

it('keeps /start, /menu, and /help in registration groups player-only without /event or typo', async () => {
  for (const cmd of ['/start', '/menu', '/help']) {
    calls = [];
    await sendText(cmd, player, -100500, 10);
    const out = JSON.stringify(calls);

    expect(out).not.toContain('Soufult');
    expect(out).not.toMatch(/\/event\b/);
    expect(out).not.toContain('/org_create');
    expect(out).not.toContain('JSON');
  }
});
