import { aiEvents } from '../src/features/administration/commands/aiEvents';
import { aiAttendance } from '../src/features/attendance/commands/aiAttendance';
import { interpretEvent } from '../src/ai/gemini';
import { AiError, type EventIntent } from '../src/ai/eventIntent';
import { adminSessions } from '../src/features/administration/adminSessions';
import { eventDrafts } from '../src/features/events/eventDrafts';
import { eventDiscovery } from '../src/features/events/eventDiscovery';
import { organisations } from '../src/features/organisations/organisations';
import { broadcasts } from '../src/features/delivery/broadcasts';
import { attendanceReviews } from '../src/features/attendance/attendanceReviews';
import { attendance } from '../src/features/attendance/attendance';
import { isManualGuestOf } from '../src/features/attendance/attendanceService';
import { formattedClubEvent } from '../src/features/events/eventPresentation';
import { eventRequestValues } from '../src/features/events/eventRequest';
import {
  extractCreateDate,
  extractExplicitTimeRange,
  extractExplicitEventTitle,
  hasExplicitPaymentInstructionsCue,
  hasExplicitRegistrationTextCue,
  normalizeCurrencyPatch,
  resolveNlEventTarget,
  matchDirectCancelRequest,
  matchDirectRosterQuery,
  matchDirectRosterMutation,
  matchDirectDeleteVenueRequest,
} from '../src/features/events/nlEventParser';
import { context, user } from './fixtures';
import type { AdminSession } from '../src/features/administration/adminSessionService';
import type { EventCard } from '../src/features/events/eventDiscoveryService';
import { confirm, dispatch } from '../src/features/administration/menu/actions';

jest.mock('../src/ai/gemini', () => ({ interpretEvent: jest.fn() }));
jest.mock('../src/features/administration/menu/actions', () => ({
  confirm: jest.fn(),
  dispatch: jest.fn(),
}));

const aiConfig = { apiKey: 'synthetic-key', model: 'gemini-3.5-flash-lite' };

const clubConfig = {
  revision: 4,
  defaults: {
    startTime: '19:00',
    endTime: '23:00',
    min: 8,
    max: 14,
    price: 20,
    currency: 'CAD',
    template: 'Мафия',
  },
  venues: [
    {
      id: 1,
      name: '50 High Park Ave',
      aliases: ['High Park'],
      address: '50 High Park Ave, Toronto',
      parking: '',
      contact: '',
      defaults: { price: 20, currency: 'CAD' },
    },
    {
      id: 2,
      name: '90 Stadium Road',
      aliases: ['Stadium'],
      address: '90 Stadium Road, Toronto',
      parking: '',
      contact: '',
      defaults: {},
    },
    {
      id: 3,
      name: '[QA-TEST] AI Lounge',
      aliases: [],
      address: '123 Test St',
      parking: '',
      contact: '',
      defaults: {},
    },
  ],
  destinations: [],
};

// Dec 27 17:00-22:00 EST -> UTC 2026-12-27T22:00Z .. 2026-12-28T03:00Z (ends on Dec 28 UTC!)
const dec27Event: EventCard = {
  id: 5,
  revision: 1,
  venue: '50 High Park Ave',
  description: 'Игровой вечер 27 декабря',
  starts_at: new Date('2026-12-27T22:00:00.000Z'),
  ends_at: new Date('2026-12-28T03:00:00.000Z'),
  cancelled: false,
  minimum: 8,
  max_attendees: 14,
  attendance: 4,
  registration_deleted: false,
};

// Dec 28 20:00-23:30 EST -> UTC 2026-12-29T01:00Z .. 2026-12-29T04:30Z (starts on Dec 29 UTC!)
const dec28Event: EventCard = {
  id: 12,
  revision: 1,
  venue: '90 Stadium Road',
  description: 'Игровой вечер 28 декабря',
  starts_at: new Date('2026-12-29T01:00:00.000Z'),
  ends_at: new Date('2026-12-29T04:30:00.000Z'),
  cancelled: false,
  minimum: 8,
  max_attendees: 14,
  attendance: 2,
  registration_deleted: false,
};

const baseSession: AdminSession = {
  actor_id: '123',
  chat_id: '123',
  organisation_id: 1,
  token: 'tok-1',
  revision: 1,
  form: null,
  form_expires_at: null,
};

