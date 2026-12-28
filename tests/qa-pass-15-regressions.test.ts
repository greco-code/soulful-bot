import { interpretEvent } from '../src/ai/gemini';
import { conversationMemory } from '../src/ai/conversationMemory';
import { AiError } from '../src/ai/eventIntent';
import { adminSessions } from '../src/features/administration/adminSessions';
import type { AdminSession } from '../src/features/administration/adminSessionService';
import { aiEvents } from '../src/features/administration/commands/aiEvents';
import { eventDrafts } from '../src/features/events/eventDrafts';
import { eventDiscovery } from '../src/features/events/eventDiscovery';
import type { EventCard } from '../src/features/events/eventDiscoveryService';
import {
  defaultAnnouncementTemplate,
  defaultEventTemplate,
} from '../src/features/events/eventPresentation';
import { currentRegistrationText } from '../src/features/events/eventPreparation';
import { renderEvent, type EventSnapshot } from '../src/features/events/eventDraftValues';
import {
  isNextEventFollowUp,
  resolveNextUpcomingEvent,
} from '../src/features/events/nlEventParser';
import { organisations } from '../src/features/organisations/organisations';
import { playerProfiles } from '../src/features/profiles/playerProfiles';
import { context, user } from './fixtures';
import type { EventPayload } from '../src/features/events/eventDraftTypes';

jest.mock('../src/ai/gemini', () => ({ interpretEvent: jest.fn() }));

const aiConfig = { apiKey: 'synthetic-key', model: 'gemini-3.5-flash-lite' };

const clubConfig = {
  revision: 4,
  defaults: {
    startTime: '18:00',
    endTime: '23:00',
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
      name: '90 Stadium Road',
      aliases: ['Stadium'],
      address: '90 Stadium Road, Toronto',
      parking: 'Visitor parking',
      contact: '@host',
      defaults: {},
    },
  ],
  defaultVenueId: 1,
  destinations: [],
};

const jan3Event: EventCard = {
  id: 15,
  revision: 1,
  venue: '90 Stadium Road',
  description: 'Игровой вечер',
  starts_at: new Date('2027-01-03T23:00:00.000Z'),
  ends_at: new Date('2027-01-04T04:00:00.000Z'),
  cancelled: false,
  minimum: 8,
  max_attendees: 25,
  attendance: 1,
  registered: 1,
  destination_name: 'Main Chat',
  registration_deleted: false,
  chat_id: '-1001',
  topic_id: 0,
  message_id: '103',
};

const jan10Event: EventCard = {
  ...jan3Event,
  id: 21,
  venue: '50 High Park Ave',
  starts_at: new Date('2027-01-10T22:00:00.000Z'),
  ends_at: new Date('2027-01-11T03:00:00.000Z'),
  message_id: '140',
};

const snapshot: EventSnapshot = {
  presentationVersion: 3,
  venue: {
    name: '90 Stadium Road',
    address: '90 Stadium Road, Toronto',
    parking: 'Visitor parking',
    contact: '@host',
    aliases: [],
    defaults: {},
  },
  settings: {
    startTime: '18:00',
    endTime: '23:00',
    price: 20,
    currency: 'CAD',
    payment: 'E-transfer',
    min: 8,
    max: 25,
    template: defaultEventTemplate,
    announcementTemplate: defaultAnnouncementTemplate,
  },
  date: '2027-01-03',
  endDate: '2027-01-03',
  startsAt: '2027-01-03T23:00:00.000Z',
  endsAt: '2027-01-04T04:00:00.000Z',
};

function makeAdminCtx(text: string) {
  const session: AdminSession = {
    actor_id: '10',
    chat_id: '10',
    topic_id: 0,
    organisation_id: 1,
    panel_message_id: 900,
    panel_expires_at: new Date(Date.now() + 3_600_000),
    input_message_id: null,
    form_expires_at: null,
    revision: 1,
    token: 'tok-1',
    form: null,
    event_list: null,
  };

  const { ctx, telegram } = context({
    update_id: Math.floor(Math.random() * 100000) + 1,
    message: {
      message_id: 200,
      date: 1766862360,
      chat: { id: 10, type: 'private', first_name: 'George' },
      from: {
        ...user,
        id: 10,
        first_name: 'George',
        last_name: undefined,
        username: 'George_vesper',
      },
      text,
    },
  });

  ctx.adminSession = session;
  ctx.adminActor = {
    actorId: 10,
    organisationId: 1,
    chatId: 10,
    topicId: 0,
    privateChat: true,
  };

  jest.spyOn(ctx.api, 'getChat').mockResolvedValue({
    id: 10,
    type: 'private',
    first_name: 'George',
    accent_color_id: 0,
    max_reaction_count: 11,
  });

  return { ctx, telegram };
}

function sentTexts(telegram: jest.Mock): string {
  return telegram.mock.calls
    .filter(([, method]) => method === 'sendMessage' || method === 'editMessageText')
    .map(([, , payload]) => String((payload as { text?: string })?.text ?? ''))
    .join('\n---\n');
}

