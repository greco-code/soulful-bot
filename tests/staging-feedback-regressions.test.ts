import { aiEvents } from '../src/features/administration/commands/aiEvents';
import { personalText } from '../src/features/administration/commands/personalAdmin';
import { aiAttendance, handleAiAttendance } from '../src/features/attendance/commands/aiAttendance';
import { attendanceAction } from '../src/features/attendance/attendanceIntent';
import { attendance } from '../src/features/attendance/attendance';
import { attendanceReviews } from '../src/features/attendance/attendanceReviews';
import { adminSessions } from '../src/features/administration/adminSessions';
import { broadcasts } from '../src/features/delivery/broadcasts';
import { notifications } from '../src/features/delivery/notifications';
import { handleAiDelivery } from '../src/features/delivery/commands/aiDelivery';
import { renderRoster } from '../src/features/delivery/rosterPresentation';
import { groupAndOrderRoster } from '../src/features/attendance/rosterGrouping';
import { eventDiscovery } from '../src/features/events/eventDiscovery';
import { eventDrafts } from '../src/features/events/eventDrafts';
import { eventLabel } from '../src/features/events/eventDiscoveryValues';
import { renderAnnouncement, renderEvent } from '../src/features/events/eventDraftValues';
import {
  defaultAnnouncementTemplate,
  defaultEventTemplate,
  formatTime12h,
  formatTimeRange12h,
  formatTorontoDate,
  formatTorontoDateTime,
  settingsSummary,
  venueSummary,
} from '../src/features/events/eventPresentation';
import {
  extractBroadcastText,
  matchDirectClubSettingsQuery,
  matchDirectRosterMutation,
  matchDirectRosterQuery,
  matchDirectSelfAttendance,
  parseNameAndGuests,
} from '../src/features/events/nlEventParser';
import {
  isNameGroundedInRequest,
  matchAttendeeByName,
  normalizeRussianNameToNominative,
} from '../src/features/events/russianNames';
import { organisations } from '../src/features/organisations/organisations';
import { playerCallback } from '../src/features/player/commands/playerMenu';
import { playerEvents } from '../src/features/player/playerEvents';
import { renderPlayerEventCard } from '../src/features/player/playerPresentation';
import { interpretEvent } from '../src/ai/gemini';
import { context, user, botInfo } from './fixtures';
import type { AdminSession } from '../src/features/administration/adminSessionService';
import type { EventCard } from '../src/features/events/eventDiscoveryService';

jest.mock('../src/ai/gemini', () => ({ interpretEvent: jest.fn() }));

const aiConfig = { apiKey: 'synthetic-key', model: 'gemini-3.5-flash-lite' };

const clubConfig = {
  revision: 4,
  defaults: {
    startTime: '18:00',
    endTime: '22:00',
    min: 8,
    max: 25,
    price: 20,
    currency: 'CAD',
    payment: 'E-transfer на club@example.test',
    template: defaultEventTemplate,
    announcementTemplate: defaultAnnouncementTemplate,
  },
  venues: [
    {
      id: 1,
      name: '50 High Park Ave',
      aliases: ['High Park'],
      address: '50 High Park Ave, Toronto',
      parking: 'Visitor parking',
      contact: '@host',
      defaults: {},
    },
  ],
  destinations: [
    {
      id: 10,
      organisation_id: 1,
      name: 'Main Chat',
      chat_id: '-1001',
      topic_id: 0,
      purposes: [
        'registrations' as const,
        'announcements' as const,
        'notifications' as const,
        'admin' as const,
      ],
      is_private: true,
    },
  ],
};

const dec27Event: EventCard = {
  id: 5,
  revision: 1,
  venue: '50 High Park Ave',
  description: 'Игровой вечер',
  starts_at: new Date('2026-12-27T23:00:00.000Z'), // Dec 27 6:00 PM EST
  ends_at: new Date('2026-12-28T03:00:00.000Z'), // Dec 27 10:00 PM EST
  cancelled: false,
  minimum: 8,
  max_attendees: 25,
  attendance: 6,
  registered: 1,
  destination_name: 'Main Chat',
  registration_deleted: false,
};