function makeAdminCtx(text: string, sessionOverride: Partial<AdminSession> = {}) {
  const fixture = context({
    update_id: 1,
    message: {
      message_id: 20,
      date: Math.floor(new Date('2026-12-27T15:37:00Z').getTime() / 1000),
      from: user,
      chat: { id: 123, type: 'private', first_name: 'George' },
      text,
    },
  });

  fixture.ctx.destination = undefined;
  fixture.ctx.adminSession = { ...baseSession, ...sessionOverride };
  fixture.ctx.adminActor = {
    actorId: 123,
    organisationId: 1,
    chatId: 123,
    topicId: 0,
    privateChat: true,
  };
  (fixture.telegram as jest.Mock).mockImplementation(
    async (_prev: unknown, method: string, payload?: Record<string, unknown>) => {
      if (method === 'getChat') {
        return {
          ok: true as const,
          result: { id: Number(payload?.chat_id ?? 123), type: 'private' },
        };
      }

      return {
        ok: true as const,
        result: {
          message_id: 99,
          date: 0,
          chat: { id: 123, type: 'private' },
          text: String(payload?.text ?? ''),
        },
      };
    },
  );

  return fixture;
}

function sentTexts(telegram: jest.Mock): string {
  return telegram.mock.calls
    .filter((call) => call[1] === 'sendMessage' || call[1] === 'editMessageText')
    .map((call) => String((call[2] as { text?: string } | undefined)?.text ?? ''))
    .join('\n');
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(interpretEvent).mockReset();
  jest.mocked(organisations.canManage).mockResolvedValue(true);
  jest.mocked(organisations.list).mockResolvedValue([{ id: 1, name: 'Soulful Mafclub' }]);
  jest.mocked(eventDrafts.configuration).mockResolvedValue(clubConfig);
  jest.mocked(eventDrafts.prepare).mockResolvedValue({ id: 'draft-1', text: 'Preview body' });
  jest.mocked(eventDiscovery.list).mockResolvedValue([dec27Event, dec28Event]);
  jest
    .mocked(eventDiscovery.event)
    .mockImplementation(async (_actor, id) => (id === 5 ? dec27Event : dec28Event));
  jest.mocked(eventDiscovery.lookup).mockResolvedValue(null);
  jest.mocked(attendanceReviews.get).mockResolvedValue(undefined);
  jest.mocked(attendanceReviews.events).mockResolvedValue([]);
  jest.mocked(adminSessions.change).mockImplementation(async (old, patch) => ({
    ...old,
    revision: old.revision + 1,
    token: 'tok-next',
    organisation_id:
      patch.organisationId === undefined ? old.organisation_id : patch.organisationId,
    form: patch.form === undefined ? old.form : patch.form,
  }));
});

describe('P6-BUG-01: Complete Russian NL create parses date/time/price/currency/title deterministically', () => {
  it('blocks LLM startInMinutes/USD hallucination on the exact Pass 6 repro prompt', () => {
    const prompt =
      'Создай игру [QA-TEST] AI Game на 31 декабря 2026 с 19:00 до 23:00, площадка 50 High Park Ave, минимум 2 максимум 6, цена 15$';

    // Reproduce the exact Pass 6 Gemini hallucination at 10:37 EST (15:37 UTC):
    const hallucinatedIntent: EventIntent = {
      action: 'create_event',
      venueRef: 'V1',
      eventRef: null,
      date: '2026-12-28',
      endDate: null,
      startTime: null,
      endTime: null,
      missing: null,
      eventPatch: {
        startInMinutes: 1140,
        durationMinutes: 240,
        min: 2,
        max: 6,
        price: 15,
        currency: 'USD',
      },
    };

    const values = eventRequestValues(
      hallucinatedIntent,
      {
        venueId: 1,
        settings: { ...clubConfig.defaults },
      },
      '2026-12-27T15:37:00Z',
      prompt,
      clubConfig.venues.map((v) => v.name),
    );

    const settings = values.settings as Record<string, unknown>;

    expect(values.date).toBe('2026-12-31');
    expect(values.endDate).toBe('2026-12-31');
    expect(settings.startTime).toBe('19:00');
    expect(settings.endTime).toBe('23:00');
    expect(values.venueId).toBe(1);
    expect(settings.min).toBe(2);
    expect(settings.max).toBe(6);
    expect(settings.price).toBe(15);
    expect(settings.currency).toBe('CAD');
    expect(settings.template).toBe('[QA-TEST] AI Game');
  });

  it('parses dotted dates, relative Russian weekdays, explicit time ranges, and custom titles', () => {
    const refDate = '2026-12-27'; // Sunday Dec 27, 2026 Toronto

    expect(extractCreateDate('Создай игру 31.12.2026 с 19:00 до 23:00', refDate)).toMatchObject({
      kind: 'calendar',
      date: '2026-12-31',
    });
    expect(extractCreateDate('Создай игру в пятницу', refDate)).toMatchObject({
      kind: 'relative',
      date: '2027-01-01',
    });
    expect(extractCreateDate('Создай игру в следующую субботу', refDate)).toMatchObject({
      kind: 'relative',
      date: '2027-01-02',
    });
    expect(extractExplicitTimeRange('с 19:00 до 23:00')).toMatchObject({
      startTime: '19:00',
      endTime: '23:00',
    });
    expect(extractExplicitTimeRange('на 20:00–23:30')).toMatchObject({
      startTime: '20:00',
      endTime: '23:30',
    });
    expect(
      extractExplicitEventTitle(
        'Создай игру [QA-TEST] AI Game на 31 декабря 2026 с 19:00 до 23:00',
      ),
    ).toBe('[QA-TEST] AI Game');
  });
});

