import { Bot, type Transformer } from 'grammy';
import { setupBotCommands, REGISTERED_COMMANDS } from '../src/bot';
import { MessageText } from '../src/const/index';
import { organisations } from '../src/features/organisations/organisations';
import { adminSessions } from '../src/features/administration/adminSessions';
import { eventDrafts } from '../src/features/events/eventDrafts';
import { eventDiscovery } from '../src/features/events/eventDiscovery';
import { attendance } from '../src/features/attendance/attendance';
import { broadcasts } from '../src/features/delivery/broadcasts';
import { broadcastMessage } from '../src/features/delivery/broadcastService';
import { publications } from '../src/features/delivery/publications';
import { notifications } from '../src/features/delivery/notifications';
import { playerProfiles } from '../src/features/profiles/playerProfiles';
import {
  applyFormInput,
  applyQuickDate,
} from '../src/features/administration/commands/adminFormValues';
import {
  quickDateChips,
  QUICK_TIME_PRESETS,
} from '../src/features/administration/commands/quickSchedule';
import { bindCommand } from '../src/features/organisations/commands/bindWizard';
import {
  personalCallback,
  personalMenu,
  personalText,
} from '../src/features/administration/commands/personalAdmin';
import { discoveryCallback, showEvent } from '../src/features/events/commands/eventDiscovery';
import { updateAttendeeList } from '../src/utils/updateList';
import type { AdminSession } from '../src/features/administration/adminSessionService';
import { botInfo, context, destination, message, user } from './fixtures';

jest.mock('../src/utils/updateList', () => ({ updateAttendeeList: jest.fn() }));

const TOKEN = 'abcd1234abcd1234';

const baseSession: AdminSession = {
  actor_id: '123',
  chat_id: '123',
  organisation_id: 1,
  token: TOKEN,
  revision: 1,
  form: null,
  form_expires_at: null,
  panel_message_id: 10,
};

function createTestBot() {
  const bot = new Bot('999:test-only', { botInfo });
  const calls: Array<{ method: string; payload: Record<string, unknown> }> = [];

  bot.api.config.use((async (_prev, method, payload) => {
    const data = (payload || {}) as Record<string, unknown>;

    calls.push({ method, payload: data });

    if (method === 'sendMessage') {
      return {
        ok: true,
        result: {
          message_id: 50 + calls.length,
          date: 0,
          chat: {
            id: Number(data.chat_id),
            type: Number(data.chat_id) > 0 ? 'private' : 'supergroup',
          },
          from: botInfo,
          text: String(data.text || ''),
        },
      };
    }

    return { ok: true, result: true };
  }) as Transformer);

  setupBotCommands(bot);

  return { bot, calls };
}

function collectCallbackData(
  calls: Array<{ method: string; payload: Record<string, unknown> }>,
): string[] {
  const result: string[] = [];

  for (const call of calls) {
    const markup = call.payload.reply_markup as
      { inline_keyboard?: Array<Array<{ callback_data?: string }>> } | undefined;

    for (const row of markup?.inline_keyboard || []) {
      for (const btn of row) {
        if (btn.callback_data) {
          result.push(btn.callback_data);
        }
      }
    }
  }

  return result;
}

function dmCallback(data: string, session: AdminSession = baseSession) {
  const fixture = context({
    update_id: 1,
    callback_query: {
      id: 'cb-1',
      from: user,
      chat_instance: 'test',
      data,
      message: {
        message_id: 10,
        date: 0,
        chat: { id: 123, type: 'private', first_name: 'Test' },
        text: 'menu',
      },
    },
  });

  fixture.ctx.adminSession = { ...session };
  fixture.ctx.adminActor = {
    organisationId: session.organisation_id ?? 1,
    actorId: 123,
    chatId: 123,
    topicId: 0,
    privateChat: true,
  };

  return fixture;
}

