import type { DraftActor } from '../../src/types/scope';
import { Pool } from 'pg';
import { Bot, type Context, type Transformer } from 'grammy';
import type { Message, Update, User } from 'grammy/types';
import { applyMigrations } from '../../src/db/migrations';
import { OrganisationService } from '../../src/features/organisations/organisationService';
import { EventDraftService } from '../../src/features/events/eventDraftService';
import { AdminSessionService } from '../../src/features/administration/adminSessionService';
import { quickDateChips } from '../../src/features/administration/commands/quickSchedule';

jest.mock('../../src/db/db', () => ({ pool, getDbClient: () => pool.connect() }));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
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
const sessions = new AdminSessionService(pool);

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

const admin: User = { id: 10, is_bot: false, first_name: 'Admin', username: 'club_admin' };
const player: User = { id: 100, is_bot: false, first_name: 'Иван', username: 'ivan_p' };

type Call = { method: string; payload: Record<string, unknown> };

let bot: Bot<Context>;
let calls: Call[];
let messages: Map<string, Message.TextMessage>;
let sequence: number;
let orgId: number;
let venueAId: number;
let venueBId: number;

function chat(chatId: number) {
  return chatId > 0
    ? { id: chatId, type: 'private' as const, first_name: 'Test' }
    : {
        id: chatId,
        type: 'supergroup' as const,
        title: chatId === -1009 ? 'New Club Chat' : 'Soulful Mafclub',
        ...(chatId === -1009 ? {} : { is_forum: true as const }),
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

    if (method === 'getChatMember') {
      const memberId = Number(payload.user_id);

      if (memberId === botInfo.id) {
        return {
          ok: true,
          result: {
            status: 'administrator',
            user: botInfo,
            can_be_edited: false,
            is_anonymous: false,
            can_manage_chat: true,
            can_delete_messages: true,
            can_manage_video_chats: false,
            can_restrict_members: false,
            can_promote_members: false,
            can_change_info: true,
            can_invite_users: true,
            can_post_stories: false,
            can_edit_stories: false,
            can_delete_stories: false,
            can_manage_topics: true,
            can_post_messages: true,
            can_edit_messages: true,
          },
        };
      }

      return {
        ok: true,
        result: { status: 'creator', user: admin, is_anonymous: false },
      };
    }

    if (method === 'sendMessage') {
      const messageId = ++sequence;
      const chatId = Number(payload.chat_id);
      const topicId = Number(payload.message_thread_id || 0);

      const sent: Message.TextMessage = {
        message_id: messageId,
        date: Math.floor(Date.now() / 1000),
        chat: chat(chatId),
        from: botInfo,
        text: String(payload.text || ''),
        ...(topicId ? { is_topic_message: true, message_thread_id: topicId } : {}),
      };

      messages.set(`${chatId}:${messageId}`, sent);

      return { ok: true, result: sent };
    }

    if (method === 'editMessageText') {
      const chatId = Number(payload.chat_id);
      const messageId = Number(payload.message_id);
      const existing = messages.get(`${chatId}:${messageId}`);

      const updated: Message.TextMessage = {
        ...(existing || {
          message_id: messageId,
          date: Math.floor(Date.now() / 1000),
          chat: chat(chatId),
          from: botInfo,
        }),
        text: String(payload.text || ''),
      };

      messages.set(`${chatId}:${messageId}`, updated);

      return { ok: true, result: updated };
    }

    return { ok: true, result: true };
  };

  instance.api.config.use(transport as Transformer);
  setupBotCommands(instance);

  return instance;
}

async function sendText(
  value: string,
  from: User = admin,
  chatId = from.id,
  topicId = 0,
): Promise<void> {
  const match = value.match(/^\/[A-Za-z0-9_]+/);
  const updateId = ++sequence;

  const update: Update = {
    update_id: updateId,
    message: {
      message_id: ++sequence,
      date: Math.floor(Date.now() / 1000),
      chat: chat(chatId),
      from,
      text: value,
      entities: match ? [{ type: 'bot_command', offset: 0, length: match[0].length }] : [],
      ...(topicId ? { is_topic_message: true, message_thread_id: topicId } : {}),
    },
  };

  await bot.handleUpdate(update);
}