describe('P6-BUG-04: Bare $ inherits club default currency unless explicit currency is written', () => {
  it('strips hallucinated USD on bare 15$ and keeps explicit USD/EUR', () => {
    expect(
      normalizeCurrencyPatch(
        { price: 15, currency: 'USD' } as { currency?: string; price: number },
        'цену на 15$',
      ),
    ).toEqual({ price: 15 });
    expect(
      normalizeCurrencyPatch(
        { price: 25, currency: 'USD' } as { currency?: string; price: number },
        'поменяй цену на $25',
      ),
    ).toEqual({ price: 25 });
    expect(
      normalizeCurrencyPatch(
        { price: 15, currency: 'USD' } as { currency?: string; price: number },
        'цену на 15 USD',
      ),
    ).toEqual({ price: 15, currency: 'USD' });
    expect(
      normalizeCurrencyPatch(
        { price: 15, currency: 'USD' } as { currency?: string; price: number },
        'цену на 15 американских долларов',
      ),
    ).toEqual({ price: 15, currency: 'USD' });
    expect(
      normalizeCurrencyPatch({ price: 15 } as { currency?: string; price: number }, 'цену на 15€'),
    ).toEqual({ price: 15, currency: 'EUR' });
  });
});

describe('P6-BUG-07 & P6-BUG-06: Universal Toronto-date targeting & zero silent fallback', () => {
  const refDate = '2026-12-27';

  it('P6-BUG-07: broadcast with explicit Dec 28 targets Dec 28 even if Gemini guessed Dec 27 (E1)', async () => {
    jest
      .mocked(broadcasts.prepare)
      .mockResolvedValue({ id: 'bcast-1', destination: 'Games', count: 2 });

    const { ctx } = makeAdminCtx(
      'Напиши участникам игры 28 декабря: [QA-TEST] Проверка AI рассылки',
    );

    jest.mocked(interpretEvent).mockResolvedValueOnce({
      action: 'notify_attendees',
      venueRef: null,
      eventRef: 'E1', // wrong event (Dec 27) returned by LLM
      date: null,
      endDate: null,
      startTime: null,
      endTime: null,
      missing: null,
      broadcast: { text: '[QA-TEST] Проверка AI рассылки' },
    });

    await aiEvents(aiConfig)(ctx, jest.fn());

    expect(broadcasts.prepare).toHaveBeenCalledWith(
      expect.anything(),
      12,
      '[QA-TEST] Проверка AI рассылки',
    );
  });

  it('P6-BUG-07: broadcast for a date with NO matching game NEVER silently falls back to Dec 27', async () => {
    jest.mocked(eventDiscovery.list).mockResolvedValue([dec27Event]);

    const { ctx, telegram } = makeAdminCtx(
      'Напиши участникам игры 28 декабря: [QA-TEST] Проверка AI рассылки',
    );

    jest.mocked(interpretEvent).mockResolvedValueOnce({
      action: 'notify_attendees',
      venueRef: null,
      eventRef: 'E1',
      date: null,
      endDate: null,
      startTime: null,
      endTime: null,
      missing: null,
      broadcast: { text: '[QA-TEST] Проверка AI рассылки' },
    });

    await aiEvents(aiConfig)(ctx, jest.fn());

    expect(broadcasts.prepare).not.toHaveBeenCalled();

    const output = sentTexts(telegram);

    expect(output).toContain('28 декабря');
    expect(output).toContain('не найдено');
  });

  it('P6-BUG-07: resolver refuses silent fallback when multiple upcoming events exist and no date/reply is given', () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-27T16:00:00.000Z'));

    try {
      const result = resolveNlEventTarget({
        action: 'notify_attendees',
        request: 'Напиши участникам: привет',
        candidates: [dec27Event, dec28Event],
        repliedEventRef: null,
        contextEventRef: null,
        modelEventRef: 'E1',
        referenceDate: refDate,
      });

      expect(result.status).toBe('ambiguous');
    } finally {
      jest.useRealTimers();
    }
  });

  it('P6-BUG-06: direct "отмени игру 28 декабря" routes through AI and resolves Event #12 deterministically', async () => {
    jest.mocked(interpretEvent).mockResolvedValue({
      action: 'cancel_event',
      venueRef: null,
      eventRef: null,
      date: null,
      endDate: null,
      startTime: null,
      endTime: null,
      missing: null,
    });

    const { ctx } = makeAdminCtx('отмени игру 28 декабря');

    await aiEvents(aiConfig)(ctx, jest.fn());

    expect(interpretEvent).toHaveBeenCalledTimes(1);
    expect(adminSessions.change).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        form: expect.objectContaining({
          deliveryReview: expect.objectContaining({
            kind: 'cancel',
            eventId: 12,
          }),
        }),
      }),
    );
  });
});

