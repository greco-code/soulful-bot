import { Bot, InlineKeyboard, type Transformer } from 'grammy';
import {
  groupChatCommands,
  privateChatCommands,
  registerBotCommands,
  setupBotCommands,
} from '../src/bot';
import { MessageText } from '../src/const/index';
import { adminSessions } from '../src/features/administration/adminSessions';
import { attendance } from '../src/features/attendance/attendance';
import { attendanceReviews } from '../src/features/attendance/attendanceReviews';
import {
  aiAttendance,
  aiAttendanceCallback,
} from '../src/features/attendance/commands/aiAttendance';
import { attendanceMessage } from '../src/features/attendance/commands/attendance';
import { organisations } from '../src/features/organisations/organisations';
import { playerCallback } from '../src/features/player/commands/playerMenu';
import { playerEvents } from '../src/features/player/playerEvents';
import type {
  PlayerEventDetails,
  PlayerEventSummary,
} from '../src/features/player/playerEventService';
import {
  renderMyRegistrations,
  renderNicknameDeleteConfirm,
  renderNicknamePrompt,
  renderNicknameScreen,
  renderPlayerEventCard,
  renderPlayerHelp,
  renderPlayerHome,
  renderUpcomingEvents,
} from '../src/features/player/playerPresentation';
import { playerProfiles } from '../src/features/profiles/playerProfiles';
import { interpretEvent } from '../src/ai/gemini';
import { logger } from '../src/utils/logger';
import { menuMessage, recoverStalePanel } from '../src/utils/menuMessage';
import { updateAttendeeList } from '../src/utils/updateList';
import { botInfo, callback, context, destination, message, user } from './fixtures';

jest.mock('../src/utils/updateList', () => ({ updateAttendeeList: jest.fn() }));
jest.mock('../src/ai/gemini', () => ({ interpretEvent: jest.fn() }));

const sampleSummary: PlayerEventSummary = {
  id: 42,
  organisationId: 1,
  organisationName: 'Soulful Mafclub',
  startsAt: new Date('2099-12-28T22:00:00Z'),
  endsAt: new Date('2099-12-29T03:00:00Z'),
  venueName: '50 High Park Ave',
  description: 'Игровой вечер',
  attendance: 14,
  maxAttendees: 25,
  registered: true,
  guestCount: 1,
};

const sampleDetails: PlayerEventDetails = {
  ...sampleSummary,
  chatId: '-100123456',
  topicId: 5,
  messageId: '777',
  address: '50 High Park Ave, Toronto',
  parking: 'Гостевая парковка у входа',
  contact: '@host',
  price: 20,
  currency: 'CAD',
  payment: 'E-transfer ${{price}} {{currency}} на club@example.test',
  date: '2099-12-28',
  endDate: '2099-12-28',
  startTime: '17:00',
  endTime: '22:00',
  postLink: 'https://t.me/c/123456/5/777',
};

function allCallbackData(keyboard: InlineKeyboard): string[] {
  return keyboard.inline_keyboard
    .flat()
    .map((btn) => ('callback_data' in btn ? btn.callback_data : ''))
    .filter(Boolean);
}

function privateCallback(data: string, actorId = 123) {
  return context({
    update_id: 10,
    callback_query: {
      id: 'cb-player',
      from: { ...user, id: actorId },
      chat_instance: 'private',
      data,
      message: {
        message_id: 55,
        date: 0,
        chat: { id: actorId, type: 'private', first_name: 'Test' },
        text: 'Panel',
      },
    },
  });
}