function makeAdminCtx(
  text: string,
  sessionOverride: Partial<AdminSession> = {},
  replyMessageId?: number,
) {
  const fixture = context({
    update_id: 101,
    message: {
      message_id: 40,
      date: Math.floor(new Date('2026-12-27T15:37:00Z').getTime() / 1000),
      from: { ...user, first_name: 'George', last_name: '' },
      chat: { id: 123, type: 'private', first_name: 'George' },
      text,
      ...(replyMessageId
        ? {
            reply_to_message: {
              message_id: replyMessageId,
              date: 0,
              chat: { id: 123, type: 'private' as const, first_name: 'George' },
              from: botInfo,
              text: 'Пришлите точный текст сообщения участникам.',
              reply_to_message: undefined,
            },
          }
        : {}),
    },
  });

  fixture.ctx.destination = undefined;
  fixture.ctx.adminSession = {
    actor_id: '123',
    chat_id: '123',
    organisation_id: 1,
    token: 'tok-1',
    revision: 1,
    form: null,
    form_expires_at: null,
    ...sessionOverride,
  };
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
  jest.mocked(eventDiscovery.list).mockResolvedValue([dec27Event]);
  jest.mocked(eventDiscovery.event).mockResolvedValue(dec27Event);
  jest.mocked(eventDiscovery.lookup).mockResolvedValue(null);
  jest.mocked(attendanceReviews.get).mockResolvedValue(undefined);
  jest.mocked(attendanceReviews.events).mockResolvedValue([
    {
      id: 5,
      revision: 1,
      venue: '50 High Park Ave',
      starts_at: dec27Event.starts_at,
      ends_at: dec27Event.ends_at,
      chat_id: '-1001',
      topic_id: 0,
      message_id: 50,
    },
  ]);
  jest.mocked(attendance.change).mockResolvedValue({
    status: 'changed',
    before: 0,
    after: 6,
    maxAttendees: 25,
    replayed: false,
  });
  jest.mocked(adminSessions.change).mockImplementation(async (old, patch) => ({
    ...old,
    revision: old.revision + 1,
    token: 'tok-next',
    organisation_id:
      patch.organisationId === undefined ? old.organisation_id : patch.organisationId,
    form: patch.form === undefined ? old.form : patch.form,
  }));
});