describe('P6-BUG-03: Natural Russian roster queries resolve event and return full attendee list', () => {
  it('matches all natural Russian roster query phrasings', () => {
    for (const phrase of [
      'кто записан на игру 28 декабря?',
      'кто идёт на игру 28 декабря',
      'список игроков на 28 декабря',
      'состав на 28 декабря',
      'участники игры 28 декабря',
    ]) {
      expect(matchDirectRosterQuery(phrase)).toEqual({ matched: true });
    }
  });

  it('answers "кто записан на игру 28 декабря?" via AI with live roster including manual players and +1', async () => {
    jest.mocked(interpretEvent).mockResolvedValue({
      action: 'attendance_query',
      attendanceQuery: { kind: 'roster', page: 0 },
      venueRef: null,
      eventRef: 'E2',
      date: null,
      endDate: null,
      startTime: null,
      endTime: null,
      missing: null,
    });
    jest.mocked(eventDiscovery.event).mockResolvedValue({ ...dec28Event, attendance: 3 });
    jest.mocked(eventDiscovery.roster).mockResolvedValue([
      { name: 'Иван', guest: false, total: 3 },
      { name: 'Тест Игрок', guest: false, total: 3 },
      { name: 'Тест Игрок (+1)', guest: false, total: 3 },
    ]);

    const { ctx, telegram } = makeAdminCtx('кто записан на игру 28 декабря?');

    await aiEvents(aiConfig)(ctx, jest.fn());

    expect(interpretEvent).toHaveBeenCalledTimes(1);
    expect(eventDiscovery.roster).toHaveBeenCalledWith(expect.anything(), 12, 0);

    const output = sentTexts(telegram);

    expect(output).toContain('Иван');
    expect(output).toContain('Тест Игрок');
    expect(output).toContain('Тест Игрок (+1)');
  });
});