beforeEach(() => {
  jest.mocked(playerProfiles.get).mockResolvedValue({
    nickname: 'Vesper',
    input_message_id: null,
    input_expires_at: null,
  });
  jest.mocked(organisations.list).mockResolvedValue([]);
  jest.mocked(organisations.isAppAdmin).mockResolvedValue(false);
  jest.mocked(organisations.canManage).mockResolvedValue(false);
  jest.mocked(organisations.resolve).mockResolvedValue(destination);
  jest.mocked(playerEvents.homeSummary).mockResolvedValue({
    clubTitle: 'Soulful Mafclub',
    registeredCount: 1,
    nextEvent: sampleSummary,
  });
  jest.mocked(playerEvents.upcoming).mockResolvedValue({
    items: [sampleSummary],
    hasNext: false,
  });
  jest.mocked(playerEvents.myRegistrations).mockResolvedValue({
    items: [sampleSummary],
    hasNext: false,
  });
  jest.mocked(playerEvents.event).mockResolvedValue(sampleDetails);
  jest.mocked(updateAttendeeList).mockResolvedValue(undefined);
});

describe('setMyCommands startup registration', () => {
  it('registers scoped commands for private chats and group chats', async () => {
    const setMyCommands = jest.fn(async () => true as const);

    await registerBotCommands({ setMyCommands });

    expect(setMyCommands).toHaveBeenCalledTimes(2);
    expect(setMyCommands).toHaveBeenNthCalledWith(1, privateChatCommands, {
      scope: { type: 'all_private_chats' },
    });
    expect(setMyCommands).toHaveBeenNthCalledWith(2, groupChatCommands, {
      scope: { type: 'all_group_chats' },
    });
    expect(privateChatCommands.map((c) => c.command)).toEqual([
      'start',
      'menu',
      'events',
      'profile',
      'help',
    ]);
    expect(groupChatCommands.map((c) => c.command)).toEqual(['help']);
  });

  it('logs a non-fatal warning if Telegram rejects setMyCommands', async () => {
    const setMyCommands = jest.fn(async () => {
      throw new Error('Telegram 429');
    });

    await expect(registerBotCommands({ setMyCommands })).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledTimes(2);
  });
});

describe('menuMessage cleanup and stale panel recovery', () => {
  it('preserves explicit button labels without rewriting Меню to ← Назад', async () => {
    const { ctx, telegram } = callback('ev:card:7');

    await menuMessage(
      ctx,
      'Preview',
      new InlineKeyboard().text('← Назад', 'ev:card:7').text('Меню', 'ui:tok:home'),
    );

    const calls = telegram.mock.calls as unknown[][];

    const payload = calls[0][2] as {
      reply_markup: { inline_keyboard: { text: string }[][] };
    };

    expect(payload.reply_markup.inline_keyboard[0].map((b) => b.text)).toEqual(['← Назад', 'Меню']);
  });

  it('does not send remove_keyboard on /start in private chat', async () => {
    const { ctx, telegram } = context({
      update_id: 1,
      message: {
        message_id: 10,
        date: 0,
        from: user,
        chat: { id: 123, type: 'private', first_name: 'Test' },
        text: '/start',
      },
    });

    await menuMessage(ctx, 'Home', new InlineKeyboard().text('События', 'ui:tok:events'));
    expect(JSON.stringify(telegram.mock.calls)).not.toContain('remove_keyboard');
  });

  it('answers stale callbacks with a toast and inline Открыть меню recovery button', async () => {
    const { ctx, telegram } = privateCallback('ui:stale:events');

    await recoverStalePanel(ctx);

    expect(telegram).toHaveBeenCalledWith(
      expect.anything(),
      'answerCallbackQuery',
      expect.objectContaining({ text: 'Меню обновилось' }),
      undefined,
    );
    expect(telegram).toHaveBeenCalledWith(
      expect.anything(),
      'sendMessage',
      expect.objectContaining({
        reply_markup: expect.objectContaining({
          inline_keyboard: [[{ text: '🏠 Открыть меню', callback_data: 'nav:home' }]],
        }),
      }),
      undefined,
    );
  });
});

