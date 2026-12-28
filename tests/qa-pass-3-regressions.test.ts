import type { Pool } from 'pg';
import type { Api, Transformer } from 'grammy';
import type { InlineKeyboardButton } from 'grammy/types';
import { Api as GrammyApi } from 'grammy';
import type { BotContext } from '../src/types/index';
import type { AdminSession } from '../src/features/administration/adminSessionService';
import type { EventCard } from '../src/features/events/eventDiscoveryService';
import { quickDateChips } from '../src/features/administration/commands/quickSchedule';
import { renderRoster } from '../src/features/delivery/rosterPresentation';
import { DeliveryWorker } from '../src/features/delivery/deliveryWorker';
import { PublicationService } from '../src/features/delivery/publicationService';
import {
  matchDirectCancelEventRequest,
  parseDateAndVenueFromMessageText,
  parseEventIdFromMessageText,
} from '../src/features/events/replyEventResolver';
import { eventLabel } from '../src/features/events/eventDiscoveryValues';
import { eventIntent } from '../src/ai/eventIntent';
import { toAdminAction } from '../src/features/administration/adminActions';
import { renderPlayerHome, renderPlayerEventCard } from '../src/features/player/playerPresentation';

jest.mock('../src/features/organisations/organisations', () => ({
  organisations: {
    list: jest.fn().mockResolvedValue([{ id: 1, name: 'Soulful' }]),
    isAppAdmin: jest.fn().mockResolvedValue(false),
    canManage: jest.fn().mockResolvedValue(true),
    destinations: jest.fn().mockResolvedValue([]),
  },
}));
jest.mock('../src/features/administration/adminSessions', () => ({
  adminSessions: {
    load: jest.fn(),
    change: jest.fn(),
    rememberPanel: jest.fn(),
    rememberAiMessage: jest.fn(),
    people: jest.fn().mockResolvedValue([]),
  },
}));
jest.mock('../src/features/events/eventDrafts', () => ({
  eventDrafts: {
    configuration: jest.fn(),
    prepare: jest.fn(),
    confirm: jest.fn(),
    editable: jest.fn(),
    cancelEvent: jest.fn(),
  },
}));
jest.mock('../src/features/events/eventDiscovery', () => ({
  eventDiscovery: {
    list: jest.fn().mockResolvedValue([]),
    event: jest.fn(),
    mapping: jest.fn(),
    saveCard: jest.fn(),
    lookup: jest.fn().mockResolvedValue(null),
  },
}));
jest.mock('../src/features/delivery/publications', () => ({
  publications: {
    publish: jest.fn().mockResolvedValue({ destinations: [], pins: [] }),
    status: jest.fn().mockResolvedValue({ destinations: [], pins: [] }),
  },
}));
jest.mock('../src/features/delivery/notifications', () => ({
  notifications: {
    configure: jest.fn().mockResolvedValue({
      defaults: {
        announcement: { enabled: true },
        minimum_reached: { enabled: false },
        below_minimum: { enabled: false },
      },
      overrides: {},
    }),
  },
}));
jest.mock('../src/features/delivery/pins', () => ({
  pins: {
    configure: jest.fn().mockResolvedValue({ defaults: {}, overrides: {} }),
  },
}));
jest.mock('../src/features/attendance/attendance', () => ({
  attendance: {
    change: jest.fn(),
    guestCount: jest.fn().mockResolvedValue(0),
  },
}));
jest.mock('../src/features/delivery/deliveryWake', () => ({
  wakeDeliveries: jest.fn(),
}));
jest.mock('../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { adminSessions } from '../src/features/administration/adminSessions';
import { eventDrafts } from '../src/features/events/eventDrafts';
import { eventDiscovery } from '../src/features/events/eventDiscovery';
import { publications } from '../src/features/delivery/publications';
import { attendance } from '../src/features/attendance/attendance';
import { wakeDeliveries } from '../src/features/delivery/deliveryWake';
import { dispatch } from '../src/features/administration/menu/actions';
import { showForm } from '../src/features/administration/menu/forms';
import { showNotifications } from '../src/features/administration/menu/screens';
import { formNotifications } from '../src/features/delivery/commands/deliveryMenu';
import { showEvent } from '../src/features/events/commands/eventDiscovery';
import { handleCallbackQuery } from '../src/features/attendance/commands/callback_query';
import { DraftInputError } from '../src/utils/input';

const TOKEN = 'abcd1234abcd1234';

const baseSession: AdminSession = {
  actor_id: '123',
  chat_id: '123',
  topic_id: 0,
  organisation_id: 1,
  token: TOKEN,
  revision: 1,
  form: null,
  form_expires_at: null,
  panel_message_id: 10,
  panel_expires_at: new Date('2099-01-01T00:00:00Z'),
  event_list: null,
};

const sampleConfig = {
  revision: 1,
  defaultVenueId: 1,
  defaults: {
    price: 20,
    currency: 'CAD',
    payment: 'e-transfer',
    min: 8,
    max: 14,
    startTime: '17:00',
    endTime: '22:00',
    template: '',
    announcementTemplate: '',
    announcementLink: true,
  },
  venues: [
    {
      id: 1,
      name: '50 High Park Ave',
      address: '50 High Park Ave',
      parking: '',
      contact: '',
      aliases: [],
      defaults: {},
    },
  ],
  destinations: [
    {
      id: 10,
      chat_id: '-1001234567890',
      topic_id: 5,
      chat_title: 'Soulful Main',
      name: 'Регистрация',
      purposes: ['registrations'],
      is_private: false,
    },
  ],
};

function makeCtx(overrides: Partial<BotContext> = {}) {
  const telegram = jest.fn(async (_prev, method, payload) => {
    if (method === 'sendMessage') {
      return {
        ok: true,
        result: {
          message_id: 25,
          chat: { id: Number((payload as { chat_id?: number }).chat_id ?? 123), type: 'private' },
          date: 1,
          text: (payload as { text?: string }).text ?? '',
        },
      };
    }

    return { ok: true, result: true };
  }) as unknown as jest.MockedFunction<Transformer>;

  const api = new GrammyApi('1:test');

  api.config.use(telegram);

  const ctx = {
    api,
    me: { id: 999, is_bot: true, first_name: 'Bot', username: 'soulful_bot' },
    from: { id: 123, is_bot: false, first_name: 'George', username: 'george' },
    chat: { id: 123, type: 'private' },
    adminSession: baseSession,
    adminActor: {
      actorId: 123,
      organisationId: 1,
      chatId: 123,
      topicId: 0,
      privateChat: true,
    },
    update: { update_id: 100 },
    reply: jest.fn(async (text: string, extra?: Record<string, unknown>) =>
      api.sendMessage(123, text, extra as never),
    ),
    answerCallbackQuery: jest.fn(async (extra?: Record<string, unknown>) =>
      api.answerCallbackQuery('cb-1', extra as never),
    ),
    ...overrides,
  } as unknown as BotContext;

  return { ctx, telegram };
}

function extractKeyboards(telegram: jest.MockedFunction<Transformer>): InlineKeyboardButton[][][] {
  const boards: InlineKeyboardButton[][][] = [];

  for (const call of telegram.mock.calls) {
    const payload = call[2] as {
      reply_markup?: { inline_keyboard?: InlineKeyboardButton[][] };
    };

    if (payload?.reply_markup?.inline_keyboard) {
      boards.push(payload.reply_markup.inline_keyboard);
    }
  }

  return boards;
}

function assertMobileRowLengths(
  keyboard: InlineKeyboardButton[][],
  maxMultiColChars = 16,
  screen = '',
): void {
  for (const row of keyboard) {
    if (row.length >= 2) {
      for (const btn of row) {
        const len = [...btn.text].length;

        expect({
          screen,
          button: btn.text,
          length: len,
          withinLimit: len <= maxMultiColChars,
        }).toEqual({
          screen,
          button: btn.text,
          length: len,
          withinLimit: true,
        });
      }
    }
  }
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(eventDrafts.configuration).mockResolvedValue(sampleConfig as never);
  jest.mocked(adminSessions.change).mockImplementation(async (session, patch) => ({
    ...session,
    ...(patch.form !== undefined ? { form: patch.form } : {}),
  }));
});