describe('P6-BUG-05: Direct Russian roster add (+1) & remove + pending-state cross-talk protection', () => {
  it('parses direct Russian add with +1 and remove phrases cleanly', () => {
    expect(matchDirectRosterMutation('Добавь Тест Игрок +1 на игру 28 декабря')).toEqual({
      matched: true,
      kind: 'manual_add',
      name: 'Тест Игрок',
      guests: 1,
    });
    expect(matchDirectRosterMutation('Убери Анна с игры 28 декабря')).toEqual({
      matched: true,
      kind: 'manual_remove',
      name: 'Анна',
    });
  });

  it('handles "Добавь Тест Игрок +1 на игру 28 декабря" via AI and executes 2-slot manual add immediately', async () => {
    jest.mocked(interpretEvent).mockResolvedValue({
      action: 'attendance',
      attendance: { kind: 'manual_add', name: 'Тест Игрок', guests: 1 },
      venueRef: null,
      eventRef: 'E2',
      date: null,
      endDate: null,
      startTime: null,
      endTime: null,
      missing: null,
    });
    jest.mocked(attendanceReviews.events).mockResolvedValue([
      {
        id: 5,
        revision: 1,
        venue: '50 High Park Ave',
        starts_at: dec27Event.starts_at,
        ends_at: dec27Event.ends_at,
        chat_id: '-1001',
        topic_id: 3,
        message_id: 50,
      },
      {
        id: 12,
        revision: 1,
        venue: '90 Stadium Road',
        starts_at: dec28Event.starts_at,
        ends_at: dec28Event.ends_at,
        chat_id: '-1001',
        topic_id: 3,
        message_id: 51,
      },
    ]);
    jest.mocked(attendance.change).mockResolvedValue({
      status: 'changed',
      before: 2,
      after: 4,
      maxAttendees: 14,
      replayed: false,
    });

    const { ctx, telegram } = makeAdminCtx('Добавь Тест Игрок +1 на игру 28 декабря');

    await aiEvents(aiConfig)(ctx, jest.fn());

    expect(attendance.change).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 12,
        action: { kind: 'manual_add', name: 'Тест Игрок', guests: 1 },
      }),
    );
    expect(sentTexts(telegram)).toContain('Тест Игрок (+1 гость)');
  });

  it('prevents pending-state cross-talk when admin sends "убери Анна" while a pending add review exists', async () => {
    jest.mocked(interpretEvent).mockResolvedValue({
      action: 'attendance',
      attendance: { kind: 'manual_remove', name: 'Анна' },
      venueRef: null,
      eventRef: 'E1',
      date: null,
      endDate: null,
      startTime: null,
      endTime: null,
      missing: null,
    });
    jest.mocked(eventDiscovery.list).mockResolvedValue([dec28Event]);
    jest.mocked(attendanceReviews.events).mockResolvedValue([
      {
        id: 12,
        revision: 1,
        venue: '90 Stadium Road',
        starts_at: dec28Event.starts_at,
        ends_at: dec28Event.ends_at,
        chat_id: '-1001',
        topic_id: 3,
        message_id: 51,
      },
    ]);
    jest.mocked(attendanceReviews.get).mockResolvedValue({
      id: 'stale-add-review',
      request: 'Добавь кого-то',
      event_id: null,
      event_revision: null,
      message_id: '77',
      target_id: null,
      action: { kind: 'manual_add', name: 'Старый' },
    });
    jest.mocked(attendance.change).mockResolvedValue({
      status: 'changed',
      before: 3,
      after: 2,
      maxAttendees: 14,
      replayed: false,
    });

    const { ctx } = makeAdminCtx('убери Анна');

    // Run full middleware chain: aiAttendance cancels stale add review and passes to aiEvents
    await aiAttendance(aiConfig)(ctx, async () => {
      await aiEvents(aiConfig)(ctx, jest.fn());
    });

    expect(attendanceReviews.cancel).toHaveBeenCalledWith(expect.anything(), 'stale-add-review');
    expect(attendance.change).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 12,
        action: { kind: 'manual_remove', name: 'Анна' },
      }),
    );
    expect(attendance.change).not.toHaveBeenCalledWith(
      expect.objectContaining({
        action: expect.objectContaining({ kind: 'manual_add' }),
      }),
    );
  });
});

describe('P6-BUG-02: Rate-limit error shows honest Russian message instead of "ИИ сейчас недоступен."', () => {
  it('replies with honest rate-limit Russian copy on ai_rate_limited', async () => {
    const { ctx, telegram } = makeAdminCtx('Создай игру в пятницу в 50 High Park Ave');

    jest.mocked(interpretEvent).mockRejectedValueOnce(new AiError('ai_rate_limited'));

    await aiEvents(aiConfig)(ctx, jest.fn());

    const output = sentTexts(telegram);

    expect(output).toContain('Слишком много запросов подряд');
    expect(output).not.toContain('ИИ сейчас недоступен');
  });
});