describe('role-aware /help and non-admin group /start & /menu', () => {
  function makeBot() {
    const instance = new Bot('999:test-only', { botInfo });

    const calls = jest.fn(
      async (_prev: unknown, _method: string, payload: Record<string, unknown>) => ({
        ok: true as const,
        result: { ...message, message_id: 88, text: String(payload.text ?? ''), from: botInfo },
      }),
    );

    instance.api.config.use(calls as Transformer);
    setupBotCommands(instance);

    return { instance, calls };
  }

  it('never leaks Soufult typo or /event instruction in Welcome or Help', () => {
    expect(MessageText.Welcome).not.toContain('Soufult');
    expect(MessageText.Welcome).not.toMatch(/\/event\b/);
    expect(MessageText.Help).not.toMatch(/\/event\b/);
    expect(MessageText.Help).not.toContain('/org_create');
    expect(MessageText.Help).not.toContain('/destination_bind');
    expect(MessageText.Help).not.toContain('JSON');
  });

  it('shows player-only /help with Back button in DM for regular players', async () => {
    const { instance, calls } = makeBot();

    jest.mocked(adminSessions.load).mockResolvedValue({
      actor_id: '123',
      chat_id: '123',
      organisation_id: null,
      token: 'tok',
      revision: 1,
      form: null,
      form_expires_at: null,
    });

    await instance.handleUpdate({
      update_id: 1,
      message: {
        message_id: 10,
        date: 0,
        chat: { id: 123, type: 'private', first_name: 'Test' },
        from: user,
        text: '/help',
        entities: [{ type: 'bot_command', offset: 0, length: 5 }],
      },
    });

    const out = JSON.stringify(calls.mock.calls);

    expect(out).toContain('Как пользоваться Soulful Bot');
    expect(out).toContain('p:home');
    expect(out).not.toContain('/org_create');
    expect(out).not.toContain('/event_preview');
    expect(out).not.toContain('/addPlayer');
  });

  it('shows concise player-only /help in non-admin groups even when an admin runs it', async () => {
    const { instance, calls } = makeBot();

    jest.mocked(organisations.canManage).mockResolvedValue(true);
    jest.mocked(organisations.resolve).mockResolvedValue({
      ...destination,
      purposes: ['registrations'],
    });

    await instance.handleUpdate({
      update_id: 2,
      message: {
        ...message,
        text: '/help',
        entities: [{ type: 'bot_command', offset: 0, length: 5 }],
      },
    });

    const out = JSON.stringify(calls.mock.calls);

    expect(out).toContain('Как пользоваться Soulful Bot');
    expect(out).not.toContain('/org_create');
    expect(out).not.toContain('/event_preview');
    expect(out).not.toContain('/addPlayer');
  });

  it('does not instruct regular players to run /event on /start or /menu in non-admin groups', async () => {
    const { instance, calls } = makeBot();

    jest.mocked(organisations.resolve).mockResolvedValue({
      ...destination,
      purposes: ['registrations'],
    });

    for (const cmd of ['/start', '/menu']) {
      calls.mockClear();
      await instance.handleUpdate({
        update_id: 3,
        message: {
          ...message,
          text: cmd,
          entities: [{ type: 'bot_command', offset: 0, length: cmd.length }],
        },
      });

      const out = JSON.stringify(calls.mock.calls);

      expect(out).toContain('Soulful Bot');
      expect(out).not.toContain('Soufult');
      expect(out).not.toContain('/event');
    }
  });
});