describe('Change 1: Mobile-friendly short button labels + primary Publish/Save action', () => {
  it('renders unmistakable Publish button on Create Game and Save button on Edit Game with mobile-safe 2-col labels', async () => {
    const createSession: AdminSession = {
      ...baseSession,
      form: {
        kind: 'event',
        field: null,
        dirty: true,
        values: { venue: '50 High Park Ave', venueId: 1, date: '2099-10-11' },
      },
    };
    const createCtx = makeCtx({ adminSession: createSession });

    await showForm(createCtx.ctx, createSession);
    const createBoard = extractKeyboards(createCtx.telegram)[0];
    const createTexts = createBoard.flat().map((b) => b.text);

    expect(createTexts).toContain('📣 Опубликовать');
    expect(createTexts).toContain('👁 Превью');
    expect(createTexts).toContain('💾 Черновик');
    expect(createTexts).toContain('📍 Площадка');
    expect(createTexts).toContain('🕐 Время');
    expect(createTexts).not.toContain('📍 Сменить площадку');
    assertMobileRowLengths(createBoard, 16, 'Create Game');

    const editSession: AdminSession = {
      ...baseSession,
      form: {
        kind: 'edit',
        field: null,
        dirty: true,
        values: { eventId: 7, venue: '50 High Park Ave', venueId: 1, date: '2099-10-11' },
      },
    };
    const editCtx = makeCtx({ adminSession: editSession });

    await showForm(editCtx.ctx, editSession);
    const editBoard = extractKeyboards(editCtx.telegram)[0];
    const editTexts = editBoard.flat().map((b) => b.text);

    expect(editTexts).toContain('💾 Сохранить');
    expect(editTexts).toContain('👁 Превью');
    assertMobileRowLengths(editBoard, 16, 'Edit Game');
  });

  it('directly prepares, confirms, and publishes when pressing Publish/Save (publishnow)', async () => {
    const sampleEvent: EventCard = {
      id: 42,
      revision: 1,
      starts_at: new Date('2099-10-11T21:00:00Z'),
      ends_at: new Date('2099-10-12T02:00:00Z'),
      venue: '50 High Park Ave',
      description: 'Мафия',
      max_attendees: 14,
      attendance: 0,
      registration_deleted: false,
      cancelled: false,
      registered: 0,
      guests: 0,
      manual: 0,
    };

    jest.mocked(eventDrafts.prepare).mockResolvedValue({ id: 'draft-42', text: 'Превью' });
    jest.mocked(eventDrafts.confirm).mockResolvedValue({ eventId: 42 } as never);
    jest.mocked(eventDiscovery.event).mockResolvedValue(sampleEvent);

    const createSession: AdminSession = {
      ...baseSession,
      form: {
        kind: 'event',
        field: null,
        dirty: true,
        values: { venue: '50 High Park Ave', venueId: 1, date: '2099-10-11' },
      },
    };
    const { ctx } = makeCtx({ adminSession: createSession });

    await dispatch(ctx, createSession, 'publishnow');

    expect(eventDrafts.prepare).toHaveBeenCalledWith(
      expect.anything(),
      'event',
      createSession.form!.values,
    );
    expect(eventDrafts.confirm).toHaveBeenCalledWith(expect.anything(), 'draft-42', false);
    expect(publications.publish).toHaveBeenCalledWith(expect.anything(), 42, ctx.api);
  });

  it('keeps ALL 2-column button labels <= 16 chars across Event Card, Notifications, and Player UI', async () => {
    const activeEvent: EventCard = {
      id: 7,
      revision: 1,
      starts_at: new Date('2099-10-11T21:00:00Z'),
      ends_at: new Date('2099-10-12T02:00:00Z'),
      venue: '50 High Park Ave',
      description: 'Мафия',
      max_attendees: 14,
      attendance: 5,
      registration_deleted: false,
      cancelled: false,
      registered: 4,
      guests: 1,
      manual: 0,
      minimum: 8,
    };

    jest.mocked(eventDiscovery.event).mockResolvedValue(activeEvent);

    const card = makeCtx();

    await showEvent(card.ctx, 7);
    assertMobileRowLengths(extractKeyboards(card.telegram)[0], 16, 'Admin Event Card');

    const notif = makeCtx();

    await showNotifications(notif.ctx, baseSession, null);
    assertMobileRowLengths(extractKeyboards(notif.telegram)[0], 16, 'Org Notifications');

    const formNotifSession: AdminSession = {
      ...baseSession,
      form: { kind: 'event', field: null, values: {} },
    };
    const formNotif = makeCtx({ adminSession: formNotifSession });

    await formNotifications(formNotif.ctx, formNotifSession);
    assertMobileRowLengths(extractKeyboards(formNotif.telegram)[0], 16, 'Form Notifications');

    const playerHome = renderPlayerHome(
      'Георгий',
      'Игрок',
      {
        clubTitle: 'Soulful',
        registeredCount: 2,
        nextEvent: null,
      },
      true,
    );

    assertMobileRowLengths(playerHome.keyboard.inline_keyboard, 16, 'Player Home');

    const playerCard = renderPlayerEventCard(
      {
        id: 7,
        organisationId: 1,
        organisationName: 'Soulful',
        title: 'Мафия',
        description: 'Вечер мафии',
        startsAt: new Date('2099-10-11T21:00:00Z'),
        endsAt: new Date('2099-10-12T02:00:00Z'),
        venueName: '50 High Park Ave',
        address: '50 High Park Ave',
        parking: null,
        contact: null,
        price: 20,
        currency: 'CAD',
        payment: null,
        date: '2099-10-11',
        endDate: '2099-10-11',
        startTime: '17:00',
        endTime: '22:00',
        postLink: null,
        maxAttendees: 14,
        attendance: 5,
        registered: true,
        guestCount: 1,
        chatId: '-1001234567890',
        topicId: 5,
        messageId: '55',
        roster: [],
      },
      'ev',
      0,
    );

    assertMobileRowLengths(playerCard.keyboard.inline_keyboard, 16, 'Player Event Card');
  });
});