describe('Fix 1: Human-language Russian NL understanding, declensions, transliteration, and follow-ups', () => {
  it('normalizes Russian inflected names to nominative without corrupting nominative names', () => {
    expect(normalizeRussianNameToNominative('Алину')).toBe('Алина');
    expect(normalizeRussianNameToNominative('Джорджа')).toBe('Джордж');
    expect(normalizeRussianNameToNominative('Максима')).toBe('Максим');
    expect(normalizeRussianNameToNominative('Марию')).toBe('Мария');
    expect(normalizeRussianNameToNominative('Олю')).toBe('Оля');
    expect(normalizeRussianNameToNominative('Илью')).toBe('Илья');
    expect(normalizeRussianNameToNominative('Алина')).toBe('Алина');
    expect(normalizeRussianNameToNominative('Анна')).toBe('Анна');
    expect(normalizeRussianNameToNominative('George')).toBe('George');
  });

  it('parses natural Russian and English guest phrases accurately', () => {
    expect(parseNameAndGuests('Алину и 5 ее гостей')).toEqual({ name: 'Алину', guests: 5 });
    expect(parseNameAndGuests('Алину и 5 её гостей')).toEqual({ name: 'Алину', guests: 5 });
    expect(parseNameAndGuests('Ивана и 3 его гостя')).toEqual({ name: 'Ивана', guests: 3 });
    expect(parseNameAndGuests('Максима с 2 гостями')).toEqual({ name: 'Максима', guests: 2 });
    expect(parseNameAndGuests('Алину плюс 4 гостей')).toEqual({ name: 'Алину', guests: 4 });
    expect(parseNameAndGuests('Алину +5')).toEqual({ name: 'Алину', guests: 5 });
    expect(parseNameAndGuests('Алину и двух гостей')).toEqual({ name: 'Алину', guests: 2 });
    expect(parseNameAndGuests('Alina and 5 guests')).toEqual({ name: 'Alina', guests: 5 });
  });

  it('matches "Добавь Алину и 5 ее гостей" and executes manual_add(Алина, guests=5) directly', async () => {
    expect(matchDirectRosterMutation('Добавь Алину и 5 ее гостей')).toEqual({
      matched: true,
      kind: 'manual_add',
      name: 'Алина',
      guests: 5,
    });

    const { ctx, telegram } = makeAdminCtx('Добавь Алину и 5 ее гостей');

    await aiEvents(aiConfig)(ctx, jest.fn());

    expect(attendance.change).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 5,
        action: { kind: 'manual_add', name: 'Алина', guests: 5 },
      }),
    );

    const out = sentTexts(telegram);

    expect(out).toContain('Алина (+5 гостей)');
    expect(out).not.toContain('Управлять другими участниками может только администратор');
    expect(out).not.toContain('George · ');
  });

  it('matches Cyrillic/Latin transliteration + Russian declensions for roster removal', () => {
    const roster = [
      { id: 1, name: 'George', user_id: '123', guest_of_user_id: null },
      { id: 2, name: 'George (+1)', user_id: null, guest_of_user_id: '123' },
      { id: 3, name: 'Алина', user_id: null, guest_of_user_id: null },
      { id: 4, name: 'Алина (+1)', user_id: null, guest_of_user_id: null },
      { id: 5, name: 'Максим', user_id: null, guest_of_user_id: null },
    ];

    expect(matchAttendeeByName(roster, 'джорджа').map((r) => r.name)).toEqual(['George']);
    expect(matchAttendeeByName(roster, 'Джорджа').map((r) => r.name)).toEqual(['George']);
    expect(matchAttendeeByName(roster, 'алину').map((r) => r.name)).toEqual(['Алина']);
    expect(matchAttendeeByName(roster, 'алины').map((r) => r.name)).toEqual(['Алина']);
    expect(matchAttendeeByName(roster, 'максима').map((r) => r.name)).toEqual(['Максим']);
    expect(matchAttendeeByName(roster, 'Alina').map((r) => r.name)).toEqual(['Алина']);
  });

  it('validates grounded inflected/transliterated names while still rejecting fabricated names', () => {
    expect(isNameGroundedInRequest('Алина', 'Добавь Алину и 5 ее гостей')).toBe(true);
    expect(isNameGroundedInRequest('Джордж', 'удали джорджа')).toBe(true);
    expect(isNameGroundedInRequest('Незнакомец', 'Добавь Алину')).toBe(false);

    expect(() =>
      attendanceAction({ kind: 'manual_add', name: '' }, true, 'George', 'Добавь'),
    ).toThrow('Укажите точное имя участника.');
    expect(() =>
      attendanceAction({ kind: 'manual_add', name: 'Алина' }, false, 'Player', 'Добавь Алину'),
    ).toThrow('Управлять другими участниками может только администратор.');
  });

  it('resumes a pending manual_add prompt when admin replies bare "Алина" instead of routing to /profile', async () => {
    jest.mocked(attendanceReviews.get).mockResolvedValue({
      id: 'pending-name-1',
      request: 'Добавь и 5 ее гостей',
      event_id: 5,
      event_revision: 1,
      message_id: '88',
      target_id: null,
      action: null,
    });

    const { ctx, telegram } = makeAdminCtx('Алина');

    await aiAttendance(aiConfig, 'review')(ctx, jest.fn());

    expect(attendance.change).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 5,
        action: { kind: 'manual_add', name: 'Алина', guests: 5 },
      }),
    );
    expect(sentTexts(telegram)).not.toContain('/profile');
  });

  it('handles contextual roster follow-ups like "и покажи новый состав"', async () => {
    expect(matchDirectRosterQuery('и покажи новый состав')).toEqual({ matched: true });
    expect(matchDirectRosterQuery('покажи новый состав')).toEqual({ matched: true });

    jest.mocked(eventDiscovery.roster).mockResolvedValue([
      { name: 'Алина', guest: false, total: 6, playerNumber: 1 },
      { name: 'Алина (+1)', guest: true, total: 6 },
    ]);

    const { ctx, telegram } = makeAdminCtx('и покажи новый состав');

    await aiEvents(aiConfig)(ctx, jest.fn());

    expect(eventDiscovery.roster).toHaveBeenCalledWith(expect.anything(), 5, 0);
    expect(sentTexts(telegram)).toContain('1. Алина');
    expect(sentTexts(telegram)).toContain('   ↳ Алина (+1)');
  });
});