async function press(data: string, target: Message.TextMessage, from: User = admin): Promise<void> {
  await bot.handleUpdate({
    update_id: ++sequence,
    callback_query: {
      id: `cb-${sequence}`,
      from,
      chat_instance: 'test',
      data,
      message: target,
    },
  });
}

async function pressMenu(action: string, chatId = admin.id, topicId = 0): Promise<void> {
  const session = await sessions.load(admin.id, chatId, undefined, topicId);

  if (!session.panel_message_id) {
    throw new Error('Expected active admin panel_message_id');
  }

  await press(`ui:${session.token}:${action}`, storedMessage(chatId, session.panel_message_id));
}

function assertAllCallbacksWithin64Bytes(): void {
  for (const call of calls) {
    const markup = call.payload.reply_markup as
      { inline_keyboard?: Array<Array<{ callback_data?: string }>> } | undefined;

    for (const row of markup?.inline_keyboard || []) {
      for (const btn of row) {
        if (btn.callback_data) {
          expect(Buffer.byteLength(btn.callback_data, 'utf8')).toBeLessThanOrEqual(64);
        }
      }
    }
  }
}

beforeAll(async () => {
  await applyMigrations(pool);
  bot = await createBot();
});

beforeEach(async () => {
  calls = [];
  messages = new Map();
  sequence = 1000;

  await pool.query(
    'TRUNCATE organisations, app_admins, known_users, player_profiles, telegram_chat_limits RESTART IDENTITY CASCADE',
  );

  await pool.query('INSERT INTO app_admins (user_id) VALUES (1)');
  orgId = await organisations.create(1, 'Soulful Club', 10);

  const actor: DraftActor = {
    organisationId: orgId,
    actorId: 10,
    chatId: 10,
    topicId: 0,
    privateChat: true,
  };

  await organisations.bind(10, orgId, -1001, 5, 'Регистрация', ['registrations'], false);
  await organisations.bind(10, orgId, -1002, 0, 'Анонсы', ['announcements'], false);
  await organisations.bind(10, orgId, -1003, 6, 'Админ', ['admin', 'notifications'], true);

  const defaultsDraft = await drafts.prepare(actor, 'defaults', {
    price: 20,
    currency: 'CAD',
    payment: 'e-Transfer на soulful@example.com',
    min: 2,
    max: 12,
    startTime: '18:00',
    endTime: '23:00',
  });

  await drafts.confirm(actor, defaultsDraft.id);

  const venueDraftA = await drafts.prepare(actor, 'venue', {
    name: 'High Park Lounge',
    aliases: [],
    address: '100 Park Rd',
    parking: 'Бесплатная парковка',
    contact: '@host',
    defaults: { startTime: '18:00', endTime: '23:00' },
  });

  await drafts.confirm(actor, venueDraftA.id);

  const venueDraftB = await drafts.prepare(actor, 'venue', {
    name: 'Downtown Loft',
    aliases: [],
    address: '200 King St',
    parking: '',
    contact: '',
    defaults: { startTime: '19:00', endTime: '23:00' },
  });

  await drafts.confirm(actor, venueDraftB.id);

  const venues = (
    await pool.query<{ id: number; name: string }>('SELECT id, name FROM venues ORDER BY id')
  ).rows;

  venueAId = venues[0].id;
  venueBId = venues[1].id;
  await drafts.setDefaultVenue(actor, venueAId);
});

afterAll(async () => {
  await pool.end();
});