describe('Change 2: Single Next Sunday quick-date button in America/Toronto', () => {
  it('always returns exactly 1 button for the closest upcoming Sunday (Mon-Sat)', () => {
    // Mon Dec 21 .. Sat Dec 26, 2026 in Toronto -> Sun Dec 27, 2026
    for (const iso of [
      '2026-12-21T17:00:00Z',
      '2026-12-22T17:00:00Z',
      '2026-12-23T17:00:00Z',
      '2026-12-24T17:00:00Z',
      '2026-12-25T17:00:00Z',
      '2026-12-26T17:00:00Z',
    ]) {
      const chips = quickDateChips(new Date(iso), { startTime: '17:00', requireFuture: true });

      expect(chips).toHaveLength(1);
      expect(chips[0]).toEqual({ date: '2026-12-27', label: '📅 Вс, 27 дек' });
      expect([...chips[0].label].length).toBeLessThanOrEqual(16);
    }
  });

  it('proposes today on Sunday before startTime and +7 days once startTime has passed', () => {
    // Sunday Dec 27, 2026 at 12:00 EST (17:00Z) -> before 17:00 startTime -> Dec 27
    expect(
      quickDateChips(new Date('2026-12-27T17:00:00Z'), {
        startTime: '17:00',
        requireFuture: true,
      }),
    ).toEqual([{ date: '2026-12-27', label: '📅 Вс, 27 дек' }]);

    // Sunday Dec 27, 2026 at 17:01 EST (22:01Z) -> after 17:00 startTime -> next Sunday Jan 3, 2027
    expect(
      quickDateChips(new Date('2026-12-27T22:01:00Z'), {
        startTime: '17:00',
        requireFuture: true,
      }),
    ).toEqual([{ date: '2027-01-03', label: '📅 Вс, 3 янв' }]);
  });
});