beforeEach(() => {
  jest.mocked(organisations.list).mockResolvedValue([{ id: 1, name: 'Soulful' }]);
  jest.mocked(organisations.canManage).mockResolvedValue(true);
  jest.mocked(organisations.isAppAdmin).mockResolvedValue(false);
  jest.mocked(organisations.resolve).mockResolvedValue(destination);
  jest.mocked(adminSessions.load).mockResolvedValue({ ...baseSession });
  jest.mocked(adminSessions.change).mockImplementation(async (session, patch) => ({
    ...session,
    organisation_id:
      patch.organisationId === undefined ? session.organisation_id : patch.organisationId,
    form: patch.form === undefined ? session.form : patch.form,
  }));
  jest.mocked(eventDrafts.configuration).mockResolvedValue({
    revision: 1,
    defaultVenueId: 1,
    defaults: {
      price: 20,
      currency: 'CAD',
      min: 8,
      max: 14,
      startTime: '18:00',
      endTime: '23:00',
    },
    venues: [
      {
        id: 1,
        name: 'High Park',
        aliases: [],
        address: '100 Park Rd',
        parking: '',
        contact: '',
        defaults: { startTime: '18:00', endTime: '23:00' },
      },
      {
        id: 2,
        name: 'Downtown Loft',
        aliases: [],
        address: '200 King St',
        parking: '',
        contact: '',
        defaults: { startTime: '19:00', endTime: '23:00' },
      },
    ],
    destinations: [
      {
        id: 1,
        organisation_id: 1,
        chat_id: '-1001',
        topic_id: 0,
        chat_title: 'Soulful Main',
        name: 'Игры',
        purposes: ['registrations', 'announcements'],
        is_private: false,
      },
      {
        id: 2,
        organisation_id: 1,
        chat_id: '-1002',
        topic_id: 5,
        chat_title: 'Admins HQ',
        name: 'Алерты',
        purposes: ['admin', 'notifications'],
        is_private: true,
      },
    ],
  });
  jest.mocked(eventDiscovery.list).mockResolvedValue([]);
  jest.mocked(eventDiscovery.mapping).mockResolvedValue({
    event_id: 7,
    draft_id: null,
    search: '',
  });
  jest.mocked(playerProfiles.get).mockResolvedValue({
    nickname: null,
    input_message_id: null,
    input_expires_at: null,
  });
  jest.mocked(updateAttendeeList).mockResolvedValue(undefined);
});

describe('Quick Date & Time Chips in America/Toronto', () => {
  it('returns 4 unique chips on a weekday (Today, Tomorrow, Sat, Sun)', () => {
    // Wednesday, 2026-10-07 15:00 Toronto (19:00 UTC)
    const chips = quickDateChips(new Date('2026-10-07T19:00:00Z'));

    expect(chips.map((c) => c.date)).toEqual([
      '2026-10-07',
      '2026-10-08',
      '2026-10-10',
      '2026-10-11',
    ]);
    expect(chips[0].label).toBe('Сегодня');
    expect(chips[1].label).toBe('Завтра');
    expect(chips[2].label).toMatch(/^Сб 10/);
    expect(chips[3].label).toMatch(/^Вс 11/);
  });

  it('deduplicates Tomorrow and Saturday on Friday', () => {
    // Friday, 2026-10-09 15:00 Toronto (19:00 UTC)
    const chips = quickDateChips(new Date('2026-10-09T19:00:00Z'));

    expect(chips.map((c) => c.date)).toEqual(['2026-10-09', '2026-10-10', '2026-10-11']);
    expect(chips.map((c) => c.label)).toEqual([
      'Сегодня',
      'Завтра',
      expect.stringMatching(/^Вс 11/),
    ]);
  });

  it('deduplicates Today/Saturday and Tomorrow/Sunday on Saturday', () => {
    // Saturday, 2026-10-10 15:00 Toronto (19:00 UTC)
    const chips = quickDateChips(new Date('2026-10-10T19:00:00Z'));

    expect(chips.map((c) => c.date)).toEqual(['2026-10-10', '2026-10-11']);
  });

  it('handles America/Toronto timezone boundary near midnight UTC', () => {
    // 2026-10-08T02:30:00Z is still 2026-10-07 22:30 in America/Toronto (EDT = UTC-4)
    const chips = quickDateChips(new Date('2026-10-08T02:30:00Z'));

    expect(chips[0].date).toBe('2026-10-07');
    expect(chips[1].date).toBe('2026-10-08');
  });

  it('provides the 3 standard quick time presets', () => {
    expect(QUICK_TIME_PRESETS.map((p) => p.label)).toEqual([
      '17:00–22:00',
      '18:00–23:00',
      '19:00–23:00',
    ]);
  });
});