describe('Fix 2: Manual guests rendered as nested guests in group posts & rosters', () => {
  it('groups manual guests nested under their host without (+1 #N) suffixes and preserves accurate totals', () => {
    const rawRows = [
      { id: 1, name: 'Алина', user_id: null, guest_of_user_id: null, username: null },
      { id: 2, name: 'Алина (+1)', user_id: null, guest_of_user_id: null, username: null },
      { id: 3, name: 'Алина (+1 #2)', user_id: null, guest_of_user_id: null, username: null },
      { id: 4, name: 'Алина (+1 #3)', user_id: null, guest_of_user_id: null, username: null },
      { id: 5, name: 'Алина (+1 #4)', user_id: null, guest_of_user_id: null, username: null },
      { id: 6, name: 'Алина (+1 #5)', user_id: null, guest_of_user_id: null, username: null },
      { id: 7, name: 'George', user_id: '123', guest_of_user_id: null, username: 'george' },
      { id: 8, name: 'George (+1)', user_id: null, guest_of_user_id: '123', username: null },
    ];

    const grouped = groupAndOrderRoster(rawRows);
    const rendered = renderRoster('Игра', grouped);

    expect(rendered).toContain(
      [
        '1. Алина',
        '   ↳ Алина (+1)',
        '   ↳ Алина (+1)',
        '   ↳ Алина (+1)',
        '   ↳ Алина (+1)',
        '   ↳ Алина (+1)',
        '2. George (@george)',
        '   ↳ George (+1)',
      ].join('\n'),
    );
    expect(rendered).not.toContain('(+1 #2)');
    expect(rendered).not.toContain('2. Алина (+1)');
    expect(rendered).toContain('<b>Всего участников: 8</b>');
  });
});

describe('Fixes 3, 4 & 5: No actor prefix, 12-hour AM/PM time, text dates, no "(по Торонто)"', () => {
  it('formats 12-hour AM/PM times without seconds and readable Russian text dates', () => {
    expect(formatTime12h('00:00')).toBe('12:00 AM');
    expect(formatTime12h('12:00')).toBe('12:00 PM');
    expect(formatTime12h('18:00')).toBe('6:00 PM');
    expect(formatTimeRange12h('18:00', '22:00')).toBe('6:00 PM–10:00 PM');

    const date = new Date('2026-12-27T23:00:00.000Z'); // Dec 27 6:00 PM EST

    expect(formatTorontoDate(date)).toBe('27 декабря 2026');
    expect(formatTorontoDateTime(date)).toBe('27 декабря 2026, 6:00 PM');
    expect(eventLabel(dec27Event, true)).toContain('🗓 27 декабря 2026');
    expect(eventLabel(dec27Event, true)).toContain('🕐 6:00 PM–10:00 PM');
    expect(eventLabel(dec27Event, true)).not.toMatch(/18:00|22:00|27\.12\.2026|по Торонто/);
  });

  it('removes "(по Торонто)" and 24-hour times from registration posts, announcements, player cards, and summaries', () => {
    const snapshot = {
      presentationVersion: 3 as const,
      venue: clubConfig.venues[0],
      settings: clubConfig.defaults,
      date: '2026-12-27',
      endDate: '2026-12-27',
      startsAt: '2026-12-27T23:00:00.000Z',
      endsAt: '2026-12-28T03:00:00.000Z',
    };

    const post = renderEvent(snapshot);
    const announcement = renderAnnouncement(snapshot);

    const card = renderPlayerEventCard(
      {
        id: 5,
        organisationId: 1,
        organisationName: 'Soulful Mafclub',
        venueName: '50 High Park Ave',
        address: '50 High Park Ave, Toronto',
        parking: '',
        contact: '',
        description: 'Игра',
        date: '2026-12-27',
        endDate: '2026-12-27',
        startTime: '18:00',
        endTime: '22:00',
        startsAt: dec27Event.starts_at,
        endsAt: dec27Event.ends_at,
        price: 20,
        currency: 'CAD',
        payment: '',
        maxAttendees: 25,
        attendance: 6,
        registered: true,
        guestCount: 0,
        chatId: '-1001',
        topicId: 0,
        messageId: '50',
        postLink: null,
        roster: [
          { name: 'Алина', guest: false },
          { name: 'Алина (+1)', guest: true },
        ],
      },
      'ev',
      0,
    );

    for (const rendered of [
      post,
      announcement,
      card.text,
      settingsSummary(clubConfig.defaults),
      venueSummary(clubConfig.venues[0]),
    ]) {
      expect(rendered).not.toMatch(/по Торонто|America\/Toronto|\b18:00\b|\b22:00\b/);
    }

    expect(post).toContain('Воскресенье, 27 декабря 2026, 6:00 PM–10:00 PM');
    expect(card.text).toContain('6:00 PM–10:00 PM');
    expect(card.text).toContain('   ↳ Алина (+1)');
  });
});