describe('Change 3: Past events lifecycle parity with cancelled events', () => {
  it('renders completed game copy with final roster and closed signup notice', () => {
    const rendered = renderRoster(
      'Вечер мафии на Стадиум Роуд',
      [
        { name: 'Алиса', username: 'alice', guest: false },
        { name: 'Гость Алисы', username: '', guest: true },
      ],
      14,
      true,
    );

    expect(rendered).toContain('🏁 <b>Игра завершена</b>');
    expect(rendered).toContain('Вечер мафии на Стадиум Роуд');
    expect(rendered).toContain('1. Алиса (@alice)');
    expect(rendered).toContain('🔒 Запись закрыта');
  });

  it('runs periodic background sweep via DeliveryWorker.start() and updates ended post text + removes buttons', async () => {
    jest.useFakeTimers();

    try {
      const editMessageText = jest.fn().mockResolvedValue(true);
      const editMessageReplyMarkup = jest.fn().mockResolvedValue(true);
      const recover = jest.spyOn(PublicationService.prototype, 'recover').mockResolvedValue();

      jest.spyOn(PublicationService.prototype, 'nextRetry').mockResolvedValue(null);

      let pass = 0;

      const query = jest.fn().mockImplementation(async (sql: string) => {
        if (
          sql.includes("buttons_closed')::boolean, false) = false") &&
          sql.includes('<= CURRENT_TIMESTAMP') &&
          !sql.includes('FOR UPDATE')
        ) {
          pass++;

          if (pass === 2) {
            return {
              rows: [
                {
                  id: 55,
                  organisation_id: 1,
                  chat_id: '-1001234',
                  message_id: '777',
                  description: 'Воскресная мафия',
                  max_attendees: 14,
                },
              ],
            };
          }

          return { rows: [] };
        }

        if (sql.includes('FOR UPDATE') && sql.includes('FROM events')) {
          return {
            rows: [
              {
                id: 55,
                organisation_id: 1,
                chat_id: '-1001234',
                message_id: '777',
                description: 'Воскресная мафия',
                max_attendees: 14,
                registration_deleted: false,
                ended: true,
                snapshot: {},
              },
            ],
          };
        }

        if (sql.includes('FROM attendees a') && sql.includes('WHERE a.event_id = $1')) {
          return { rows: [{ name: 'Георгий', username: 'george', guest_of_user_id: null }] };
        }

        if (sql.includes('MIN(')) {
          return { rows: [{ retry_at: null }] };
        }

        return { rows: [] };
      });

      const worker = new DeliveryWorker(
        {
          query,
          connect: async () => ({ query, release: jest.fn() }),
        } as unknown as Pool,
        {
          sendMessage: jest.fn(),
          editMessageText,
          editMessageReplyMarkup,
          getChatMember: jest.fn(),
          getChat: jest.fn(),
        } as unknown as Pick<Api, 'sendMessage' | 'editMessageText' | 'getChatMember' | 'getChat'>,
      );

      worker.start(60_000);
      await jest.advanceTimersByTimeAsync(1);
      expect(recover).toHaveBeenCalledTimes(1);
      expect(editMessageText).not.toHaveBeenCalled();

      // Advance one sweep interval -> ended event gets closed automatically without restart!
      await jest.advanceTimersByTimeAsync(60_001);
      expect(recover).toHaveBeenCalledTimes(2);
      expect(editMessageText).toHaveBeenCalledWith(
        -1001234,
        777,
        expect.stringContaining('🏁 <b>Игра завершена</b>'),
        expect.objectContaining({
          parse_mode: 'HTML',
          reply_markup: { inline_keyboard: [] },
        }),
      );
      expect(query).toHaveBeenCalledWith(expect.stringContaining('buttons_closed'), [55, 1]);

      await worker.stop();
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.restoreAllMocks();
      jest.useRealTimers();
    }
  });

  it('strips leftover buttons, wakes delivery, and shows exact Russian toast on stale past-event button press', async () => {
    jest
      .mocked(attendance.change)
      .mockRejectedValueOnce(new DraftInputError('Игра уже прошла, запись закрыта.'));

    const { ctx, telegram } = makeCtx({
      chat: { id: -1001234, type: 'supergroup' } as BotContext['chat'],
      destination: {
        id: 10,
        organisation_id: 1,
        chat_id: '-1001234',
        topic_id: 0,
        name: 'Регистрация',
        purposes: ['registrations'],
        is_private: false,
      } as BotContext['destination'],
      callbackQuery: {
        id: 'cb-stale',
        data: 'add:55',
        from: { id: 123, is_bot: false, first_name: 'George' },
        chat_instance: 'ci',
        message: {
          message_id: 777,
          date: 1,
          chat: { id: -1001234, type: 'supergroup', title: 'Soulful' },
        },
      } as BotContext['callbackQuery'],
    });

    await handleCallbackQuery(ctx);

    expect(telegram).toHaveBeenCalledWith(
      expect.anything(),
      'editMessageReplyMarkup',
      expect.objectContaining({
        chat_id: -1001234,
        message_id: 777,
        reply_markup: { inline_keyboard: [] },
      }),
      undefined,
    );
    expect(wakeDeliveries).toHaveBeenCalled();
    expect(telegram).toHaveBeenCalledWith(
      expect.anything(),
      'answerCallbackQuery',
      expect.objectContaining({
        text: 'Игра уже прошла, запись закрыта.',
        show_alert: true,
      }),
      undefined,
    );
  });

  it('renders past event Admin card as read-only with completed status (parity with cancelled)', async () => {
    const pastEvent: EventCard = {
      id: 9,
      revision: 2,
      starts_at: new Date('2020-01-05T22:00:00Z'),
      ends_at: new Date('2020-01-06T03:00:00Z'),
      venue: '50 High Park Ave',
      description: 'Прошлая игра',
      max_attendees: 14,
      attendance: 10,
      registration_deleted: false,
      cancelled: false,
      registered: 10,
      guests: 0,
      manual: 0,
    };

    expect(eventLabel(pastEvent, true)).toContain('🏁 Завершена');

    jest.mocked(eventDiscovery.event).mockResolvedValue(pastEvent);
    const { ctx, telegram } = makeCtx();

    await showEvent(ctx, 9);
    const rendered = JSON.stringify(telegram.mock.calls);

    expect(rendered).toContain('🏁 Игра завершена · запись закрыта');
    expect(rendered).not.toContain('ev:addp:9');
    expect(rendered).not.toContain('ev:bcast:9');
    expect(rendered).not.toContain('ev:cancel:9');
    expect(rendered).toContain('ev:roster:9:0');
  });
});