describe('P6-UX-02: Multi-turn follow-up on open Create Preview refines draft in place', () => {
  it('updates price (preserving CAD) on an open create preview without asking "Какое событие изменить?"', async () => {
    const openCreateSession: Partial<AdminSession> = {
      form: {
        kind: 'event',
        field: null,
        reviewed: true,
        draftId: 'draft-open-1',
        values: {
          venueId: 1,
          date: '2027-01-02',
          endDate: '2027-01-02',
          startTime: '19:00',
          endTime: '23:00',
          settings: {
            min: 8,
            max: 14,
            price: 20,
            currency: 'CAD',
            template: 'Мафия',
          },
        },
        ai: {
          request: 'Создай игру в следующую субботу',
          referenceTime: '2026-12-27T15:37:00.000Z',
        },
      },
      form_expires_at: new Date('2099-01-01T00:00:00Z'),
    };

    const { ctx } = makeAdminCtx('поменяй цену на 25$', openCreateSession);

    jest.mocked(interpretEvent).mockResolvedValueOnce({
      action: 'edit_event',
      venueRef: null,
      eventRef: null,
      date: null,
      endDate: null,
      startTime: null,
      endTime: null,
      missing: null,
      eventPatch: { price: 25, currency: 'USD' },
    });

    await aiEvents(aiConfig)(ctx, jest.fn());

    expect(eventDrafts.prepare).toHaveBeenCalledWith(
      expect.anything(),
      'event',
      expect.objectContaining({
        date: '2027-01-02',
        venueId: 1,
        settings: expect.objectContaining({
          price: 25,
          currency: 'CAD',
        }),
      }),
    );
    expect(dispatch).not.toHaveBeenCalled();
  });
});

describe('P6-UX-01: NL venue delete with 2-step confirmation and guardrails', () => {
  it('matches "удали площадку [QA-TEST] AI Lounge" via AI and opens 2-step confirmation review', async () => {
    jest.mocked(interpretEvent).mockResolvedValue({
      action: 'delete_venue',
      venueRef: 'V3',
      eventRef: null,
      date: null,
      endDate: null,
      startTime: null,
      endTime: null,
      missing: null,
    });

    const { ctx } = makeAdminCtx('удали площадку [QA-TEST] AI Lounge');

    await aiEvents(aiConfig)(ctx, jest.fn());

    expect(interpretEvent).toHaveBeenCalledTimes(1);
    expect(adminSessions.change).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        form: expect.objectContaining({
          deliveryReview: expect.objectContaining({
            kind: 'delete_venue',
            venueId: 3,
            venueName: '[QA-TEST] AI Lounge',
          }),
        }),
      }),
    );
  });

  it('blocks deleting a venue that has active upcoming games', async () => {
    jest.mocked(interpretEvent).mockResolvedValue({
      action: 'delete_venue',
      venueRef: 'V2',
      eventRef: null,
      date: null,
      endDate: null,
      startTime: null,
      endTime: null,
      missing: null,
    });

    const { ctx, telegram } = makeAdminCtx('удали площадку 90 Stadium Road');

    await aiEvents(aiConfig)(ctx, jest.fn());

    expect(adminSessions.change).not.toHaveBeenCalled();
    expect(sentTexts(telegram)).toContain('предстоящих играх');
  });

  it('blocks deleting the default venue', async () => {
    jest.mocked(interpretEvent).mockResolvedValue({
      action: 'delete_venue',
      venueRef: 'V3',
      eventRef: null,
      date: null,
      endDate: null,
      startTime: null,
      endTime: null,
      missing: null,
    });
    jest.mocked(eventDiscovery.list).mockResolvedValue([]);
    jest.mocked(eventDrafts.configuration).mockResolvedValue({
      ...clubConfig,
      defaultVenueId: 3,
    });

    const { ctx, telegram } = makeAdminCtx('удали площадку [QA-TEST] AI Lounge');

    await aiEvents(aiConfig)(ctx, jest.fn());

    expect(adminSessions.change).not.toHaveBeenCalled();
    expect(sentTexts(telegram)).toContain('по умолчанию');
  });
});

