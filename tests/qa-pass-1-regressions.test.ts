import { Bot, type Context, type Transformer } from 'grammy';
import { privateChatCommands, setupBotCommands } from '../src/bot';
import { MessageText } from '../src/const/text';
import {
  applyFormInput,
  formFieldHint,
  requiresFutureSchedule,
} from '../src/features/administration/commands/adminFormValues';
import { aiEvents } from '../src/features/administration/commands/aiEvents';
import {
  personalCallback,
  personalEventCallback,
} from '../src/features/administration/commands/personalAdmin';
import { quickDateChips } from '../src/features/administration/commands/quickSchedule';
import { adminSessions } from '../src/features/administration/adminSessions';
import type { AdminForm, AdminSession } from '../src/features/administration/adminSessionService';
import { attendance } from '../src/features/attendance/attendance';
import {
  handleCallbackQuery,
  resetPendingGroupUnregisters,
} from '../src/features/attendance/commands/callback_query';
import { publicationReport } from '../src/features/delivery/publicationValues';
import { renderRoster } from '../src/features/delivery/rosterPresentation';
import { discoveryCallback, showEvent } from '../src/features/events/commands/eventDiscovery';
import { eventDiscovery } from '../src/features/events/eventDiscovery';
import { renderEventDraftPreview } from '../src/features/events/eventDraftPreview';
import { eventDrafts } from '../src/features/events/eventDrafts';
import {
  parseSettings,
  renderAnnouncement,
  renderEvent,
  resolveEventDate,
  torontoInstant,
  type EventSnapshot,
} from '../src/features/events/eventDraftValues';
import {
  defaultAnnouncementTemplate,
  defaultEventTemplate,
  settingsSummary,
} from '../src/features/events/eventPresentation';
import {
  formatPrivacyBadge,
  renderBindWizardCard,
} from '../src/features/organisations/commands/bindWizard';
import { organisations } from '../src/features/organisations/organisations';
import { playerCallback } from '../src/features/player/commands/playerMenu';
import { playerEvents } from '../src/features/player/playerEvents';
import type { PlayerEventDetails } from '../src/features/player/playerEventService';
import {
  renderCancelRegistrationConfirm,
  renderNicknameScreen,
  renderPlayerEventCard,
  renderPlayerHome,
} from '../src/features/player/playerPresentation';
import { publications } from '../src/features/delivery/publications';
import { broadcasts } from '../src/features/delivery/broadcasts';
import { playerProfiles } from '../src/features/profiles/playerProfiles';
import { updateAttendeeList } from '../src/utils/updateList';
import { botInfo, callback, context, user } from './fixtures';
import { aiGenerate } from './setup';

jest.mock('../src/utils/updateList', () => ({ updateAttendeeList: jest.fn() }));

const TOKEN = 'abcd1234abcd1234';

const baseSession: AdminSession = {
  actor_id: '123',
  chat_id: '123',
  topic_id: 0,
  organisation_id: 1,
  form: null,
  form_expires_at: null,
  panel_message_id: 10,
  token: TOKEN,
  revision: 1,
};

function dmCallback(data: string, session: AdminSession = baseSession) {
  const fixture = context({
    update_id: 10,
    callback_query: {
      id: 'cb-qa1',
      from: user,
      chat_instance: 'ci-qa1',
      data,
      message: {
        message_id: 10,
        date: 0,
        chat: { id: 123, type: 'private', first_name: 'Test' },
        text: 'Panel',
      },
    },
  });

  fixture.ctx.adminSession = session;
  fixture.ctx.adminActor = {
    organisationId: 1,
    actorId: 123,
    chatId: 123,
    topicId: 0,
    privateChat: true,
  };

  return fixture;
}

const sampleDestination = {
  id: 10,
  organisation_id: 1,
  chat_id: '-1001234567890',
  topic_id: 5,
  name: 'Игры',
  chat_title: 'Soulful Mafia',
  is_private: true,
  purposes: ['registrations' as const, 'announcements' as const, 'notifications' as const],
};

const sampleConfig = {
  revision: 1,
  venues: [
    {
      id: 1,
      name: 'High Park',
      address: '50 High Park Ave',
      parking: 'Free parking',
      contact: '@host',
      aliases: [],
      defaults: { startTime: '18:00', endTime: '23:00' },
    },
    {
      id: 2,
      name: 'Second Hall',
      address: '100 King St',
      parking: '',
      contact: '',
      aliases: [],
      defaults: {},
    },
  ],
  defaultVenueId: 1,
  defaults: {
    startTime: '18:00',
    endTime: '23:00',
    price: 20,
    currency: 'CAD',
    payment:
      'E-transfer на club@example.test с очень длинным текстом инструкции для проверки обрезки отображения в меню настроек клуба',
    min: 8,
    max: 14,
  },
  destinations: [sampleDestination],
};

const sampleEventCard = {
  revision: 2,
  id: 7,
  chat_id: '-1001234567890',
  topic_id: 5,
  message_id: '55',
  starts_at: new Date('2099-10-10T22:00:00Z'),
  ends_at: new Date('2099-10-11T03:00:00Z'),
  venue: 'High Park',
  description: 'Mafia Night',
  max_attendees: 14,
  attendance: 4,
  registration_deleted: false,
  cancelled: false,
  destination_name: 'Soulful Mafia — Игры',
  minimum: 8,
  registered: 3,
  guests: 1,
  manual: 0,
};