it('auto-selects sole club, creates and publishes a game via quick date/time chips, and enforces safe draft switching', async () => {
  // Single-club auto-select on /start
  await sendText('/start', admin);
  const homeSession = await sessions.load(admin.id, admin.id);

  expect(homeSession.organisation_id).toBe(orgId);
  const homeMsg = storedMessage(admin.id, homeSession.panel_message_id!);

  expect(homeMsg.text).toContain('Soulful Club');
  expect(JSON.stringify(calls)).not.toContain('Сменить клуб');

  // Open Create Game (unmodified draft -> dirty === false)
  await pressMenu('new');
  let session = await sessions.load(admin.id, admin.id);

  expect(session.form?.kind).toBe('event');
  expect(session.form?.values.venueId).toBe(venueAId);
  expect(session.form?.dirty).toBe(false);

  // Starting another form while unmodified replaces silently
  await pressMenu('newvenue');
  session = await sessions.load(admin.id, admin.id);
  expect(session.form?.kind).toBe('venue');

  // Switch back to Create Game and pick Next Sunday Quick Date Chip -> marks form dirty
  await pressMenu('new');
  const nextSundayChip = quickDateChips(new Date(), { requireFuture: true })[0];

  await pressMenu(`dp:${nextSundayChip.date}`);
  session = await sessions.load(admin.id, admin.id);
  expect(session.form?.dirty).toBe(true);
  expect(session.form?.values.date).toBe(nextSundayChip.date);

  // Attempting to start newvenue while dirty shows 3-button decision prompt
  await pressMenu('newvenue');
  const promptPanel = storedMessage(admin.id, session.panel_message_id!);

  expect(promptPanel.text).toContain('незавершённый черновик');

  // Keep draft and pick quick time preset -> preview -> publish
  await pressMenu('swkeep');
  await pressMenu('timepick');
  await pressMenu('tp:1800-2300');
  await pressMenu('preview');
  await pressMenu('confirm');

  const events = (await pool.query('SELECT id, description, max_attendees FROM events')).rows;

  expect(events).toHaveLength(1);
  expect(events[0].max_attendees).toBe(12);
  expect(
    Number(
      (await pool.query("SELECT count(*) FROM event_publications WHERE state = 'sent'")).rows[0]
        .count,
    ),
  ).toBe(2);

  assertAllCallbacksWithin64Bytes();
});

it('supports Event Card parity (legacy signup callback, +player, paginated -player with guests, DM broadcast, search)', async () => {
  // Create & publish a game through the UI
  await sendText('/menu', admin);
  await pressMenu('new');
  await pressMenu(`dp:${quickDateChips(new Date(), { requireFuture: true })[0].date}`);
  await pressMenu('preview');
  await pressMenu('confirm');

  const eventRow = (await pool.query('SELECT id, message_id FROM events')).rows[0];
  const eventId = Number(eventRow.id);
  const regPost = storedMessage(-1001, Number(eventRow.message_id));

  // Legacy registration post callbacks still work 100%
  await press(`add:${eventId}`, regPost, player);
  await press(`addGuest:${eventId}`, regPost, player);
  expect(Number((await pool.query('SELECT count(*) FROM attendees')).rows[0].count)).toBe(2);

  // Open Events List -> search -> Event Card
  await sendText('/events', admin);
  const listSession = await sessions.load(admin.id, admin.id);
  const listPanel = storedMessage(admin.id, listSession.panel_message_id!);

  await press(`ev:card:${eventId}`, listPanel);
  const cardPanel = storedMessage(admin.id, listSession.panel_message_id!);

  expect(cardPanel.text).toContain('2/12');
  expect(cardPanel.text).toContain('минимум 2 ✅');

  // + Игрок from Event Card
  await press(`ev:addp:${eventId}`, cardPanel);
  await sendText('Мария', admin);
  expect(Number((await pool.query('SELECT count(*) FROM attendees')).rows[0].count)).toBe(3);

  // Refresh card panel message & test ➖ Игрок paginated picker + confirm removing player with +1 guest
  const afterAddSession = await sessions.load(admin.id, admin.id);
  const afterAddPanel = storedMessage(admin.id, afterAddSession.panel_message_id!);

  expect(afterAddPanel.text).toContain('✅ Игрок «Мария» добавлен');

  await press(`ev:rmp:${eventId}:0`, afterAddPanel);

  const ivanRow = (
    await pool.query(
      "SELECT id FROM attendees WHERE event_id = $1 AND user_id = '100' AND guest_of_user_id IS NULL",
      [eventId],
    )
  ).rows[0];

  await press(`ev:rmc:${eventId}:${ivanRow.id}`, afterAddPanel);
  await press(`ev:rmok:${eventId}:${ivanRow.id}`, afterAddPanel);

  // Both Иван and his +1 guest were removed; Мария remains
  const remaining = (await pool.query('SELECT name FROM attendees WHERE event_id = $1', [eventId]))
    .rows;

  expect(remaining.map((r) => r.name)).toEqual(['Мария']);

  // Register player again and send DM broadcast via Event Card
  await press(`add:${eventId}`, regPost, player);
  const beforeBcastSession = await sessions.load(admin.id, admin.id);
  const beforeBcastPanel = storedMessage(admin.id, beforeBcastSession.panel_message_id!);

  await press(`ev:bcast:${eventId}`, beforeBcastPanel);
  await sendText('Сбор на 15 минут раньше!', admin);
  await pressMenu('confirm');

  const broadcastRows = (
    await pool.query('SELECT state, body FROM attendee_broadcasts WHERE event_id = $1', [eventId])
  ).rows;

  expect(broadcastRows).toHaveLength(1);
  expect(broadcastRows[0]).toMatchObject({ state: 'sent', body: 'Сбор на 15 минут раньше!' });

  // Search from Events list
  await sendText('/events', admin);

  const searchListPanel = storedMessage(
    admin.id,
    (await sessions.load(admin.id, admin.id)).panel_message_id!,
  );

  await press('ev:search', searchListPanel);
  await sendText('High Park', admin);

  const searchResultPanel = storedMessage(
    admin.id,
    (await sessions.load(admin.id, admin.id)).panel_message_id!,
  );

  expect(searchResultPanel.text).toContain('High Park');

  assertAllCallbacksWithin64Bytes();
});