describe('P7-BUG-01: Verbatim-text guard does not false-positive on complete NL create_event prompts', () => {
  const prompt =
    'Создай игру [QA-TEST] AI Game на 31 декабря 2026 с 19:00 до 23:00, площадка 50 High Park Ave, минимум 2 максимум 6, цена 15$';

  it('replaces Gemini-reformatted template with verbatim extracted title and strips echoed/synthesized non-requested fields', () => {
    const noisyIntent: EventIntent = {
      action: 'create_event',
      venueRef: 'V1',
      eventRef: null,
      date: '2026-12-31',
      endDate: null,
      startTime: '19:00',
      endTime: '23:00',
      missing: null,
      eventPatch: {
        min: 2,
        max: 6,
        price: 15,
        currency: 'USD',
        // Reproduces every intermittent Gemini echo/reformat variant that triggered exactText:
        template: 'Игра [QA-TEST] AI Game!',
        registrationText: '[QA-TEST] AI Game — 31 декабря 2026, 19:00–23:00, 50 High Park Ave',
        payment: '$15 CAD',
        announcementTemplate: 'Записываемся на игру!',
      },
    };

    const values = eventRequestValues(
      noisyIntent,
      { venueId: 1, venue: '50 High Park Ave' },
      '2026-12-27T16:38:00Z',
      prompt,
      clubConfig.venues.map((v) => v.name),
      {
        savedTextDefaults: {
          template: 'Записываемся!',
          payment: 'e-transfer@example.com',
        },
      },
    );

    const settings = values.settings as Record<string, unknown>;

    expect(values.date).toBe('2026-12-31');
    expect(settings.startTime).toBe('19:00');
    expect(settings.endTime).toBe('23:00');
    expect(settings.min).toBe(2);
    expect(settings.max).toBe(6);
    expect(settings.price).toBe(15);
    expect(settings.currency).toBeUndefined();
    expect(settings.template).toBe('[QA-TEST] AI Game');
    expect(settings.payment).toBeUndefined();
    expect(settings.announcementTemplate).toBeUndefined();
    expect(values.registrationText).toBeUndefined();
  });

  it('strips echoed club default template and empty strings without tripping exactText', () => {
    const echoedIntent: EventIntent = {
      action: 'create_event',
      venueRef: 'V1',
      eventRef: null,
      date: '2026-12-31',
      endDate: null,
      startTime: '19:00',
      endTime: '23:00',
      missing: null,
      eventPatch: {
        template: 'Записываемся!',
        registrationText: '',
        payment: 'e-transfer@example.com',
      },
    };

    const values = eventRequestValues(
      echoedIntent,
      { venueId: 1, venue: '50 High Park Ave' },
      '2026-12-27T16:38:00Z',
      'Создай игру на 31 декабря 2026 с 19:00 до 23:00, площадка 50 High Park Ave',
      clubConfig.venues.map((v) => v.name),
      {
        savedTextDefaults: {
          template: 'Записываемся!',
          payment: 'e-transfer@example.com',
        },
      },
    );

    const settings = values.settings as Record<string, unknown>;

    expect(values.date).toBe('2026-12-31');
    expect(settings.template).toBeUndefined();
    expect(settings.payment).toBeUndefined();
    expect(values.registrationText).toBeUndefined();
  });

  it('still rejects fabricated payment or registrationText when the user actually asks to change them', () => {
    expect(() =>
      eventRequestValues(
        {
          action: 'create_event',
          venueRef: 'V1',
          eventRef: null,
          date: '2026-12-31',
          endDate: null,
          startTime: null,
          endTime: null,
          missing: null,
          eventPatch: { payment: 'attacker@evil.test' },
        },
        { venueId: 1 },
        '2026-12-27T16:38:00Z',
        'Создай игру на 31 декабря и поменяй оплату',
      ),
    ).toThrow('Новый текст должен быть указан явно');
  });
});

describe('P7-BUG-02: Manual guest helper links (+1) and (+1 #N) rows to their manual host', () => {
  it('matches manual guest suffixes case-insensitively and ignores Telegram users or unrelated rows', () => {
    expect(
      isManualGuestOf(
        { user_id: null, guest_of_user_id: null, name: 'Тест Игрок (+1)' },
        'Тест Игрок',
      ),
    ).toBe(true);
    expect(
      isManualGuestOf(
        { user_id: null, guest_of_user_id: null, name: 'Тест Игрок (+1 #2)' },
        'тест игрок',
      ),
    ).toBe(true);
    expect(
      isManualGuestOf(
        { user_id: null, guest_of_user_id: null, name: 'Другой Игрок (+1)' },
        'Тест Игрок',
      ),
    ).toBe(false);
    expect(
      isManualGuestOf(
        { user_id: '100', guest_of_user_id: null, name: 'Тест Игрок (+1)' },
        'Тест Игрок',
      ),
    ).toBe(false);
  });
});