function createTestBot() {
  const bot = new Bot<Context>('test-token', { botInfo });
  const calls: Array<{ method: string; payload: Record<string, unknown> }> = [];

  const transformer: Transformer = async (_prev, method, payload) => {
    calls.push({ method, payload: payload as Record<string, unknown> });

    if (method === 'sendMessage') {
      return { ok: true, result: { message_id: 100 + calls.length } } as never;
    }

    return { ok: true, result: true } as never;
  };

  bot.api.config.use(transformer);
  setupBotCommands(bot, { apiKey: 'test-key', model: 'gemini-2.5-flash' });

  return { bot, calls };
}

beforeEach(() => {
  jest.clearAllMocks();
  resetPendingGroupUnregisters();
  jest.mocked(organisations.list).mockResolvedValue([{ id: 1, name: 'Soulful' }]);
  jest.mocked(organisations.canManage).mockResolvedValue(true);
  jest.mocked(organisations.isAppAdmin).mockResolvedValue(false);
  jest.mocked(organisations.admins).mockResolvedValue(['123', '456']);
  jest.mocked(adminSessions.load).mockResolvedValue(baseSession);
  jest.mocked(adminSessions.change).mockImplementation(async (current, patch) => ({
    ...current,
    ...(patch.form !== undefined ? { form: patch.form } : {}),
    ...(patch.organisationId !== undefined ? { organisation_id: patch.organisationId } : {}),
    token: 'newtoken12345678',
    revision: current.revision + 1,
  }));
  jest.mocked(adminSessions.rememberPanel).mockResolvedValue(undefined);
  jest.mocked(adminSessions.remember).mockResolvedValue(undefined);
  jest.mocked(adminSessions.people).mockResolvedValue([
    { user_id: '123', display_name: 'George', username: 'george', admin: true },
    { user_id: '456', display_name: 'Alice', username: 'alice', admin: true },
    { user_id: '789', display_name: 'Bob', username: 'bob', admin: false },
  ]);
  jest.mocked(eventDrafts.configuration).mockResolvedValue(sampleConfig);
  jest.mocked(eventDiscovery.saveCard).mockResolvedValue(undefined);
  jest.mocked(eventDiscovery.retireCard).mockResolvedValue(undefined);
  jest.mocked(eventDiscovery.list).mockResolvedValue([]);
  jest.mocked(eventDiscovery.event).mockResolvedValue(sampleEventCard);
  jest.mocked(eventDiscovery.mapping).mockResolvedValue({
    event_id: 7,
    draft_id: null,
    search: '',
    list_position: null,
  });
  jest.mocked(playerProfiles.get).mockResolvedValue({
    nickname: null,
    input_message_id: null,
    input_expires_at: null,
    ai_review: null,
  });
});