describe('Fix 6: Inline broadcast text extraction & deterministic reply-to-prompt handling', () => {
  it('extracts inline broadcast text from "Теперь сообщи всем что я опаздываю" and jumps straight to preview', async () => {
    expect(extractBroadcastText('Теперь сообщи всем что я опаздываю')).toBe('Я опаздываю');
    expect(extractBroadcastText('Напиши всем: игра переносится на 7')).toBe(
      'игра переносится на 7',
    );

    jest
      .mocked(broadcasts.prepare)
      .mockResolvedValue({ id: 'bcast-1', destination: 'Main Chat', count: 5 });

    const { ctx, telegram } = makeAdminCtx('Теперь сообщи всем что я опаздываю');

    await aiEvents(aiConfig)(ctx, jest.fn());

    expect(broadcasts.prepare).toHaveBeenCalledWith(expect.anything(), 5, 'Я опаздываю');
    expect(sentTexts(telegram)).toContain('Я опаздываю');
    expect(sentTexts(telegram)).not.toContain('Пришлите точный текст');
  });

  it('prompts with a deterministic broadcast form when text is omitted, and replying "Я опаздываю" renders preview', async () => {
    let savedForm: AdminSession['form'] = null;

    jest.mocked(adminSessions.change).mockImplementation(async (old, patch) => {
      savedForm = patch.form === undefined ? old.form : patch.form;

      return {
        ...old,
        revision: old.revision + 1,
        token: 'tok-bcast',
        form: savedForm,
      };
    });

    const step1 = makeAdminCtx('Сообщи участникам');

    await handleAiDelivery(
      step1.ctx,
      step1.ctx.adminSession!,
      {
        action: 'notify_attendees',
        venueRef: null,
        eventRef: 'E1',
        date: null,
        endDate: null,
        startTime: null,
        endTime: null,
        missing: null,
      },
      clubConfig,
      [dec27Event],
      'Сообщи участникам',
    );

    expect(savedForm).toMatchObject({ kind: 'broadcast', field: 'body' });
    expect(adminSessions.rememberPrompt).toHaveBeenCalled();

    jest
      .mocked(broadcasts.prepare)
      .mockResolvedValue({ id: 'bcast-2', destination: 'Main Chat', count: 4 });

    // User replies directly to the bot prompt with "Я опаздываю"
    const step2 = makeAdminCtx('Я опаздываю', { form: savedForm, input_message_id: 99 }, 99);
    const next = jest.fn();

    await personalText(step2.ctx, next);

    expect(next).not.toHaveBeenCalled();
    expect(broadcasts.prepare).toHaveBeenCalledWith(expect.anything(), 5, 'Я опаздываю');
    expect(sentTexts(step2.telegram)).toContain('Я опаздываю');
    expect(sentTexts(step2.telegram)).not.toContain('Не удалось разобрать запрос');
  });
});