describe('Change 4: Universal reply_to_message parsing + NL Cancel Event intent', () => {
  it('parses explicit event IDs and date+venue from bot alerts and cards', () => {
    const alertText =
      '🔴 Участников меньше минимума\n\n🗓 29 декабря 2026 г.\n📍 90 Stadium Road\n🕐 18:00–23:00\n\n👥 Участников: 1 / минимум 10\n\nID события: 5';

    expect(parseEventIdFromMessageText(alertText)).toBe(5);
    expect(parseEventIdFromMessageText('Игра #12 отменена')).toBe(12);
    expect(parseDateAndVenueFromMessageText(alertText)).toEqual({
      date: '2026-12-29',
      venue: '90 Stadium Road',
    });
  });

  it('matches Russian/English NL cancel-event phrases while NEVER matching signup unregister', () => {
    expect(matchDirectCancelEventRequest('отмени это событие', true)).toEqual({
      matched: true,
      explicitEventId: null,
    });
    expect(matchDirectCancelEventRequest('отмени игру', false)).toEqual({
      matched: true,
      explicitEventId: null,
    });
    expect(matchDirectCancelEventRequest('удали событие #5', false)).toEqual({
      matched: true,
      explicitEventId: 5,
    });
    expect(matchDirectCancelEventRequest('отмени', true)).toEqual({
      matched: true,
      explicitEventId: null,
    });
    expect(matchDirectCancelEventRequest('отмени', false)).toEqual({
      matched: false,
      explicitEventId: null,
    });
    // Must NEVER misclassify participant unregister or guest removal as cancel_event
    expect(matchDirectCancelEventRequest('отмени мою запись', true).matched).toBe(false);
    expect(matchDirectCancelEventRequest('отмени запись на игру', true).matched).toBe(false);
    expect(matchDirectCancelEventRequest('удали гостя', true).matched).toBe(false);
  });

  it('accepts cancel_event in EventIntent schema and maps it to event family', () => {
    const parsed = eventIntent.parse({
      action: 'cancel_event',
      venueRef: null,
      eventRef: 'E1',
      date: null,
      endDate: null,
      startTime: null,
      endTime: null,
      missing: null,
    });

    expect(toAdminAction(parsed)).toMatchObject({
      family: 'event',
      action: 'cancel_event',
      eventRef: 'E1',
    });
  });
});