describe('QA Pass 1 functional bug regressions (BUG-01..BUG-11)', () => {
  it('BUG-01: cancels a game via 2-step confirmation, updates group post, DMs attendees, and hides controls', async () => {
    const confirmFix = dmCallback('ev:cancel:7');

    await discoveryCallback(confirmFix.ctx);
    expect(JSON.stringify(confirmFix.telegram.mock.calls)).toContain('Отменить игру?');
    expect(JSON.stringify(confirmFix.telegram.mock.calls)).toContain('ev:cancelok:7');

    jest.mocked(eventDrafts.cancelEvent).mockResolvedValue({
      eventId: 7,
      chatId: '-1001234567890',
      topicId: 5,
      messageId: '55',
      wasDeleted: false,
      description: 'Mafia Night',
      startsAt: sampleEventCard.starts_at,
      endsAt: sampleEventCard.ends_at,
      venue: 'High Park',
      attendeeUserIds: [456, 789],
    });
    jest
      .mocked(eventDiscovery.event)
      .mockResolvedValueOnce(sampleEventCard)
      .mockResolvedValueOnce({
        ...sampleEventCard,
        cancelled: true,
        registration_deleted: true,
      });

    const execFix = dmCallback('ev:cancelok:7');

    await discoveryCallback(execFix.ctx);
    expect(eventDrafts.cancelEvent).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: 123 }),
      7,
    );
    expect(execFix.telegram).toHaveBeenCalledWith(
      expect.anything(),
      'editMessageText',
      expect.objectContaining({
        chat_id: -1001234567890,
        message_id: 55,
        text: expect.stringContaining('Игра отменена'),
        reply_markup: { inline_keyboard: [] },
      }),
      undefined,
    );
    expect(execFix.telegram).toHaveBeenCalledWith(
      expect.anything(),
      'sendMessage',
      expect.objectContaining({ chat_id: 456, text: expect.stringContaining('Игра отменена') }),
      undefined,
    );

    const cardOut = JSON.stringify(execFix.telegram.mock.calls);

    expect(cardOut).toContain('🚫 Игра отменена');
    expect(cardOut).not.toContain('ev:cancel:7');
  });

  it('BUG-02 & BUG-08 & BUG-10: routes Меню, uppercase /START, and bare emoji without calling AI', async () => {
    const { bot, calls } = createTestBot();

    await bot.handleUpdate({
      update_id: 1,
      message: {
        message_id: 1,
        date: 0,
        chat: { id: 123, type: 'private', first_name: 'Test' },
        from: user,
        text: 'Меню',
      },
    });
    expect(aiGenerate).not.toHaveBeenCalled();
    expect(JSON.stringify(calls)).toContain('Админ-панель');

    calls.length = 0;

    await bot.handleUpdate({
      update_id: 2,
      message: {
        message_id: 2,
        date: 0,
        chat: { id: 123, type: 'private', first_name: 'Test' },
        from: user,
        text: '/START',
        entities: [{ type: 'bot_command', offset: 0, length: 6 }],
      },
    });
    expect(JSON.stringify(calls)).toContain('Админ-панель');
    expect(JSON.stringify(calls)).not.toContain(MessageText.UnknownCommand);

    calls.length = 0;

    await bot.handleUpdate({
      update_id: 3,
      message: {
        message_id: 3,
        date: 0,
        chat: { id: 123, type: 'private', first_name: 'Test' },
        from: user,
        text: '🎭',
      },
    });
    expect(aiGenerate).not.toHaveBeenCalled();
    expect(JSON.stringify(calls)).toContain('Открыть меню');
  });

  it('BUG-03 & BUG-04: rejects capacity > 500 and min > max including merged defaults', () => {
    expect(() => parseSettings({ max: 99999 })).toThrow('от 1 до 500');
    expect(() => parseSettings({ min: 501 })).toThrow('от 1 до 500');
    expect(parseSettings({ min: 1, max: 500 })).toEqual({ min: 1, max: 500 });

    const form: AdminForm = {
      kind: 'event',
      field: 'min',
      values: { settings: {} },
    };

    expect(() =>
      applyFormInput(form, '15', {}, new Date('2026-10-01T16:00:00Z'), { min: 8, max: 14 }),
    ).toThrow('не может превышать максимум (14)');

    const maxForm: AdminForm = {
      kind: 'defaults',
      field: 'max',
      values: { min: 12, max: 20 },
    };

    expect(() => applyFormInput(maxForm, '10')).toThrow('не может превышать максимум (10)');
  });

  it('BUG-05: formats custom v3 announcement templates with friendly Russian dates and supports reset', async () => {
    const snapshot: EventSnapshot = {
      presentationVersion: 3,
      venue: sampleConfig.venues[0],
      settings: {
        startTime: '19:00',
        endTime: '23:00',
        price: 20,
        currency: 'CAD',
        payment: 'Pay',
        min: 8,
        max: 14,
        template: defaultEventTemplate,
        announcementTemplate: 'Игра {{date}} в {{startTime}} — {{venue}}',
      },
      date: '2026-10-11',
      endDate: '2026-10-11',
      startsAt: '2026-10-11T23:00:00.000Z',
      endsAt: '2026-10-12T03:00:00.000Z',
    };

    const rendered = renderAnnouncement(snapshot);

    expect(rendered).toContain('Воскресенье, 11 октября 2026');
    expect(rendered).toContain('7:00 PM');
    expect(rendered).not.toContain('2026-10-11');

    const defaultsForm: AdminForm = {
      kind: 'defaults',
      field: 'announcementTemplate',
      values: { announcementTemplate: 'Custom {{date}}' },
    };

    expect(applyFormInput(defaultsForm, '-').values.announcementTemplate).toBeNull();

    const resetSession: AdminSession = {
      ...baseSession,
      form: {
        kind: 'defaults',
        field: 'announcementTemplate',
        values: { announcementTemplate: 'Custom {{date}}' },
      },
    };

    jest.mocked(adminSessions.load).mockResolvedValue(resetSession);
    const { ctx } = dmCallback(`ui:${TOKEN}:resetfield:announcementTemplate`, resetSession);

    await personalCallback(ctx);
    expect(adminSessions.change).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        form: expect.objectContaining({
          values: expect.objectContaining({ announcementTemplate: null }),
        }),
      }),
    );
  });

  it('BUG-06: supports deleting non-default venues with confirmation and protects default venue', async () => {
    const viewFix = dmCallback(`ui:${TOKEN}:venueview:2`);

    await personalCallback(viewFix.ctx);
    expect(JSON.stringify(viewFix.telegram.mock.calls)).toContain('Удалить площадку');

    const delAsk = dmCallback(`ui:${TOKEN}:venuedel:2`);

    await personalCallback(delAsk.ctx);
    expect(JSON.stringify(delAsk.telegram.mock.calls)).toContain('venuedelok:2');

    jest.mocked(eventDrafts.deleteVenue).mockResolvedValue({ name: 'Second Hall' });
    const delOk = dmCallback(`ui:${TOKEN}:venuedelok:2`);

    await personalCallback(delOk.ctx);
    expect(eventDrafts.deleteVenue).toHaveBeenCalledWith(expect.anything(), 2);

    const defView = dmCallback(`ui:${TOKEN}:venueview:1`);

    await personalCallback(defView.ctx);
    expect(JSON.stringify(defView.telegram.mock.calls)).not.toContain('Удалить площадку');
  });

  it('BUG-07: omits passed Today quick-date chip on upcoming event edit and blocks past edit schedule', () => {
    const editUpcoming: AdminForm = {
      kind: 'edit',
      field: 'date',
      values: { eventId: 7, date: '2026-10-12' },
      requireFuture: true,
    };

    expect(requiresFutureSchedule(editUpcoming)).toBe(true);

    const lateToday = new Date('2026-10-08T23:30:00Z');

    const chips = quickDateChips(lateToday, {
      startTime: '18:00',
      requireFuture: requiresFutureSchedule(editUpcoming),
    });

    expect(chips.map((c) => c.label)).not.toContain('Сегодня');
    expect(() =>
      applyFormInput(
        editUpcoming,
        '08.10.2026',
        { startTime: '18:00', endTime: '23:00' },
        lateToday,
      ),
    ).toThrow('будущем');
  });

  it('BUG-09: parses standard Russian DD.MM.YYYY full dates and rejects invalid calendar dates', () => {
    expect(resolveEventDate('26.12.2026', '2026-10-01')).toBe('2026-12-26');
    expect(resolveEventDate('9.5.2027', '2026-10-01')).toBe('2027-05-09');
    expect(() => resolveEventDate('31.02.2026', '2026-10-01')).toThrow();
  });

  it('BUG-11: strips group signup buttons and alerts when clicking a past/closed game post', async () => {
    jest
      .mocked(attendance.change)
      .mockRejectedValueOnce(
        new (await import('../src/utils/input')).DraftInputError(
          'Регистрация на эту игру уже закрыта.',
        ),
      );

    const { ctx, telegram } = callback('add:7');

    await handleCallbackQuery(ctx);
    expect(telegram).toHaveBeenCalledWith(
      expect.anything(),
      'editMessageReplyMarkup',
      expect.objectContaining({ reply_markup: { inline_keyboard: [] } }),
      undefined,
    );
    expect(telegram).toHaveBeenCalledWith(
      expect.anything(),
      'answerCallbackQuery',
      expect.objectContaining({
        text: 'Регистрация на эту игру уже закрыта.',
        show_alert: true,
      }),
      undefined,
    );

    const closedRoster = renderRoster('Game night', [], 14, true);

    expect(closedRoster).toContain('🏁 <b>Игра завершена</b>');
    expect(closedRoster).toContain('🔒 Запись закрыта');
    expect(closedRoster).toContain('Всего участников: 0/14');
  });
});