describe('Player DM presentation & callback_data limits', () => {
  it('renders Player Home with club title, nickname, next game, and admin toggle only for admins', () => {
    const regular = renderPlayerHome(
      'Алексей',
      null,
      { clubTitle: 'Soulful Mafclub', registeredCount: 2, nextEvent: sampleSummary },
      false,
    );

    expect(regular.text).toContain('Soulful Mafclub');
    expect(regular.text).toContain('используется имя Telegram');
    expect(regular.text).toContain('50 High Park Ave');
    expect(regular.text).toContain('14/25');
    expect(allCallbackData(regular.keyboard)).not.toContain('profile:menu');

    const adminView = renderPlayerHome(
      'Алексей',
      'Vesper',
      { clubTitle: 'Soulful Mafclub', registeredCount: 2, nextEvent: sampleSummary },
      true,
    );

    expect(adminView.text).toContain('Vesper');
    expect(allCallbackData(adminView.keyboard)).toContain('profile:menu');
  });

  it('renders paginated upcoming games with ✅ badge and My Registrations with guest count', () => {
    const upcoming = renderUpcomingEvents([sampleSummary], 1, true);
    const buttons = upcoming.keyboard.inline_keyboard.flat();

    expect(buttons[0].text).toContain('✅');
    expect(buttons.some((b) => b.text === '← Пред.')).toBe(true);
    expect(buttons.some((b) => b.text === 'След. →')).toBe(true);

    const mine = renderMyRegistrations([sampleSummary], 0, false);

    expect(mine.keyboard.inline_keyboard[0][0].text).toContain('(+1)');
  });

  it('renders Player Event Card with all details and switches buttons by registration status', () => {
    const registeredCard = renderPlayerEventCard(sampleDetails, 'ev', 0);

    expect(registeredCard.text).toContain('50 High Park Ave, Toronto');
    expect(registeredCard.text).toContain('Гостевая парковка у входа');
    expect(registeredCard.text).toContain('$20 CAD');
    expect(registeredCard.text).toContain('E-transfer $20 CAD на club@example.test');
    expect(registeredCard.text).toContain('14/25');
    expect(registeredCard.text).toContain('Вы записаны · гостей: 1');
    expect(registeredCard.text).toContain('https://t.me/c/123456/5/777');

    const regButtons = registeredCard.keyboard.inline_keyboard.flat().map((b) => b.text);

    expect(regButtons).toContain('➕ +1');
    expect(regButtons).toContain('➖ -1');
    expect(regButtons).toContain('🚫 Отменить запись');
    expect(regButtons).toContain('🔄 Обновить');
    expect(regButtons).toContain('← Назад');
    expect(regButtons).not.toContain('👍 Записаться');

    const unregisteredCard = renderPlayerEventCard(
      { ...sampleDetails, registered: false, guestCount: 0 },
      'h',
      0,
    );

    expect(unregisteredCard.text).toContain('Вы не записаны');
    expect(unregisteredCard.keyboard.inline_keyboard.flat().map((b) => b.text)).toContain(
      '👍 Записаться',
    );
  });

  it('keeps every player callback_data strictly <= 64 bytes', () => {
    const keyboards = [
      renderPlayerHome(
        'Test',
        'Vesper',
        { clubTitle: 'Soulful Mafclub', registeredCount: 99, nextEvent: sampleSummary },
        true,
      ).keyboard,
      renderUpcomingEvents([{ ...sampleSummary, id: 999999999 }], 99, true).keyboard,
      renderMyRegistrations([{ ...sampleSummary, id: 999999999 }], 99, true).keyboard,
      renderPlayerEventCard({ ...sampleDetails, id: 999999999 }, 'ev', 99).keyboard,
      renderPlayerEventCard({ ...sampleDetails, id: 999999999, registered: false }, 'my', 99)
        .keyboard,
      renderNicknameScreen('Vesper').keyboard,
      renderNicknamePrompt().keyboard,
      renderNicknameDeleteConfirm('Vesper').keyboard,
      renderPlayerHelp().keyboard,
    ];

    for (const kb of keyboards) {
      for (const data of allCallbackData(kb)) {
        expect(Buffer.byteLength(data, 'utf8')).toBeLessThanOrEqual(64);
      }
    }
  });
});