describe('Single-Club Auto-Select & Safe Draft Switching', () => {
  it('auto-selects sole club on /menu and omits club switcher button', async () => {
    jest.mocked(adminSessions.load).mockResolvedValue({ ...baseSession, organisation_id: null });

    const fixture = context({
      update_id: 1,
      message: {
        message_id: 1,
        date: 0,
        chat: { id: 123, type: 'private', first_name: 'Test' },
        from: user,
        text: '/menu',
      },
    });

    await personalMenu(fixture.ctx);
    const out = JSON.stringify(fixture.telegram.mock.calls);

    expect(adminSessions.change).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ organisationId: 1 }),
    );
    expect(out).toContain('Soulful');
    expect(out).toContain('Создать игру');
    expect(out).toContain('Режим игрока');
    expect(out).not.toContain('Сменить клуб');
  });

  it('silently replaces an unmodified draft (dirty === false)', async () => {
    const cleanSession = {
      ...baseSession,
      form: {
        kind: 'event' as const,
        field: null,
        values: { venueId: 1 },
        dirty: false,
      },
    };

    jest.mocked(adminSessions.load).mockResolvedValue(cleanSession);
    const { ctx, telegram } = dmCallback(`ui:${TOKEN}:newvenue`, cleanSession);

    await personalCallback(ctx);
    const out = JSON.stringify(telegram.mock.calls);

    expect(out).not.toContain('незавершённый черновик');
    expect(adminSessions.change).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        form: expect.objectContaining({ kind: 'venue' }),
      }),
    );
  });

  it('prompts 3-button decision when replacing a modified draft (dirty === true)', async () => {
    const dirtySession = {
      ...baseSession,
      form: {
        kind: 'event' as const,
        field: null,
        values: { venueId: 1, date: '2026-10-10' },
        dirty: true,
      },
    };

    jest.mocked(adminSessions.load).mockResolvedValue(dirtySession);
    const { ctx, telegram } = dmCallback(`ui:${TOKEN}:newvenue`, dirtySession);

    await personalCallback(ctx);
    const out = JSON.stringify(telegram.mock.calls);

    expect(out).toContain('незавершённый черновик');
    expect(out).toContain('Продолжить черновик');
    expect(out).toContain('Начать заново');
    expect(out).toContain('← Назад');
  });
});