describe('QA Pass 1 UX regressions (UX-01..UX-16)', () => {
  const playerDetails: PlayerEventDetails = {
    id: 7,
    organisationId: 1,
    organisationName: 'Soulful Mafclub',
    title: 'Классическая мафия',
    startsAt: new Date('2099-10-10T22:00:00Z'),
    endsAt: new Date('2099-10-11T03:00:00Z'),
    venueName: '50 High Park Ave',
    address: '50 High Park Ave',
    parking: 'Гостевая парковка',
    contact: '@host',
    price: 20,
    currency: 'CAD',
    payment: 'E-transfer {{price}} {{currency}}',
    date: '2099-10-10',
    endDate: '2099-10-10',
    startTime: '18:00',
    endTime: '23:00',
    description: 'Классическая мафия',
    maxAttendees: 4,
    attendance: 2,
    registered: true,
    guestCount: 0,
    chatId: '-100123456',
    topicId: 5,
    messageId: '777',
    postLink: 'https://t.me/c/123456/5/777',
    roster: [
      { name: 'George', guest: false },
      { name: 'Alice', guest: false },
    ],
  };

  it('UX-01: requires confirmation before cancelling registration in DM and 2-tap in group with guests', async () => {
    jest.mocked(playerEvents.event).mockResolvedValue({ ...playerDetails, guestCount: 2 });

    const dmCancel = dmCallback('p:a:u:7:ev:0');

    await playerCallback(dmCancel.ctx);
    expect(attendance.change).not.toHaveBeenCalled();
    expect(JSON.stringify(dmCancel.telegram.mock.calls)).toContain('Отменить запись на игру?');
    expect(JSON.stringify(dmCancel.telegram.mock.calls)).toContain('p:a:uk:7:ev:0');

    const confirmPanel = renderCancelRegistrationConfirm(
      { ...playerDetails, guestCount: 2 },
      'ev',
      0,
    );

    expect(confirmPanel.text).toContain('гости (+2)');

    jest.mocked(attendance.guestCount).mockResolvedValue(2);
    const tap1 = callback('remove:7');

    await handleCallbackQuery(tap1.ctx);
    expect(attendance.change).not.toHaveBeenCalled();
    expect(tap1.telegram).toHaveBeenCalledWith(
      expect.anything(),
      'answerCallbackQuery',
      expect.objectContaining({ show_alert: true, text: expect.stringContaining('+2') }),
      undefined,
    );

    jest.mocked(attendance.change).mockResolvedValue({
      status: 'changed',
      before: 3,
      after: 0,
      replayed: false,
    });
    const tap2 = callback('remove:7');

    await handleCallbackQuery(tap2.ctx);
    expect(attendance.change).toHaveBeenCalledTimes(1);
  });

  it('UX-02 & UX-13: marks current admin (Вы), hides self from remove picker, and removes extra click on external admin', async () => {
    const adminsFix = dmCallback(`ui:${TOKEN}:admins`);

    await personalCallback(adminsFix.ctx);
    expect(JSON.stringify(adminsFix.telegram.mock.calls)).toContain('George (@george) (Вы)');

    const remFix = dmCallback(`ui:${TOKEN}:admrem:0`);

    await personalCallback(remFix.ctx);
    const remOut = JSON.stringify(remFix.telegram.mock.calls);

    expect(remOut).not.toContain('askremove:123');
    expect(remOut).toContain('askremove:456');

    const extFix = dmCallback(`ui:${TOKEN}:externaladmin`);

    await personalCallback(extFix.ctx);
    expect(adminSessions.change).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        form: expect.objectContaining({ kind: 'admin_add', field: 'userId' }),
      }),
    );
  });

  it('UX-03: renders consistent, descriptive group privacy badges and sync notice in /bind', () => {
    expect(formatPrivacyBadge(true)).toBe('🔒 Закрытая группа');
    expect(formatPrivacyBadge(false)).toBe('🌐 Публичная группа');
    expect(formatPrivacyBadge(true, true)).toContain('без публичного @username');

    const card = renderBindWizardCard(
      baseSession,
      {
        chatId: -1001,
        topicId: 5,
        title: 'Test Group',
        isPrivate: true,
        name: 'Topic',
        purposes: ['registrations'],
      },
      'Soulful',
    );

    expect(card.text).toContain('Тип группы в Telegram: 🔒 Закрытая группа');
  });

  it('UX-04: shows target destinations in event preview and offers Save Draft button', async () => {
    const preview = renderEventDraftPreview({
      kind: 'event',
      snapshot: {
        presentationVersion: 3,
        venue: sampleConfig.venues[0],
        settings: {
          ...sampleConfig.defaults,
          template: defaultEventTemplate,
          announcementTemplate: defaultAnnouncementTemplate,
        },
        date: '2099-10-10',
        endDate: '2099-10-10',
        startsAt: '2099-10-10T22:00:00.000Z',
        endsAt: '2099-10-11T03:00:00.000Z',
      },
      registrationText: undefined,
      body: 'Post text',
      announcementBody: 'Announcement text',
      effectivePins: { registration: false, announcement: false },
      notifications: {
        defaults: {
          announcement: { enabled: true },
          minimum_reached: { enabled: false },
          below_minimum: { enabled: false },
        },
      },
      notificationOverrides: {},
      destinations: [sampleDestination],
      registration: sampleDestination,
      announcements: [sampleDestination],
    });

    expect(preview).toContain('Куда: Soulful Mafia — Игры');
    expect(preview).toContain('Меньше минимума');

    const draftSession: AdminSession = {
      ...baseSession,
      form: {
        kind: 'event',
        field: null,
        values: { venue: 'High Park', date: '2099-10-10' },
        dirty: true,
      },
    };

    jest.mocked(adminSessions.load).mockResolvedValue(draftSession);
    jest.mocked(eventDrafts.prepare).mockResolvedValue({ id: 'draft-1', text: preview });
    const prevFix = dmCallback(`ui:${TOKEN}:preview`, draftSession);

    await personalCallback(prevFix.ctx);
    expect(JSON.stringify(prevFix.telegram.mock.calls)).toContain('Сохранить черновик');
    expect(JSON.stringify(prevFix.telegram.mock.calls)).toContain('savedraft');
  });

  it('UX-05 & UX-06 & UX-07: clean Russian copy, Player mode badge, /menu command, and help copy', () => {
    expect(settingsSummary({ announcementLink: true })).toContain('вкл');
    expect(settingsSummary({ announcementLink: false })).toContain('выкл');
    expect(settingsSummary({ announcementLink: true })).not.toMatch(/\b(true|false)\b/);

    const playerHome = renderPlayerHome(
      'George',
      null,
      {
        clubTitle: 'Soulful',
        registeredCount: 1,
        nextEvent: null,
      },
      true,
    );

    expect(playerHome.text).toContain('Режим игрока');

    const nickScreen = renderNicknameScreen(null, undefined, 2);

    expect(nickScreen.text).toContain('не задан (используется имя Telegram)');
    expect(nickScreen.keyboard.inline_keyboard.flat().map((b) => b.text)).toContain(
      '✅ Мои записи (2)',
    );

    expect(privateChatCommands.map((c) => c.command)).toContain('menu');
    expect(MessageText.HelpAdmin).toContain('/menu');
    expect(MessageText.HelpAdmin).toContain('Режим игрока');
  });

  it('UX-08 & UX-09 & UX-10: Player card shows title/roster, deduplicates address, hides unavailable buttons, and admin guards full/empty', async () => {
    const cardZeroGuests = renderPlayerEventCard(playerDetails, 'ev', 0);
    const buttonsZero = cardZeroGuests.keyboard.inline_keyboard.flat().map((b) => b.text);

    expect(cardZeroGuests.text).toContain('📝 Классическая мафия');
    expect(cardZeroGuests.text).toContain('1. George');
    expect(cardZeroGuests.text.match(/50 High Park Ave/g)).toHaveLength(1);
    expect(buttonsZero).toContain('➕ +1');
    expect(buttonsZero).not.toContain('➖ -1');

    const fullCard = renderPlayerEventCard(
      { ...playerDetails, registered: false, attendance: 4, maxAttendees: 4 },
      'ev',
      0,
    );
    const fullButtons = fullCard.keyboard.inline_keyboard.flat().map((b) => b.text);

    expect(fullCard.text).toContain('🔴 Мест нет');
    expect(fullButtons).not.toContain('👍 Записаться');

    const groupEmpty = renderRoster('Game', [], 10);

    expect(groupEmpty).toContain('Пока никого нет');
    expect(groupEmpty).toContain('Всего участников: 0/10');
    expect(groupEmpty).not.toContain('\n\n\n');

    jest.mocked(eventDiscovery.event).mockResolvedValueOnce({
      ...sampleEventCard,
      attendance: 14,
      max_attendees: 14,
    });
    const addFull = dmCallback('ev:addp:7');

    await personalEventCallback(addFull.ctx);
    expect(addFull.telegram).toHaveBeenCalledWith(
      expect.anything(),
      'answerCallbackQuery',
      expect.objectContaining({
        show_alert: true,
        text: expect.stringContaining('Места закончились'),
      }),
      undefined,
    );

    jest.mocked(eventDiscovery.event).mockResolvedValueOnce({
      ...sampleEventCard,
      registered: 0,
    });
    const bcastEmpty = dmCallback('ev:bcast:7');

    await personalEventCallback(bcastEmpty.ctx);
    expect(bcastEmpty.telegram).toHaveBeenCalledWith(
      expect.anything(),
      'answerCallbackQuery',
      expect.objectContaining({
        show_alert: true,
        text: expect.stringContaining('упоминать некого'),
      }),
      undefined,
    );
  });

  it('UX-11: avoids DeliveryWorker race on publish and renders neutral in-progress headline', async () => {
    expect(
      publicationReport({
        eventId: 7,
        deleted: false,
        destinations: [
          {
            id: 'pub-1',
            event_id: 7,
            organisation_id: 1,
            destination_id: 10,
            destination_name: 'Игры',
            chat_id: '-1001',
            topic_id: 0,
            kind: 'registration',
            body: 'Body',
            include_link: false,
            state: 'pending',
            message_id: null,
            error_code: null,
            retry_at: null,
          },
        ],
      }),
    ).toContain('⏳ Публикация отправляется…');

    const readySession: AdminSession = {
      ...baseSession,
      form: {
        kind: 'event',
        field: null,
        values: { venue: 'High Park', date: '2099-10-10' },
        draftId: 'draft-new',
        dirty: true,
      },
    };

    jest.mocked(adminSessions.load).mockResolvedValue(readySession);
    jest.mocked(eventDrafts.confirm).mockResolvedValue({ eventId: 7, edited: false });
    jest.mocked(publications.publish).mockResolvedValue({
      eventId: 7,
      deleted: false,
      destinations: [
        {
          id: 'pub-1',
          event_id: 7,
          organisation_id: 1,
          destination_id: 10,
          destination_name: 'Игры',
          chat_id: '-1001',
          topic_id: 0,
          kind: 'registration',
          body: 'Body',
          include_link: false,
          state: 'sent',
          message_id: '55',
          error_code: null,
          retry_at: null,
        },
      ],
    });

    const { ctx } = dmCallback(`ui:${TOKEN}:confirm`, readySession);

    await personalCallback(ctx);
    expect(eventDrafts.confirm).toHaveBeenCalledWith(expect.anything(), 'draft-new', false);
  });

  it('UX-12 & UX-14 & UX-15 & UX-16: clean defaults navigation, placeholder hints, public broadcast warning, interval time, and AI draft buttons', async () => {
    const defaultsOpen = dmCallback(`ui:${TOKEN}:defaults`);

    await personalCallback(defaultsOpen.ctx);
    const defOut = JSON.stringify(defaultsOpen.telegram.mock.calls);

    expect(defOut).toContain('…');
    expect(defOut).toContain('← Назад');
    expect(defOut).not.toContain('Отменить изменения');

    expect(formFieldHint('template')).toContain('{{date}}');
    expect(formFieldHint('announcementTemplate')).toContain('{{startTime}}');

    jest.mocked(eventDiscovery.event).mockResolvedValue(sampleEventCard);
    const bcastFix = dmCallback('ev:bcast:7');

    await personalEventCallback(bcastFix.ctx);
    const bcastOut = JSON.stringify(bcastFix.telegram.mock.calls);

    expect(bcastOut).toContain('ПУБЛИЧНО');
    expect(bcastOut).toContain('Soulful Mafia — Игры');
    expect(bcastOut).toContain('(3 чел.)');

    const timeForm: AdminForm = {
      kind: 'event',
      field: 'startTime',
      values: { date: '2099-10-10', endDate: '2099-10-10', settings: {} },
    };

    const updatedTime = applyFormInput(timeForm, '23:30–23:59', {
      startTime: '18:00',
      endTime: '22:00',
    });

    expect(updatedTime.values.settings).toEqual({ startTime: '23:30', endTime: '23:59' });

    const aiFix = context({
      update_id: 99,
      message: {
        message_id: 99,
        date: 0,
        chat: { id: 123, type: 'private', first_name: 'Test' },
        from: user,
        text: 'Создай игру на завтра',
      },
    });

    aiFix.ctx.adminSession = {
      ...baseSession,
      form: { kind: 'event', field: null, values: { date: '2099-10-10' }, dirty: true },
    };
    await aiEvents({ apiKey: 'test', model: 'gemini' }, 'intent')(aiFix.ctx, jest.fn());
    const aiOut = JSON.stringify(aiFix.telegram.mock.calls);

    expect(aiOut).toContain('Продолжить черновик');
    expect(aiOut).toContain('Отменить');

    const samples = [
      `ui:${TOKEN}:savedraft`,
      `ui:${TOKEN}:resetfield:announcementTemplate`,
      `ui:${TOKEN}:venuedel:999999`,
      `ui:${TOKEN}:venuedelok:999999`,
      'ev:cancel:9999999',
      'ev:cancelok:9999999',
      'ev:gpick:9999999:99',
      'ev:gadd:9999999:9999999',
      'p:a:uk:9999999:my:99',
    ];

    for (const cb of samples) {
      expect(Buffer.byteLength(cb, 'utf8')).toBeLessThanOrEqual(64);
    }

    const cardFix = dmCallback('ev:card:7');

    await showEvent(cardFix.ctx, 7);
    expect(JSON.stringify(cardFix.telegram.mock.calls)).toContain('📣 Пост в чат');
    expect(JSON.stringify(cardFix.telegram.mock.calls)).toContain('🗑 Отменить');

    expect(broadcasts.prepare).not.toHaveBeenCalled();

    const renderedDefault = renderEvent({
      presentationVersion: 3,
      venue: sampleConfig.venues[0],
      settings: {
        ...sampleConfig.defaults,
        template: defaultEventTemplate,
        announcementTemplate: defaultAnnouncementTemplate,
      },
      date: '2099-10-10',
      endDate: '2099-10-10',
      startsAt: '2099-10-10T22:00:00.000Z',
      endsAt: '2099-10-11T03:00:00.000Z',
    });

    expect(renderedDefault).toContain('6:00 PM–11:00 PM');
    expect(renderedDefault).not.toContain('(по Торонто)');
  });
});