describe('Fix 7: Confirmation & clarification audit rules', () => {
  it('answers read-only club notification queries immediately without asking org vs event scope', async () => {
    expect(
      matchDirectClubSettingsQuery('какие у нас уведомления настроены в клубе?', '2026-12-27'),
    ).toEqual({ matched: true, action: 'show_notifications' });

    jest.spyOn(notifications, 'configure').mockResolvedValue({
      effective: {
        announcement: { enabled: true },
        minimum_reached: { enabled: true },
        below_minimum: { enabled: false },
      },
      defaults: {
        announcement: { enabled: true },
        minimum_reached: { enabled: true },
        below_minimum: { enabled: false },
      },
      overrides: {},
    });

    const { ctx, telegram } = makeAdminCtx('какие у нас уведомления настроены в клубе?');

    await aiEvents(aiConfig)(ctx, jest.fn());

    const out = sentTexts(telegram);

    expect(out).toContain('Настройки организации');
    expect(out).toContain('Уведомления:');
    expect(out).not.toContain(
      'Изменить/показать настройки всей организации или отдельного события',
    );
  });

  it('executes unambiguous self sign-up ("Добавь меня") immediately with no Да/Нет prompt and no George · prefix', async () => {
    expect(matchDirectSelfAttendance('Добавь меня')).toEqual({ matched: true, kind: 'register' });

    jest.mocked(attendance.change).mockResolvedValue({
      status: 'changed',
      before: 0,
      after: 1,
      maxAttendees: 25,
      replayed: false,
    });

    const { ctx, telegram } = makeAdminCtx('Добавь меня');

    await aiEvents(aiConfig)(ctx, jest.fn());

    expect(attendance.change).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 5,
        action: { kind: 'register', name: 'George' },
      }),
    );

    const out = sentTexts(telegram);

    expect(out).toContain('50 High Park Ave · 27 декабря 2026, 6:00 PM');
    expect(out).toContain('✅');
    expect(out).not.toContain('George · ');
    expect(out).not.toContain('aiatt:y:');
    expect(out).not.toMatch(/27\.12\.2026|18:00:00/);
  });

  it('shows 1-tap inline event buttons when 2+ upcoming events exist and target is genuinely ambiguous', async () => {
    const secondEvent = {
      id: 12,
      revision: 1,
      venue: '90 Stadium Road',
      starts_at: new Date('2026-12-29T01:00:00.000Z'),
      ends_at: new Date('2026-12-29T04:30:00.000Z'),
      chat_id: '-1001',
      topic_id: 0,
      message_id: 51,
    };

    jest.mocked(attendanceReviews.prepare).mockResolvedValue({
      id: '00000000-0000-4000-8000-000000000077',
      request: 'Добавь меня',
      event_id: null,
      event_revision: null,
      message_id: null,
      target_id: null,
      action: { kind: 'register', name: 'George' },
    });

    const { ctx, telegram } = makeAdminCtx('Добавь меня');

    await handleAiAttendance(
      ctx,
      {
        action: 'attendance',
        attendance: { kind: 'register' },
        venueRef: null,
        eventRef: null,
        date: null,
        endDate: null,
        startTime: null,
        endTime: null,
        missing: null,
      },
      'Добавь меня',
      undefined,
      [
        {
          id: 5,
          revision: 1,
          venue: '50 High Park Ave',
          starts_at: dec27Event.starts_at,
          ends_at: dec27Event.ends_at,
          chat_id: '-1001',
          topic_id: 0,
          message_id: 50,
        },
        secondEvent,
      ],
    );

    const payload = JSON.stringify(telegram.mock.calls);

    expect(payload).toContain('aiatt:e:00000000-0000-4000-8000-000000000077:5');
    expect(payload).toContain('aiatt:e:00000000-0000-4000-8000-000000000077:12');
    expect(payload).not.toContain('George · ');
  });

  it('cancels 0-guest player registration in 1 tap from DM card, while keeping confirmation when player has guests', async () => {
    const basePlayerEvent = {
      id: 5,
      organisationId: 1,
      organisationName: 'Soulful Mafclub',
      venueName: '50 High Park Ave',
      address: '50 High Park Ave, Toronto',
      parking: '',
      contact: '',
      description: 'Игра',
      date: '2026-12-27',
      endDate: '2026-12-27',
      startTime: '18:00',
      endTime: '22:00',
      startsAt: dec27Event.starts_at,
      endsAt: dec27Event.ends_at,
      price: 20,
      currency: 'CAD',
      payment: '',
      maxAttendees: 25,
      attendance: 1,
      registered: true,
      guestCount: 0,
      chatId: '-1001',
      topicId: 0,
      messageId: '50',
      postLink: null,
      roster: [],
    };

    // Case A: 0 guests -> executes immediately without confirmation screen
    jest.mocked(playerEvents.event).mockResolvedValueOnce(basePlayerEvent);
    jest
      .mocked(playerEvents.event)
      .mockResolvedValueOnce({ ...basePlayerEvent, registered: false });

    const cb0 = context({
      update_id: 201,
      callback_query: {
        id: 'cb0',
        from: user,
        chat_instance: 'ci',
        data: 'p:a:u:5:ev:0',
        message: {
          message_id: 10,
          date: 0,
          chat: { id: 123, type: 'private', first_name: 'George' },
          text: 'Card',
        },
      },
    });

    await playerCallback(cb0.ctx);
    expect(attendance.change).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: 5, action: { kind: 'unregister' } }),
    );

    // Case B: 2 guests -> shows guest-warning confirmation screen first
    jest.mocked(attendance.change).mockClear();
    jest.mocked(playerEvents.event).mockResolvedValueOnce({ ...basePlayerEvent, guestCount: 2 });

    const cb2 = context({
      update_id: 202,
      callback_query: {
        id: 'cb2',
        from: user,
        chat_instance: 'ci',
        data: 'p:a:u:5:ev:0',
        message: {
          message_id: 10,
          date: 0,
          chat: { id: 123, type: 'private', first_name: 'George' },
          text: 'Card',
        },
      },
    });

    await playerCallback(cb2.ctx);
    expect(attendance.change).not.toHaveBeenCalled();
    expect(JSON.stringify(cb2.telegram.mock.calls)).toContain('p:a:uk:5:ev:0');
  });
});