describe('Admin Event Card Parity', () => {
  const sampleEvent = {
    revision: 2,
    id: 7,
    starts_at: new Date('2099-10-10T22:00:00Z'),
    ends_at: new Date('2099-10-11T03:00:00Z'),
    venue: 'High Park',
    description: 'Mafia Night',
    max_attendees: 14,
    minimum: 8,
    attendance: 9,
    registered: 6,
    guests: 2,
    manual: 1,
    registration_deleted: false,
    chat_id: '-1001234567890',
    message_id: '55',
    topic_id: 0,
  };

  it('renders live summary and all 5 organized button rows on Admin Event Card', async () => {
    jest.mocked(eventDiscovery.event).mockResolvedValue(sampleEvent);
    const { ctx, telegram } = dmCallback('ev:card:7');

    await showEvent(ctx, 7);
    const out = JSON.stringify(telegram.mock.calls);

    expect(out).toContain('9/14');
    expect(out).toContain('игроков: 7');
    expect(out).toContain('гостей: 2');
    expect(out).toContain('минимум 8 ✅');
    expect(out).toContain('➕ Игрок');
    expect(out).toContain('➖ Игрок');
    expect(out).toContain('Сообщение в чат');
    expect(out).toContain('Публикации');
    expect(out).toContain('Кто вышел');
    expect(out).toContain('Отменить игру');
  });

  it('adds a player manually from Event Card and refreshes live roster', async () => {
    jest.mocked(eventDiscovery.event).mockResolvedValue(sampleEvent);
    jest.mocked(attendance.change).mockResolvedValue({
      status: 'changed',
      before: 9,
      after: 10,
      replayed: false,
    });

    const formSession = {
      ...baseSession,
      form: {
        kind: 'player_add' as const,
        field: 'playerName',
        values: { eventId: 7 },
      },
    };

    const fixture = context({
      update_id: 2,
      message: {
        message_id: 12,
        date: 0,
        chat: { id: 123, type: 'private', first_name: 'Test' },
        from: user,
        text: 'Мария',
      },
    });

    fixture.ctx.adminSession = formSession;
    fixture.ctx.adminActor = {
      organisationId: 1,
      actorId: 123,
      chatId: 123,
      topicId: 0,
      privateChat: true,
    };

    await personalText(fixture.ctx, jest.fn());
    expect(attendance.change).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 7,
        action: { kind: 'manual_add', name: 'Мария' },
      }),
    );
    expect(updateAttendeeList).toHaveBeenCalledWith(expect.anything(), 7, -1001234567890, 55, 1);
    expect(JSON.stringify(fixture.telegram.mock.calls)).toContain('✅ Игрок «Мария» добавлен');
  });

  it('shows paginated remove-player picker with guest counts and confirms removal', async () => {
    jest.mocked(eventDiscovery.event).mockResolvedValue(sampleEvent);
    jest.mocked(eventDiscovery.removableAttendees).mockResolvedValue([
      { id: 101, name: 'Анна', user_id: '501', guests: 2 },
      { id: 102, name: 'Гость Иван', user_id: null, guests: 0 },
    ]);
    jest.mocked(eventDiscovery.attendeeById).mockResolvedValue({
      id: 101,
      name: 'Анна',
      user_id: '501',
      guests: 2,
    });
    jest.mocked(attendance.change).mockResolvedValue({
      status: 'changed',
      before: 9,
      after: 6,
      replayed: false,
    });

    const picker = dmCallback('ev:rmp:7:0');

    await discoveryCallback(picker.ctx);
    expect(JSON.stringify(picker.telegram.mock.calls)).toContain('Анна (+2)');

    const confirm = dmCallback('ev:rmc:7:101');

    await discoveryCallback(confirm.ctx);
    expect(JSON.stringify(confirm.telegram.mock.calls)).toContain('Удалить «Анна»');

    const exec = dmCallback('ev:rmok:7:101');

    await discoveryCallback(exec.ctx);
    expect(attendance.change).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 7,
        action: { kind: 'manual_remove', name: 'Анна', attendeeId: 101 },
      }),
    );
    expect(JSON.stringify(exec.telegram.mock.calls)).toContain('✅ Участник удалён');
  });

  it('shows inline retry button on failed publications without raw /publish_event copy', async () => {
    jest.mocked(eventDiscovery.event).mockResolvedValue(sampleEvent);
    jest.mocked(publications.status).mockResolvedValue({
      eventId: 7,
      deleted: false,
      destinations: [
        {
          id: '1',
          event_id: 7,
          organisation_id: 1,
          destination_id: 1,
          destination_name: 'Игры',
          chat_id: '-1001',
          topic_id: 0,
          kind: 'registration',
          body: 'Game',
          include_link: false,
          state: 'failed',
          message_id: null,
          error_code: 'timeout',
          retry_at: null,
        },
      ],
    });

    const { ctx, telegram } = dmCallback('ev:status:7');

    await discoveryCallback(ctx);
    const out = JSON.stringify(telegram.mock.calls);

    expect(out).toContain('Повторить отправку');
    expect(out).toContain('ev:retry:7');
    expect(out).not.toContain('/publish_event');
  });

  it('prepares broadcast preview in DM via BroadcastService', async () => {
    jest.mocked(broadcasts.prepare).mockResolvedValue({
      id: 'bcast-1',
      destination: 'Игры',
      count: 5,
    });

    const formSession = {
      ...baseSession,
      form: {
        kind: 'broadcast' as const,
        field: 'broadcastText',
        values: { eventId: 7 },
      },
    };

    const fixture = context({
      update_id: 3,
      message: {
        message_id: 13,
        date: 0,
        chat: { id: 123, type: 'private', first_name: 'Test' },
        from: user,
        text: 'Сбор в 19:00',
      },
    });

    fixture.ctx.adminSession = formSession;
    fixture.ctx.adminActor = {
      organisationId: 1,
      actorId: 123,
      chatId: 123,
      topicId: 0,
      privateChat: true,
    };

    await personalText(fixture.ctx, jest.fn());
    expect(broadcasts.prepare).toHaveBeenCalledWith(expect.anything(), 7, 'Сбор в 19:00');
    const out = JSON.stringify(fixture.telegram.mock.calls);

    expect(out).toContain('Упоминаний: 5');
    expect(out).toContain('Опубликовать в чат');
    expect(out).toContain('ПУБЛИЧНО');
  });

  it.each([0, 1, 7, 40])(
    'keeps broadcast mention boundaries accurate for %i recipients',
    (count) => {
      const names = ['Zoë 🦊', 'Иван Иванов', '李雷', '<Hello> & friends'];

      const recipients = Array.from({ length: count }, (_, index) => ({
        id: String(100 + index),
        name: `${names[index % names.length]} ${index}`,
      }));
      const result = broadcastMessage('  🦊 Body\nSecond line', recipients);

      expect(result.text.startsWith('  🦊 Body\nSecond line')).toBe(true);
      expect(result.entities).toHaveLength(count);

      for (const [index, entity] of result.entities.entries()) {
        expect(result.text.slice(entity.offset, entity.offset + entity.length)).toBe(
          recipients[index].name,
        );
      }
    },
  );
});