describe('QA Pass 2 regressions (P2-BUG-01..02, P2-UX-01..03)', () => {
  it('P2-BUG-01: supports {{address}} end-to-end in announcementTemplate validation, prompt, and rendering', () => {
    const custom = '📣 {{date}} в {{startTime}} — {{venue}} ({{address}})';

    expect(parseSettings({ announcementTemplate: custom })).toEqual({
      announcementTemplate: custom,
    });
    expect(() => parseSettings({ announcementTemplate: '📣 {{unknown}}' })).toThrow('{{address}}');
    expect(formFieldHint('announcementTemplate')).toContain('{{address}}');
    expect(formFieldHint('announcementTemplate')).toContain('{{date}}');
    expect(formFieldHint('announcementTemplate')).toContain('{{startTime}}');
    expect(formFieldHint('announcementTemplate')).toContain('{{venue}}');

    const rendered = renderAnnouncement({
      presentationVersion: 3,
      venue: { ...sampleConfig.venues[0], name: 'Soulful Hall', address: '50 High Park Ave' },
      settings: {
        ...sampleConfig.defaults,
        template: defaultEventTemplate,
        announcementTemplate: custom,
      },
      date: '2026-12-30',
      endDate: '2026-12-30',
      startsAt: '2026-12-30T23:00:00.000Z',
      endsAt: '2026-12-31T03:00:00.000Z',
    });

    expect(rendered).toContain('Среда, 30 декабря 2026');
    expect(rendered).toContain('6:00 PM');
    expect(rendered).toContain('Soulful Hall');
    expect(rendered).toContain('50 High Park Ave');

    const noAddressRendered = renderAnnouncement({
      presentationVersion: 3,
      venue: { ...sampleConfig.venues[0], name: 'Soulful Hall', address: '' },
      settings: {
        ...sampleConfig.defaults,
        template: defaultEventTemplate,
        announcementTemplate: '📍 {{venue}} {{address}}',
      },
      date: '2026-12-30',
      endDate: '2026-12-30',
      startsAt: '2026-12-30T23:00:00.000Z',
      endsAt: '2026-12-31T03:00:00.000Z',
    });

    expect(noAddressRendered).toBe('📍 Soulful Hall ');
  });

  it('P2-BUG-02: immediately displays built-in default on resetfield:announcementTemplate instead of stale DB custom value', async () => {
    const staleCustom = 'CUSTOM [QA-TEST] STALE ANNOUNCEMENT';

    jest.mocked(eventDrafts.configuration).mockResolvedValue({
      ...sampleConfig,
      defaults: { ...sampleConfig.defaults, announcementTemplate: staleCustom },
    });

    const sessionWithCustom: AdminSession = {
      ...baseSession,
      form: {
        kind: 'defaults',
        field: null,
        advanced: true,
        values: { ...sampleConfig.defaults, announcementTemplate: staleCustom },
      },
    };

    jest.mocked(adminSessions.load).mockResolvedValue(sessionWithCustom);
    const resetFix = dmCallback(`ui:${TOKEN}:resetfield:announcementTemplate`, sessionWithCustom);

    await personalCallback(resetFix.ctx);
    const out = JSON.stringify(resetFix.telegram.mock.calls);

    expect(out).toContain('Значение сброшено по умолчанию');
    expect(out).toContain('Регистрация открыта!');
    expect(out).toContain('(по умолчанию)');
    expect(out).not.toContain(staleCustom);
    expect(out).not.toContain('Сбросить текст анонса');
    expect(out).toContain('Проверить и сохранить');
  });

  it('P2-UX-01: DM player actions update card immediately without blocking on slow group refresh or redundant panel saves', async () => {
    let releaseGroupRefresh!: () => void;

    jest.mocked(updateAttendeeList).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseGroupRefresh = resolve;
        }),
    );

    jest.mocked(playerEvents.event).mockResolvedValue({
      id: 7,
      organisationId: 1,
      organisationName: 'Soulful Mafia',
      title: 'Пятничная мафия',
      startsAt: new Date('2099-10-10T22:00:00.000Z'),
      endsAt: new Date('2099-10-11T03:00:00.000Z'),
      venueName: '50 High Park Ave',
      address: '50 High Park Ave',
      parking: '',
      contact: '',
      price: 20,
      currency: 'CAD',
      payment: '',
      date: '2099-10-10',
      endDate: '2099-10-10',
      startTime: '18:00',
      endTime: '23:00',
      description: 'Пятничная мафия',
      attendance: 1,
      maxAttendees: 4,
      registered: true,
      guestCount: 0,
      roster: [{ name: 'Дон Тест', guest: false }],
      chatId: '-100123',
      topicId: 0,
      messageId: '42',
      postLink: null,
    });

    jest.mocked(attendance.change).mockResolvedValue({
      status: 'changed',
      before: 0,
      after: 1,
      maxAttendees: 4,
      replayed: false,
    });

    const tap1 = dmCallback('p:a:r:7:ev:0');

    tap1.ctx.adminSession = { ...baseSession, panel_message_id: 10 };
    const tap1Promise = playerCallback(tap1.ctx);

    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    const out1 = JSON.stringify(tap1.telegram.mock.calls);

    expect(out1).toContain('answerCallbackQuery');
    expect(out1).toContain('editMessageText');
    expect(adminSessions.rememberPanel).not.toHaveBeenCalled();

    releaseGroupRefresh();
    await tap1Promise;

    const tap2 = dmCallback('p:a:g:7:ev:0');

    tap2.ctx.adminSession = { ...baseSession, panel_message_id: 10 };
    await playerCallback(tap2.ctx);

    expect(attendance.change).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(tap2.telegram.mock.calls)).toContain('+1 добавлен.');
  });

  it('P2-UX-02: template prompt accurately describes optional intro variables without calling them mandatory', () => {
    const hint = formFieldHint('template');

    expect(hint).not.toContain('Обязательные');
    expect(hint).not.toContain('{{hours}}');
    expect(hint).toContain('{{date}}');
    expect(hint).toContain('{{venue}}');
    expect(parseSettings({ template: 'Записываемся!' })).toEqual({ template: 'Записываемся!' });
  });

  it('P2-UX-03: hides preview/cancel on untouched club templates screen and rejects impossible dates without DST wording', async () => {
    const untouchedSession: AdminSession = {
      ...baseSession,
      form: {
        kind: 'defaults',
        field: null,
        advanced: false,
        dirty: false,
        values: { ...sampleConfig.defaults },
      },
    };

    jest.mocked(adminSessions.load).mockResolvedValue(untouchedSession);
    const openTemplates = dmCallback(`ui:${TOKEN}:advanced`, untouchedSession);

    await personalCallback(openTemplates.ctx);
    const untouchedOut = JSON.stringify(openTemplates.telegram.mock.calls);

    expect(untouchedOut).toContain('Шаблоны постов и анонсов');
    expect(untouchedOut).toContain('← Назад');
    expect(untouchedOut).not.toContain('Предпросмотр');
    expect(untouchedOut).not.toContain('Отмена');

    expect(() => resolveEventDate('99.99.2099', '2026-12-26')).toThrow('Некорректная дата');
    expect(() => resolveEventDate('99.99.2099', '2026-12-26')).not.toThrow('переводе часов');
    expect(() => resolveEventDate('31.04.2027', '2026-12-26')).toThrow('Некорректная дата');
    expect(() => resolveEventDate('31.04.2027', '2026-12-26')).not.toThrow('переводе часов');
    expect(() => torontoInstant('2027-03-14', '02:30')).toThrow('переводе часов');
  });
});