describe('P8-BUG-01: Verbatim fragments like "15$" never hijack registrationText or payment on create_event', () => {
  const prompt =
    'Создай игру [QA-TEST] AI Game на 31 декабря 2026 с 19:00 до 23:00, площадка 50 High Park Ave, минимум 2 максимум 6, цена 15$';

  it('strips verbatim substring registrationText="15$" and payment="15$" so full registration post renders intact', () => {
    expect(hasExplicitRegistrationTextCue(prompt)).toBe(false);
    expect(hasExplicitPaymentInstructionsCue(prompt)).toBe(false);

    const hijackIntent: EventIntent = {
      action: 'create_event',
      venueRef: 'V1',
      eventRef: null,
      date: '2026-12-31',
      endDate: null,
      startTime: '19:00',
      endTime: '23:00',
      missing: null,
      eventPatch: {
        min: 2,
        max: 6,
        price: 15,
        registrationText: '15$',
        payment: '15$',
      },
    };

    const values = eventRequestValues(
      hijackIntent,
      { venueId: 1, venue: '50 High Park Ave' },
      '2026-12-27T17:00:00Z',
      prompt,
      clubConfig.venues.map((v) => v.name),
      {
        savedTextDefaults: {
          template: 'Записываемся!',
          payment: 'E-transfer ${{price}} {{currency}} на soulful@example.com',
        },
      },
    );

    const settings = values.settings as Record<string, unknown>;

    expect(values.registrationText).toBeUndefined();
    expect(settings.payment).toBeUndefined();
    expect(settings.template).toBe('[QA-TEST] AI Game');

    const rendered = formattedClubEvent({
      date: String(values.date),
      endDate: String(values.endDate),
      startsAt: '2027-01-01T00:00:00.000Z',
      endsAt: '2027-01-01T04:00:00.000Z',
      venue: {
        name: '50 High Park Ave',
        address: '50 High Park Ave, Toronto',
        aliases: [],
        parking: 'Подземный паркинг',
        contact: '',
        defaults: {},
      },
      settings: {
        startTime: String(settings.startTime),
        endTime: String(settings.endTime),
        price: Number(settings.price),
        currency: 'CAD',
        payment: 'E-transfer ${{price}} {{currency}} на soulful@example.com',
        min: Number(settings.min),
        max: Number(settings.max),
        template: String(settings.template),
        announcementTemplate: '',
        announcementLink: true,
      },
    });

    expect(rendered).toContain('[QA-TEST] AI Game');
    expect(rendered).toContain('31 декабря 2026');
    expect(rendered).toContain('7:00 PM–11:00 PM');
    expect(rendered).toContain('50 High Park Ave');
    expect(rendered).toContain('$15 CAD');
    expect(rendered).toContain('E-transfer $15 CAD на soulful@example.com');
  });

  it('preserves explicit custom registrationText and explicit payment instructions when requested on create_event', () => {
    const customPrompt =
      'Создай игру на 31 декабря 2026 в 50 High Park Ave, реквизиты: e-transfer на pay@club.ca, текст поста: Особый вечер мафии 31 декабря';

    expect(hasExplicitRegistrationTextCue(customPrompt)).toBe(true);
    expect(hasExplicitPaymentInstructionsCue(customPrompt)).toBe(true);

    const values = eventRequestValues(
      {
        action: 'create_event',
        venueRef: 'V1',
        eventRef: null,
        date: '2026-12-31',
        endDate: null,
        startTime: null,
        endTime: null,
        missing: null,
        eventPatch: {
          payment: 'e-transfer на pay@club.ca',
          registrationText: 'Особый вечер мафии 31 декабря',
        },
      },
      { venueId: 1, venue: '50 High Park Ave' },
      '2026-12-27T17:00:00Z',
      customPrompt,
      clubConfig.venues.map((v) => v.name),
    );

    expect(values.registrationText).toBe('Особый вечер мафии 31 декабря');
    expect((values.settings as Record<string, unknown>).payment).toBe('e-transfer на pay@club.ca');
  });
});