describe('Settings Screen 1, Default Venue, Chats & /bind, Paginated Admins', () => {
  it('displays 5 key settings on Settings Screen 1 with Templates button for Screen 2', async () => {
    const { ctx, telegram } = dmCallback(`ui:${TOKEN}:defaults`);

    await personalCallback(ctx);
    const out = JSON.stringify(telegram.mock.calls);

    expect(out).toContain('Стоимость');
    expect(out).toContain('Текст оплаты');
    expect(out).toContain('Минимум / Максимум');
    expect(out).toContain('Площадка по умолчанию');
    expect(out).toContain('Часы по умолчанию');
    expect(out).toContain('Шаблоны постов и анонсов');
  });

  it('marks default venue with star and supports setting default venue', async () => {
    jest.mocked(eventDrafts.setDefaultVenue).mockResolvedValue(undefined);
    const list = dmCallback(`ui:${TOKEN}:venues`);

    await personalCallback(list.ctx);
    expect(JSON.stringify(list.telegram.mock.calls)).toContain('⭐ High Park');

    const setDef = dmCallback(`ui:${TOKEN}:venuedef:2`);

    await personalCallback(setDef.ctx);
    expect(eventDrafts.setDefaultVenue).toHaveBeenCalledWith(expect.anything(), 2);
    expect(JSON.stringify(setDef.telegram.mock.calls)).toContain('Площадка по умолчанию обновлена');
  });

  it('separates public Announcements from private Admin Alerts with target chat names', async () => {
    const spy = jest.spyOn(notifications, 'configure').mockResolvedValue({
      defaults: {},
      overrides: {},
      effective: {},
    });
    const { ctx, telegram } = dmCallback(`ui:${TOKEN}:notifications`);

    await personalCallback(ctx);
    spy.mockRestore();
    const out = JSON.stringify(telegram.mock.calls);

    expect(out).toContain('Публичные анонсы');
    expect(out).toContain('Приватные алерты админам');
    expect(out).toContain('Soulful Main');
    expect(out).toContain('Admins HQ');
  });

  it('paginates known members when adding admins instead of dumping 50 rows', async () => {
    jest.mocked(organisations.admins).mockResolvedValue(['123']);
    jest.mocked(adminSessions.people).mockResolvedValue(
      Array.from({ length: 12 }, (_, i) => ({
        user_id: String(200 + i),
        display_name: `Member ${i + 1}`,
        username: `member${i + 1}`,
        admin: false,
      })),
    );

    const { ctx, telegram } = dmCallback(`ui:${TOKEN}:admadd:0`);

    await personalCallback(ctx);
    const out = JSON.stringify(telegram.mock.calls);

    expect(out).toContain('Member 1');
    expect(out).toContain('Member 8');
    expect(out).not.toContain('Member 9');
    expect(out).toContain('След. →');
    expect(out).toContain('По Telegram ID');
  });

  it('handles unreachable DM cleanly during /bind wizard', async () => {
    const fixture = context({ update_id: 1, message: { ...message, text: '/bind' } });

    jest.spyOn(fixture.ctx.api, 'getChat').mockResolvedValue({
      ...message.chat,
      is_forum: true,
      accent_color_id: 0,
      max_reaction_count: 1,
    });
    jest.spyOn(fixture.ctx.api, 'getChatMember').mockImplementation(async (_chat, id) =>
      id === botInfo.id
        ? {
            status: 'administrator' as const,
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
          }
        : { status: 'creator' as const, user, is_anonymous: false },
    );
    jest
      .spyOn(fixture.ctx.api, 'sendMessage')
      .mockRejectedValueOnce(new Error('Forbidden: bot was blocked by the user'));

    await bindCommand(fixture.ctx);
    expect(JSON.stringify(fixture.telegram.mock.calls)).toContain('Не удалось отправить');
  });
});