it('supports default venue switch, interactive /bind wizard, Chats unbind, paginated Admins, and rejects removed commands', async () => {
  // Set second venue as default
  await sendText('/menu', admin);
  await pressMenu('venues');
  await pressMenu(`venueview:${venueBId}`);
  await pressMenu(`venuedef:${venueBId}`);

  const settingsRow = (
    await pool.query('SELECT default_venue_id FROM organisations WHERE id = $1', [orgId])
  ).rows[0];

  expect(Number(settingsRow.default_venue_id)).toBe(venueBId);

  // Interactive /bind in a new private group -> DM wizard -> toggle Announcements -> Save
  await sendText('/bind', admin, -1009, 0);
  const dmAfterBind = await sessions.load(admin.id, admin.id);

  expect(dmAfterBind.form?.kind).toBe('bind_wizard');
  await pressMenu('bt:announcements');
  await pressMenu('confirm');

  const bound = (
    await pool.query('SELECT id, purposes FROM destinations WHERE chat_id = $1', ['-1009'])
  ).rows[0];

  expect(bound).toBeDefined();
  expect(bound.purposes).toEqual(expect.arrayContaining(['registrations', 'announcements']));

  // Open Connected Chats & unbind the newly bound destination
  await pressMenu('chats');
  await pressMenu(`chatview:${bound.id}`);
  await pressMenu(`chatdel:${bound.id}`);
  await pressMenu(`chatdelok:${bound.id}`);

  expect(
    Number(
      (await pool.query('SELECT count(*) FROM destinations WHERE id = $1', [bound.id])).rows[0]
        .count,
    ),
  ).toBe(0);

  // Paginated Add Admin picker with 10 known club members
  await pressMenu('new');
  await pressMenu(`dp:${quickDateChips(new Date(), { requireFuture: true })[0].date}`);
  await pressMenu('preview');
  await pressMenu('confirm');

  const seededEvent = (await pool.query('SELECT id, message_id FROM events LIMIT 1')).rows[0];
  const seededPost = storedMessage(-1001, Number(seededEvent.message_id));

  for (let i = 1; i <= 10; i++) {
    await press(`add:${seededEvent.id}`, seededPost, {
      id: 500 + i,
      is_bot: false,
      first_name: `Участник ${i}`,
      username: `member${i}`,
    });
  }

  await sendText('/menu', admin);
  await pressMenu('settings');
  await pressMenu('admins');
  await pressMenu('admadd:0');

  const adminPicker = storedMessage(
    admin.id,
    (await sessions.load(admin.id, admin.id)).panel_message_id!,
  );

  expect(adminPicker.text).toContain('стр. 1/2');

  // Removed legacy commands return UnknownCommand and ordinary group text stays silent
  calls = [];
  await sendText('/event "Legacy" 10', admin, -1001, 5);
  await sendText('/org_create Second', admin);
  await sendText('/destination_bind 1 private admin Admin', admin, -1009, 0);
  await sendText('/nickname Fox', admin);

  const unknownReplies = calls.filter(
    (c) => c.method === 'sendMessage' && String(c.payload.text).includes('Неизвестная команда'),
  );

  expect(unknownReplies).toHaveLength(4);

  calls = [];
  await sendText('Обычное сообщение в группе', player, -1001, 5);
  expect(calls.filter((c) => c.method === 'sendMessage')).toHaveLength(0);

  assertAllCallbacksWithin64Bytes();
});
