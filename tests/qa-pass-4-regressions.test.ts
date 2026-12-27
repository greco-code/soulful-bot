import type { Pool, PoolClient } from 'pg';
import type { Api, Transformer } from 'grammy';
import { Api as GrammyApi } from 'grammy';
import type { BotContext } from '../src/types/index';
import type { AdminSession } from '../src/features/administration/adminSessionService';
import type { EventCard } from '../src/features/events/eventDiscoveryService';
import {
  buildReplyMessageRef,
  extractTelegramPostLinks,
  parseDateAndVenueFromMessageText,
  parseEventIdFromReplyMarkup,
  resolveRepliedEventId,
} from '../src/features/events/replyEventResolver';
import { eventCutoff, eventLabel, isEventEnded } from '../src/features/events/eventDiscoveryValues';
import { renderPlayerEventCard } from '../src/features/player/playerPresentation';
import { DeliveryWorker } from '../src/features/delivery/deliveryWorker';
import { PublicationService } from '../src/features/delivery/publicationService';

jest.mock('../src/features/organisations/organisations', () => ({
  organisations: {
    list: jest.fn().mockResolvedValue([{ id: 1, name: 'Soulful' }]),
    isAppAdmin: jest.fn().mockResolvedValue(false),
    canManage: jest.fn().mockResolvedValue(true),
    destinations: jest.fn().mockResolvedValue([]),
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
jest.mock('../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { eventDiscovery } from '../src/features/events/eventDiscovery';
import { showEvent } from '../src/features/events/commands/eventDiscovery';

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

beforeEach(() => {
  jest.clearAllMocks();
});

describe('P4-BUG-01 (QA-64): Universal reply_to_message event resolver', () => {
  it('extracts eventId from Player DM, Admin, and Group Registration inline keyboards while rejecting multi-event lists and non-event IDs', () => {
    const playerPanel = renderPlayerEventCard(
      {
        id: 8,
        organisationId: 1,
        organisationName: 'Soulful Mafclub',
        title: 'Вечер мафии',
        description: 'Вечер мафии',
        startsAt: new Date('2026-12-31T00:00:00Z'),
        endsAt: new Date('2026-12-31T04:00:00Z'),
        venueName: '50 High Park Ave',
        address: '50 High Park Ave',
        parking: null,
        contact: null,
        price: 20,
        currency: 'CAD',
        payment: null,
        date: '2026-12-30',
        endDate: '2026-12-30',
        startTime: '19:00',
        endTime: '23:00',
        postLink: 'https://t.me/c/4487594579/3/86',
        maxAttendees: 14,
        attendance: 1,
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

    expect(parseEventIdFromReplyMarkup(playerPanel.keyboard)).toBe(8);

    // Admin event card buttons
    expect(
      parseEventIdFromReplyMarkup({
        inline_keyboard: [
          [
            { text: '👥 Состав', callback_data: 'ev:roster:42:0' },
            { text: '🗑 Отменить', callback_data: 'ev:cancel:42' },
          ],
          [{ text: '← К играм', callback_data: 'ev:return' }],
        ],
      }),
    ).toBe(42);

    // Admin session event-scoped notification/pin buttons
    expect(
      parseEventIdFromReplyMarkup({
        inline_keyboard: [
          [{ text: '✅ Анонс', callback_data: 'ui:abcd1234:toggle:17:announcement' }],
          [{ text: '← Назад', callback_data: 'ui:abcd1234:pinevent:17' }],
        ],
      }),
    ).toBe(17);

    // Group registration post buttons
    expect(
      parseEventIdFromReplyMarkup({
        inline_keyboard: [
          [
            { text: 'Записаться', callback_data: 'add:99' },
            { text: 'Отменить', callback_data: 'remove:99' },
          ],
          [
            { text: '+1', callback_data: 'addGuest:99' },
            { text: '-1', callback_data: 'removeGuest:99' },
          ],
        ],
      }),
    ).toBe(99);

    // Multi-event lists MUST return null (never guess!)
    expect(
      parseEventIdFromReplyMarkup({
        inline_keyboard: [
          [{ text: 'Игра 1', callback_data: 'p:c:5:ev:0' }],
          [{ text: 'Игра 2', callback_data: 'p:c:8:ev:0' }],
        ],
      }),
    ).toBeNull();

    // Non-event numeric IDs (venues, destinations, club-level settings, pagination) MUST return null
    expect(
      parseEventIdFromReplyMarkup({
        inline_keyboard: [
          [{ text: 'Площадка', callback_data: 'ui:abcd1234:venueview:8' }],
          [{ text: 'Чат', callback_data: 'ui:abcd1234:chatview:8' }],
          [{ text: 'Уведомления клуба', callback_data: 'ui:abcd1234:toggle:0:announcement' }],
          [{ text: 'Закрепления клуба', callback_data: 'ui:abcd1234:pin:0:registration' }],
          [{ text: 'Страница 2', callback_data: 'p:ev:2' }],
          [{ text: 'Список', callback_data: 'ev:list:0:1' }],
        ],
      }),
    ).toBeNull();
  });

  it('extracts Telegram post links with and without topicId from plain text, text_link entities, url entities, and URL buttons', () => {
    expect(
      extractTelegramPostLinks({
        text: '🔗 Пост в чате:\nhttps://t.me/c/4487594579/3/86',
      }),
    ).toEqual([{ chatId: '-1004487594579', topicId: 3, messageId: 86 }]);

    expect(
      extractTelegramPostLinks({
        text: 'Смотрите https://t.me/c/4487594579/86.',
      }),
    ).toEqual([{ chatId: '-1004487594579', topicId: null, messageId: 86 }]);

    // HTML <a href="..."> lives exclusively in entities as text_link!
    expect(
      extractTelegramPostLinks({
        text: '🔗 Пост в чате',
        entities: [
          {
            type: 'text_link',
            offset: 3,
            length: 11,
            url: 'https://t.me/c/4487594579/3/86',
          },
        ],
      }),
    ).toEqual([{ chatId: '-1004487594579', topicId: 3, messageId: 86 }]);

    // Deduplicates identical URL appearing in both url entity and plain text
    const urlText = '   https://t.me/c/4487594579/3/86';

    expect(
      extractTelegramPostLinks({
        text: urlText,
        entities: [{ type: 'url', offset: 3, length: 30 }],
      }),
    ).toEqual([{ chatId: '-1004487594579', topicId: 3, messageId: 86 }]);

    // Also checks URL buttons in inline_keyboard
    expect(
      extractTelegramPostLinks({
        text: 'Открыть пост',
        replyMarkup: {
          inline_keyboard: [[{ text: 'Пост', url: 'https://t.me/c/4487594579/86' }]],
        },
      }),
    ).toEqual([{ chatId: '-1004487594579', topicId: null, messageId: 86 }]);
  });

  it('parses Russian dates with or without weekday/г. even when numbers precede the date, and cleans venue prefixes', () => {
    const playerDmCardText = [
      '🎲 Soulful Mafclub',
      '📝 Игра 4 раунда — [QA-TEST] Pass 4 Interactive',
      '🗓 Среда, 30 декабря 2026\n🕐 19:00–23:00 (по Торонто)',
      '📍 50 High Park Ave',
      '👥 Участников: 1/4\nВы не записаны',
    ].join('\n\n');

    expect(parseDateAndVenueFromMessageText(playerDmCardText)).toEqual({
      date: '2026-12-30',
      venue: '50 High Park Ave',
    });

    expect(
      parseDateAndVenueFromMessageText(
        '🗓 30 декабря 2026 г.\n📍 Адрес: 50 High Park Ave, Toronto\n🕐 19:00–23:00',
      ),
    ).toEqual({
      date: '2026-12-30',
      venue: '50 High Park Ave, Toronto',
    });

    expect(
      parseDateAndVenueFromMessageText(
        '🕐 Воскресенье, 27 декабря 2026, 17:00–22:00 (по Торонто)\n📍 Локация: 90 Stadium Road',
      ),
    ).toEqual({
      date: '2026-12-27',
      venue: '90 Stadium Road',
    });
  });

  it('buildReplyMessageRef preserves raw text for entity offsets and merges entities + caption_entities', () => {
    const ref = buildReplyMessageRef(
      {
        message_id: 55,
        caption: '  Пост в чате',
        caption_entities: [
          {
            type: 'text_link',
            offset: 2,
            length: 11,
            url: 'https://t.me/c/4487594579/3/86',
          },
        ],
        reply_markup: {
          inline_keyboard: [[{ text: '👍 Записаться', callback_data: 'p:a:r:8:ev:0' }]],
        },
        from: { id: 999 },
      },
      999,
    );

    expect(ref.fromBot).toBe(true);
    expect(ref.text).toBe('  Пост в чате');
    expect(ref.entities).toHaveLength(1);
    expect(parseEventIdFromReplyMarkup(ref.replyMarkup)).toBe(8);
    expect(extractTelegramPostLinks(ref)).toEqual([
      { chatId: '-1004487594579', topicId: 3, messageId: 86 },
    ]);
  });

  it('enforces priority order (DB > explicit ID > reply_markup > post link > date+venue) and ignores non-bot messages for layers 2–5', async () => {
    const query = jest.fn();
    const client = { query } as unknown as PoolClient;
    const scope = { organisationId: 1, chatId: 123, topicId: 0 };

    // Non-bot message: only Layer 1 runs; Layers 2–5 never run
    query.mockResolvedValueOnce({ rows: [] });
    expect(
      await resolveRepliedEventId(client, scope, {
        messageId: 10,
        text: 'ID события: 8\nhttps://t.me/c/4487594579/3/86',
        replyMarkup: { inline_keyboard: [[{ text: 'x', callback_data: 'p:a:r:8:ev:0' }]] },
        fromBot: false,
      }),
    ).toBeNull();
    expect(query).toHaveBeenCalledTimes(1);

    // Bot message with reply_markup resolves via Layer 3 when Layer 1 & 2 miss
    query.mockReset();
    query
      .mockResolvedValueOnce({ rows: [] }) // Layer 1 DB link miss
      .mockResolvedValueOnce({ rows: [{ id: 8 }] }); // Layer 3 reply_markup verified in org
    expect(
      await resolveRepliedEventId(client, scope, {
        messageId: 11,
        text: 'Карточка без ID',
        replyMarkup: {
          inline_keyboard: [[{ text: '👍 Записаться', callback_data: 'p:a:r:8:ev:0' }]],
        },
        fromBot: true,
      }),
    ).toBe(8);
    expect(query).toHaveBeenCalledTimes(2);
  });
});

describe('P4-UX-01 (QA-63): Unified COALESCE(ends_at, starts_at) cutoff for in-progress games', () => {
  it('treats an in-progress game (starts_at < now < ends_at) as active/upcoming and flips to ended once ends_at <= now', async () => {
    const now = Date.parse('2026-12-27T03:45:00Z');

    const inProgress = {
      starts_at: new Date('2026-12-27T03:36:00Z'),
      ends_at: new Date('2026-12-27T04:55:00Z'),
    };

    const justEnded = {
      starts_at: new Date('2026-12-27T03:36:00Z'),
      ends_at: new Date('2026-12-27T03:45:00Z'),
    };

    expect(eventCutoff(inProgress)).toEqual(inProgress.ends_at);
    expect(isEventEnded(inProgress, now)).toBe(false);
    expect(isEventEnded(justEnded, now)).toBe(true);

    // Fallback to starts_at when ends_at is null
    expect(isEventEnded({ starts_at: new Date('2026-12-27T03:44:00Z'), ends_at: null }, now)).toBe(
      true,
    );
    expect(isEventEnded({ starts_at: new Date('2026-12-27T03:46:00Z'), ends_at: null }, now)).toBe(
      false,
    );
    expect(isEventEnded({ starts_at: null, ends_at: null }, now)).toBe(false);

    // Live EventCard in progress: starts_at in past, ends_at in future -> active admin card, NO 🏁
    const activeInProgressCard: EventCard = {
      id: 7,
      revision: 1,
      starts_at: new Date(Date.now() - 10 * 60_000),
      ends_at: new Date(Date.now() + 60 * 60_000),
      venue: '50 High Park Ave',
      description: 'Идёт игра',
      max_attendees: 14,
      attendance: 5,
      registration_deleted: false,
      cancelled: false,
      registered: 5,
      guests: 0,
      manual: 0,
    };

    expect(eventLabel(activeInProgressCard)).not.toContain('🏁');
    expect(eventLabel(activeInProgressCard, true)).not.toContain('🏁');

    jest.mocked(eventDiscovery.event).mockResolvedValue(activeInProgressCard);
    const { ctx, telegram } = makeCtx();

    await showEvent(ctx, 7);
    const rendered = JSON.stringify(telegram.mock.calls);

    expect(rendered).not.toContain('🏁 Игра завершена');
    expect(rendered).toContain('ev:addp:7');
    expect(rendered).toContain('ev:edit:7');
    expect(rendered).toContain('ev:cancel:7');
  });

  it('uses COALESCE(ends_at, starts_at) in DeliveryWorker sweep and nextEnd scheduling', async () => {
    jest.useFakeTimers();

    try {
      const seenSql: string[] = [];

      const query = jest.fn().mockImplementation(async (sql: string) => {
        seenSql.push(sql);

        if (sql.includes('MIN(')) {
          return { rows: [{ retry_at: null }] };
        }

        return { rows: [] };
      });

      jest.spyOn(PublicationService.prototype, 'recover').mockResolvedValue();
      jest.spyOn(PublicationService.prototype, 'nextRetry').mockResolvedValue(null);

      const worker = new DeliveryWorker(
        { query } as unknown as Pool,
        {
          sendMessage: jest.fn(),
          editMessageText: jest.fn(),
          editMessageReplyMarkup: jest.fn(),
          getChatMember: jest.fn(),
          getChat: jest.fn(),
        } as unknown as Pick<Api, 'sendMessage' | 'editMessageText' | 'getChatMember' | 'getChat'>,
      );

      worker.wake();
      await jest.advanceTimersByTimeAsync(1);
      await worker.stop();

      expect(
        seenSql.some((sql) => sql.includes('COALESCE(ends_at, starts_at) <= CURRENT_TIMESTAMP')),
      ).toBe(true);
      expect(seenSql.some((sql) => sql.includes('MIN(COALESCE(ends_at, starts_at))'))).toBe(true);
    } finally {
      jest.restoreAllMocks();
      jest.useRealTimers();
    }
  });
});