describe('P15-BUG-01: edit preview body uses the new 12-hour schedule', () => {
  it('treats a legacy 24h + (по Торонто) auto post as generated text, not a custom body', () => {
    const rendered = renderEvent(snapshot);

    const legacy = rendered
      .replace('6:00 PM–11:00 PM', '18:00–23:00')
      .replace(/🕐 ([^\n]+)/u, '🕐 $1 (по Торонто)');

    const saved: EventPayload = {
      snapshot,
      registration: {
        id: 10,
        organisation_id: 1,
        name: 'Players',
        chat_id: '-1001',
        topic_id: 0,
        purposes: ['registrations'],
        is_private: false,
      },
      announcements: [],
    };

    expect(legacy).toContain('18:00–23:00');
    expect(legacy).toContain('(по Торонто)');
    expect(currentRegistrationText(legacy, saved)).toBeUndefined();
    expect(currentRegistrationText(rendered, saved)).toBeUndefined();
    expect(currentRegistrationText('Revised custom text', saved)).toBe('Revised custom text');
  });
});

describe('P15-BUG-02: next-game follow-up after a roster query', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    conversationMemory.clear();

    jest.mocked(organisations.list).mockResolvedValue([{ id: 1, name: 'Soulful Mafclub' }]);
    jest.mocked(organisations.isAppAdmin).mockResolvedValue(true);
    jest.mocked(organisations.canManage).mockResolvedValue(true);
    jest.mocked(eventDrafts.configuration).mockResolvedValue(clubConfig as never);
    jest.mocked(eventDiscovery.list).mockResolvedValue([jan3Event, jan10Event]);
    jest
      .mocked(eventDiscovery.event)
      .mockImplementation(async (_actor, id) => (id === 21 ? jan10Event : jan3Event));
    jest.mocked(eventDiscovery.mapping).mockResolvedValue({
      event_id: 15,
      draft_id: null,
      search: '',
    });
    jest.mocked(eventDiscovery.hostNames).mockResolvedValue(new Map());
    jest.mocked(eventDiscovery.saveCard).mockResolvedValue(undefined);
    jest
      .mocked(eventDiscovery.roster)
      .mockImplementation(async (_actor, id) =>
        id === 21
          ? [{ name: 'Максим', guest: false, total: 1, playerNumber: 1 }]
          : [{ name: 'George', guest: false, total: 1, playerNumber: 1 }],
      );
    jest.mocked(playerProfiles.get).mockResolvedValue({
      nickname: null,
      input_message_id: null,
      input_expires_at: null,
    });
    jest.mocked(adminSessions.change).mockImplementation(async (old, patch) => ({
      ...old,
      revision: old.revision + 1,
      token: 'tok-2',
      form: patch.form === undefined ? old.form : patch.form,
    }));
    jest.mocked(adminSessions.rememberPanel).mockResolvedValue(undefined);
    jest.mocked(adminSessions.rememberAiMessage).mockResolvedValue(undefined);
  });

  afterEach(() => {
    conversationMemory.clear();
  });

  it('recognises next-game follow-up phrases and resolves the later upcoming game', () => {
    expect(isNextEventFollowUp('а на следующую?')).toBe(true);
    expect(isNextEventFollowUp('на следующую')).toBe(true);
    expect(isNextEventFollowUp('next game')).toBe(true);
    expect(isNextEventFollowUp('в следующую субботу')).toBe(false);

    const next = resolveNextUpcomingEvent([jan3Event, jan10Event], 15);

    expect(next).toMatchObject({ status: 'resolved', event: { id: 21 } });
    expect(resolveNextUpcomingEvent([jan3Event, jan10Event], 21)).toEqual({ status: 'none' });
    expect(resolveNextUpcomingEvent([jan3Event, jan10Event], null)).toEqual({
      status: 'ambiguous',
    });
  });

  it('advances from the Jan 3 roster to the next game without calling Gemini', async () => {
    conversationMemory.record(10, 10, {
      user: 'покажи состав игры 3 января',
      botAction: 'attendance_query:roster',
      eventRefHint: 'id:15',
    });

    jest.mocked(interpretEvent).mockRejectedValue(new AiError('ai_unavailable'));

    const { ctx, telegram } = makeAdminCtx('а на следующую?');

    await aiEvents(aiConfig, 'intent')(ctx, jest.fn());

    expect(interpretEvent).not.toHaveBeenCalled();
    expect(eventDiscovery.roster).toHaveBeenCalledWith(expect.anything(), 21, 0);
    expect(sentTexts(telegram)).toContain('Максим');
    expect(sentTexts(telegram)).not.toContain('ИИ сейчас недоступен');
    expect(sentTexts(telegram)).not.toContain('George');
  });

  it('says there is no next game when the remembered roster is already the last upcoming game', async () => {
    jest.mocked(eventDiscovery.list).mockResolvedValue([jan3Event]);
    conversationMemory.record(10, 10, {
      user: 'покажи состав игры 3 января',
      botAction: 'attendance_query:roster',
      eventRefHint: 'id:15',
    });

    const { ctx, telegram } = makeAdminCtx('а на следующую?');

    await aiEvents(aiConfig, 'intent')(ctx, jest.fn());

    expect(interpretEvent).not.toHaveBeenCalled();
    expect(eventDiscovery.roster).not.toHaveBeenCalled();
    expect(sentTexts(telegram)).toContain('Следующей предстоящей игры нет.');
  });

  it('asks with a picker when the follow-up has no remembered game and several upcoming games exist', async () => {
    const { ctx, telegram } = makeAdminCtx('а на следующую?');

    await aiEvents(aiConfig, 'intent')(ctx, jest.fn());

    expect(interpretEvent).not.toHaveBeenCalled();
    expect(sentTexts(telegram)).toContain('Выберите игру или укажите дату:');
    expect(eventDiscovery.roster).not.toHaveBeenCalled();
  });
});