describe('Player DM callback flows', () => {
  it('registers from DM, calls AttendanceService, refreshes group roster, and updates card in place', async () => {
    jest.mocked(attendance.change).mockResolvedValue({
      status: 'changed',
      before: 14,
      after: 15,
      maxAttendees: 25,
      replayed: false,
    });
    const { ctx, telegram } = privateCallback('p:a:r:42:ev:0');

    await playerCallback(ctx);

    expect(attendance.change).toHaveBeenCalledWith(
      expect.objectContaining({
        organisationId: 1,
        eventId: 42,
        actorId: 123,
        source: { chatId: -100123456, topicId: 5, messageId: 777 },
        action: expect.objectContaining({ kind: 'register' }),
      }),
    );
    expect(updateAttendeeList).toHaveBeenCalledWith(ctx, 42, -100123456, 777, 1);
    expect(telegram).toHaveBeenCalledWith(
      expect.anything(),
      'editMessageText',
      expect.objectContaining({ chat_id: 123, message_id: 55 }),
      undefined,
    );
  });

  it('edits panel in place for nickname edit (no force_reply) and confirms 2-step delete', async () => {
    const edit = privateCallback('p:nick:edit');

    await playerCallback(edit.ctx);
    expect(playerProfiles.prompt).toHaveBeenCalledWith(123, 55);
    expect(JSON.stringify(edit.telegram.mock.calls)).not.toContain('force_reply');
    expect(JSON.stringify(edit.telegram.mock.calls)).toContain('✖ Отмена');

    const delAsk = privateCallback('p:nick:del');

    await playerCallback(delAsk.ctx);
    expect(playerProfiles.save).not.toHaveBeenCalled();
    expect(JSON.stringify(delAsk.telegram.mock.calls)).toContain('p:nick:delok');

    const delConfirm = privateCallback('p:nick:delok');

    jest.mocked(playerProfiles.get).mockResolvedValueOnce({
      nickname: null,
      input_message_id: null,
      input_expires_at: null,
    });
    await playerCallback(delConfirm.ctx);
    expect(playerProfiles.save).toHaveBeenCalledWith(123, null);
    expect(JSON.stringify(delConfirm.telegram.mock.calls)).toContain('✅ Ник удалён');
  });
});