describe('6 Clean Commands, Removed 26 Legacy Commands, Legacy Callbacks & Text Dispatcher', () => {
  const REMOVED_COMMANDS = [
    '/event_preview',
    '/event_edit',
    '/event_defaults',
    '/venue_save',
    '/event_settings',
    '/notifications',
    '/pins',
    '/publish_event',
    '/publication_status',
    '/event',
    '/addPlayer',
    '/removePlayer',
    '/updateDescription',
    '/updateMax',
    '/notifyAll',
    '/addAdmin',
    '/removeAdmin',
    '/org_create',
    '/orgs',
    '/org_admins',
    '/org_admin_add',
    '/org_admin_remove',
    '/destinations',
    '/destination_bind',
    '/destination_remove',
    '/event_id',
    '/attendance_history',
    '/cancellations',
    '/nickname',
  ];

  it('registers ONLY the 6 clean commands and keeps HelpAdmin free of removed commands/JSON', () => {
    expect([...REGISTERED_COMMANDS].sort()).toEqual([
      'bind',
      'events',
      'help',
      'menu',
      'profile',
      'start',
    ]);
    expect(MessageText.HelpAdmin).not.toContain('JSON');
    expect(MessageText.HelpAdmin).not.toContain('/event ');
    expect(MessageText.HelpAdmin).not.toContain('/addPlayer');
    expect(MessageText.HelpAdmin).not.toContain('/org_create');
    expect(MessageText.HelpAdmin).not.toContain('/destination_bind');
  });

  it.each(REMOVED_COMMANDS)('rejects removed command %s with UnknownCommand', async (cmd) => {
    const { bot, calls } = createTestBot();

    await bot.handleUpdate({
      update_id: 100,
      message: {
        ...message,
        text: `${cmd} arg`,
        entities: [{ type: 'bot_command', offset: 0, length: cmd.length }],
      },
    });

    const sent = calls.filter((c) => c.method === 'sendMessage');

    expect(sent).toHaveLength(1);
    expect(sent[0].payload.text).toBe(MessageText.UnknownCommand);
  });

  it.each([
    ['add:7', 'register'],
    ['remove:7', 'unregister'],
    ['addGuest:7', 'add_guest'],
    ['removeGuest:7', 'remove_guest'],
  ] as const)('preserves legacy registration post callback %s', async (data, kind) => {
    const { bot } = createTestBot();

    jest.mocked(attendance.change).mockResolvedValue({
      status: 'changed',
      before: 1,
      after: 2,
      replayed: false,
    });

    await bot.handleUpdate({
      update_id: 200,
      callback_query: {
        id: 'legacy-cb',
        from: user,
        chat_instance: 'test',
        data,
        message,
      },
    });

    expect(attendance.change).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 7,
        action: expect.objectContaining({ kind }),
      }),
    );
  });

  it('keeps DM fallback friendly for admins and stays silent on ordinary group text', async () => {
    const { bot, calls } = createTestBot();

    await bot.handleUpdate({
      update_id: 300,
      message: {
        message_id: 30,
        date: 0,
        chat: { id: 123, type: 'private', first_name: 'Test' },
        from: user,
        text: 'привет просто так',
        entities: [],
      },
    });

    const dmSent = calls.filter((c) => c.method === 'sendMessage');

    expect(dmSent).toHaveLength(1);
    expect(String(dmSent[0].payload.text)).toContain('/menu');
    expect(JSON.stringify(dmSent[0].payload.reply_markup)).toContain('Открыть меню');

    calls.length = 0;
    await bot.handleUpdate({
      update_id: 301,
      message: { ...message, text: 'обычное сообщение в группе', entities: [] },
    });

    expect(calls.filter((c) => c.method === 'sendMessage')).toHaveLength(0);
  });

  it('keeps every callback_data strictly <= 64 bytes across admin menus', async () => {
    const { bot, calls } = createTestBot();

    await bot.handleUpdate({
      update_id: 400,
      message: {
        message_id: 40,
        date: 0,
        chat: { id: 123, type: 'private', first_name: 'Test' },
        from: user,
        text: '/menu',
        entities: [{ type: 'bot_command', offset: 0, length: 5 }],
      },
    });

    for (const action of [
      'new',
      'timepick',
      'adv:menu',
      'settings',
      'venues',
      'chats',
      'defaults',
    ]) {
      await bot.handleUpdate({
        update_id: 401,
        callback_query: {
          id: `cb-${action}`,
          from: user,
          chat_instance: 'test',
          data: `ui:${TOKEN}:${action}`,
          message: {
            message_id: 10,
            date: 0,
            chat: { id: 123, type: 'private', first_name: 'Test' },
            text: 'menu',
          },
        },
      });
    }

    const allData = collectCallbackData(calls);

    expect(allData.length).toBeGreaterThan(10);

    for (const item of allData) {
      expect(Buffer.byteLength(item, 'utf8')).toBeLessThanOrEqual(64);
    }
  });

  it('auto-adjusts time when clicking Сегодня at 18:15 Toronto and omits Сегодня once all presets pass', () => {
    // 2026-10-07 18:15 Toronto (EDT = UTC-4 -> 22:15Z)
    const evening = new Date('2026-10-07T22:15:00Z');
    const chipsAt1815 = quickDateChips(evening, { startTime: '17:00', requireFuture: true });

    expect(chipsAt1815[0]).toEqual({ date: '2026-10-07', label: 'Сегодня' });

    const updated = applyQuickDate(
      { kind: 'event', field: null, values: { venue: 'Hall' } },
      '2026-10-07',
      { startTime: '17:00', endTime: '22:00' },
      evening,
    );

    expect(updated.values.date).toBe('2026-10-07');
    expect(updated.values.settings).toEqual({ startTime: '19:00', endTime: '23:00' });

    // 2026-10-07 19:15 Toronto (23:15Z) -> default 17:00 and all presets (up to 19:00) have passed
    const late = new Date('2026-10-07T23:15:00Z');
    const chipsAt1915 = quickDateChips(late, { startTime: '17:00', requireFuture: true });

    expect(chipsAt1915.some((c) => c.date === '2026-10-07')).toBe(false);
    expect(chipsAt1915[0]).toEqual({ date: '2026-10-08', label: 'Завтра' });

    // Custom later default (20:00) keeps Сегодня usable at 19:15
    const chipsCustom = quickDateChips(late, { startTime: '20:00', requireFuture: true });

    expect(chipsCustom[0]).toEqual({ date: '2026-10-07', label: 'Сегодня' });

    // Saturday 20:00 Toronto (2026-10-11T00:00:00Z) omits today AND advances Saturday chip to next week
    const satNight = new Date('2026-10-11T00:00:00Z');
    const satChips = quickDateChips(satNight, { startTime: '17:00', requireFuture: true });

    expect(satChips.some((c) => c.date === '2026-10-10')).toBe(false);
    expect(satChips[0]).toEqual({ date: '2026-10-11', label: 'Завтра' });
    expect(satChips.some((c) => c.date === '2026-10-17')).toBe(true);
  });

  it('recovers stale panel when concurrent form mutation fails after callback ack', async () => {
    const { DraftInputError } = await import('../src/utils/input');

    jest
      .mocked(adminSessions.change)
      .mockRejectedValueOnce(
        new DraftInputError('Форма изменена. Откройте /menu и повторите действие.'),
      );

    const fixture = dmCallback(`ui:${TOKEN}:new`);

    await personalCallback(fixture.ctx);

    const calls = fixture.telegram.mock.calls as unknown[][];
    const ackCalls = calls.filter((c) => c[1] === 'answerCallbackQuery');
    const sent = calls.filter((c) => c[1] === 'sendMessage');

    expect(ackCalls).toHaveLength(1);
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(sent[0][2])).toContain('nav:home');
  });

  it('ignores unknown slash commands explicitly addressed to a different bot in groups', async () => {
    const { bot, calls } = createTestBot();

    await bot.handleUpdate({
      update_id: 450,
      message: {
        ...message,
        text: '/something@OtherBot',
        entities: [{ type: 'bot_command', offset: 0, length: 19 }],
      },
    });

    expect(calls.filter((c) => c.method === 'sendMessage')).toHaveLength(0);
  });

  it('enforces 100-char max length on bind_wizard name immediately during form input', () => {
    expect(() =>
      applyFormInput({ kind: 'bind_wizard', field: 'name', values: {} }, 'x'.repeat(101)),
    ).toThrow(/100/);
  });

  it('guarantees worst-case callback_data builders stay strictly <= 64 UTF-8 bytes', () => {
    const maxEventId = 2147483647;
    const maxDestId = 2147483647;
    const maxTelegramId = '9007199254740991';
    const uuid = '00000000-0000-4000-8000-000000000001';

    const worstCaseCallbacks = [
      `ui:${TOKEN}:nd:${maxEventId}:minimum_reached:${maxDestId}`,
      `ui:${TOKEN}:notifydest:${maxEventId}:minimum_reached`,
      `ui:${TOKEN}:toggle:${maxEventId}:minimum_reached`,
      `ui:${TOKEN}:fnd:minimum_reached:${maxDestId}`,
      `ui:${TOKEN}:field:announcementTemplate`,
      `ui:${TOKEN}:askremove:${maxTelegramId}`,
      `ui:${TOKEN}:askadd:${maxTelegramId}`,
      `ui:${TOKEN}:pin:${maxEventId}:announcement`,
      `ui:${TOKEN}:bt:notifications`,
      `ui:${TOKEN}:defvenueset:${maxDestId}`,
      `ev:history:${maxEventId}:1:99999`,
      `ev:rmok:${maxEventId}:${maxEventId}`,
      `ev:notifications:${maxEventId}`,
      `p:a:g:${maxEventId}:ev:10000`,
      `p:c:${maxEventId}:ev:10000`,
      `profile:yes:${uuid}`,
      `aiatt:y:${uuid}`,
      `removeGuest:${maxEventId}`,
    ];

    for (const cb of worstCaseCallbacks) {
      expect(Buffer.byteLength(cb, 'utf8')).toBeLessThanOrEqual(64);
    }
  });
});