describe('Group signup toasts and AI attendance inline buttons', () => {
  it('formats guest-cancellation and full-capacity toasts accurately', () => {
    expect(
      attendanceMessage(
        { status: 'changed', before: 5, after: 2, maxAttendees: 25, replayed: false },
        'unregister',
      ),
    ).toBe('Запись и ваши гости (+2) отменены.');

    expect(
      attendanceMessage(
        { status: 'changed', before: 5, after: 4, maxAttendees: 25, replayed: false },
        'unregister',
      ),
    ).toBe(MessageText.RSVCanceled);

    expect(
      attendanceMessage(
        { status: 'full', before: 25, after: 25, maxAttendees: 25, replayed: false },
        'register',
      ),
    ).toBe('Места закончились (25/25).');
  });

  it('sends inline event-selection buttons when multiple upcoming games are ambiguous', async () => {
    const reviewId = '00000000-0000-4000-8000-000000000099';

    jest.mocked(attendanceReviews.get).mockResolvedValue(undefined);
    jest.mocked(attendanceReviews.events).mockResolvedValue([
      {
        id: 1,
        revision: 0,
        venue: 'Hall',
        starts_at: null,
        ends_at: null,
        chat_id: '-100123',
        topic_id: 5,
        message_id: 77,
      },
      {
        id: 2,
        revision: 0,
        venue: 'Club',
        starts_at: null,
        ends_at: null,
        chat_id: '-100123',
        topic_id: 5,
        message_id: 78,
      },
    ]);
    jest.mocked(attendanceReviews.prepare).mockResolvedValue({
      id: reviewId,
      request: '@test_bot запиши меня',
      event_id: null,
      event_revision: null,
      message_id: null,
      target_id: null,
      action: { kind: 'register', name: 'Test' },
    });
    jest.mocked(interpretEvent).mockResolvedValue({
      action: 'attendance',
      attendance: { kind: 'register' },
      eventRef: null,
      venueRef: null,
      date: null,
      endDate: null,
      startTime: null,
      endTime: null,
      missing: null,
    });

    const fixture = context({
      update_id: 20,
      message: {
        ...message,
        from: user,
        text: '@test_bot запиши меня',
        entities: [{ type: 'mention', offset: 0, length: 9 }],
      },
    });

    fixture.ctx.adminSession = undefined;
    fixture.ctx.adminActor = undefined;
    fixture.ctx.destination = { ...destination, purposes: ['registrations'] };

    await aiAttendance({ apiKey: 'synthetic', model: 'gemini-3.5-flash-lite' })(
      fixture.ctx,
      jest.fn(),
    );

    const out = JSON.stringify(fixture.telegram.mock.calls);

    expect(out).toContain(`aiatt:e:${reviewId}:1`);
    expect(out).toContain(`aiatt:e:${reviewId}:2`);
    expect(out).toContain(`aiatt:n:${reviewId}`);
    expect(Buffer.byteLength(`aiatt:e:${reviewId}:1`, 'utf8')).toBeLessThanOrEqual(64);
  });

  it('rejects foreign-user taps on AI attendance inline buttons without modifying DB or message', async () => {
    const reviewId = '00000000-0000-4000-8000-000000000099';

    jest.mocked(attendanceReviews.lookup).mockResolvedValue({
      id: reviewId,
      actor_id: '123',
      organisation_id: 1,
      chat_id: '-100123',
      topic_id: 5,
      admin_source: false,
      request: 'запиши меня',
      message_id: '10',
      event_id: 1,
      event_revision: 0,
      target_id: null,
      action: { kind: 'register', name: 'Test' },
    });

    const foreign = callback(`aiatt:y:${reviewId}`);

    foreign.ctx.callbackQuery!.from = { ...user, id: 9999, first_name: 'Intruder' };

    await aiAttendanceCallback(foreign.ctx);

    expect(attendance.change).not.toHaveBeenCalled();
    expect(attendanceReviews.cancel).not.toHaveBeenCalled();
    expect(foreign.telegram).toHaveBeenCalledWith(
      expect.anything(),
      'answerCallbackQuery',
      expect.objectContaining({ text: 'Подтвердить может только автор запроса.' }),
      undefined,
    );
    expect(foreign.telegram).not.toHaveBeenCalledWith(
      expect.anything(),
      'editMessageText',
      expect.anything(),
      undefined,
    );
  });

  it('executes actor confirmation via inline button, refreshes roster, and edits message in place', async () => {
    const reviewId = '00000000-0000-4000-8000-000000000099';

    jest.mocked(attendanceReviews.lookup).mockResolvedValue({
      id: reviewId,
      actor_id: '123',
      organisation_id: 1,
      chat_id: '-100123',
      topic_id: 5,
      admin_source: false,
      request: 'запиши меня',
      message_id: '10',
      event_id: 1,
      event_revision: 0,
      target_id: null,
      action: { kind: 'register', name: 'Test' },
    });
    jest.mocked(attendanceReviews.events).mockResolvedValue([
      {
        id: 1,
        revision: 0,
        venue: 'Hall',
        starts_at: null,
        ends_at: null,
        chat_id: '-100123',
        topic_id: 5,
        message_id: 77,
      },
    ]);
    jest.mocked(attendance.change).mockResolvedValue({
      status: 'changed',
      before: 0,
      after: 1,
      maxAttendees: 25,
      replayed: false,
    });

    const own = callback(`aiatt:y:${reviewId}`);

    await aiAttendanceCallback(own.ctx);

    expect(attendance.change).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 1,
        actorId: 123,
        requestKey: `ai-attendance:${reviewId}`,
      }),
    );
    expect(updateAttendeeList).toHaveBeenCalledWith(own.ctx, 1, -100123, 77, 1);
    expect(own.telegram).toHaveBeenCalledWith(
      expect.anything(),
      'editMessageText',
      expect.objectContaining({ text: expect.stringContaining(MessageText.RSVPConfirmed) }),
      undefined,
    );
    expect(own.telegram).not.toHaveBeenCalledWith(
      expect.anything(),
      'sendMessage',
      expect.anything(),
      undefined,
    );
  });
});

describe('UX Audit Regressions (Admin Draft + Nickname, Stale Profile Review, Stale Player Event)', () => {
  it('allows an admin with an unfinished non-field event draft to save their nickname via plain text in DM', async () => {
    const { handlePendingProfileInput } =
      await import('../src/features/profiles/commands/playerProfile');

    jest.mocked(playerProfiles.get).mockResolvedValue({
      nickname: null,
      input_message_id: '55',
      input_expires_at: new Date(Date.now() + 60_000),
      ai_review: null,
    });
    jest.mocked(playerProfiles.submit).mockResolvedValue(true);

    const fixture = context({
      update_id: 901,
      message: {
        message_id: 56,
        date: 0,
        chat: { id: 123, type: 'private', first_name: 'Test' },
        from: user,
        text: 'Vesper',
      },
    });

    fixture.ctx.adminSession = {
      actor_id: '123',
      chat_id: '123',
      organisation_id: 1,
      token: 'abcd1234abcd1234',
      revision: 1,
      form: { kind: 'event', field: null, values: { venue: 'Hall' }, dirty: true },
      form_expires_at: null,
      panel_message_id: 55,
    };

    const handled = await handlePendingProfileInput(fixture.ctx);

    expect(handled).toBe(true);
    expect(playerProfiles.submit).toHaveBeenCalledWith(123, 55, 'Vesper');
  });

  it('answers stale AI profile review callback once with error toast instead of double-answering', async () => {
    const { profileCallback } = await import('../src/features/profiles/commands/playerProfile');

    jest.mocked(playerProfiles.resolveAiReview).mockResolvedValue(false);

    const fixture = context({
      update_id: 902,
      callback_query: {
        id: 'cb-stale-prof',
        from: user,
        chat_instance: 'test',
        data: 'profile:yes:00000000-0000-4000-8000-000000000001',
        message: {
          message_id: 10,
          date: 0,
          chat: { id: 123, type: 'private', first_name: 'Test' },
          text: 'preview',
        },
      },
    });

    await profileCallback(fixture.ctx);

    const ackCalls = (fixture.telegram.mock.calls as unknown[][]).filter(
      (c) => c[1] === 'answerCallbackQuery',
    );

    expect(ackCalls).toHaveLength(1);
    expect(String((ackCalls[0][2] as { text?: string }).text)).toContain('устарел');
  });

  it('recovers gracefully with toast + list when player taps refresh or opens an ended event card', async () => {
    jest.mocked(playerEvents.event).mockResolvedValue(null);
    jest.mocked(playerEvents.upcoming).mockResolvedValue({ items: [], hasNext: false });

    const refresh = context({
      update_id: 903,
      callback_query: {
        id: 'cb-ended',
        from: user,
        chat_instance: 'test',
        data: 'p:a:f:99:ev:0',
        message: {
          message_id: 10,
          date: 0,
          chat: { id: 123, type: 'private', first_name: 'Test' },
          text: 'old card',
        },
      },
    });

    await playerCallback(refresh.ctx);

    const ackCalls = (refresh.telegram.mock.calls as unknown[][]).filter(
      (c) => c[1] === 'answerCallbackQuery',
    );

    expect(ackCalls).toHaveLength(1);
    expect((ackCalls[0][2] as { text?: string }).text).toBe('Игра недоступна или уже завершилась.');
    expect(refresh.telegram).toHaveBeenCalledWith(
      expect.anything(),
      'editMessageText',
      expect.objectContaining({ text: expect.stringContaining('Ближайшие игры') }),
      undefined,
    );
  });
});
