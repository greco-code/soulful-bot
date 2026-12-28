import { interpretEvent } from '../src/ai/gemini';
import { conversationMemory } from '../src/ai/conversationMemory';
import { AiError } from '../src/ai/eventIntent';
import { adminSessions } from '../src/features/administration/adminSessions';
import type { AdminSession } from '../src/features/administration/adminSessionService';
import { aiEvents } from '../src/features/administration/commands/aiEvents';
import { eventDrafts } from '../src/features/events/eventDrafts';
import { eventDiscovery } from '../src/features/events/eventDiscovery';
import { discoveryCallback } from '../src/features/events/commands/eventDiscovery';
import type { EventCard } from '../src/features/events/eventDiscoveryService';
import {
  defaultAnnouncementTemplate,
  defaultEventTemplate,
} from '../src/features/events/eventPresentation';
import { resolveNextUpcomingEvent } from '../src/features/events/nlEventParser';
import { organisations } from '../src/features/organisations/organisations';
import { playerProfiles } from '../src/features/profiles/playerProfiles';
import { context, user } from './fixtures';

jest.mock('../src/ai/gemini', () => ({ interpretEvent: jest.fn() }));

const aiConfig = { apiKey: 'synthetic-key', model: 'gemini-3.5-flash-lite' };

const clubConfig = {
  revision: 4,
  defaults: {
    startTime: '17:00',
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
  defaultVenueId: 1,
  destinations: [],
};

const sameDayStart = new Date('2027-02-01T22:00:00.000Z');
const sameDayEnd = new Date('2027-02-02T03:00:00.000Z');

const firstSameDay: EventCard = {
  id: 20,
  revision: 1,
  venue: '50 High Park Ave',
  description: 'Игровой вечер',
  starts_at: sameDayStart,
  ends_at: sameDayEnd,
  cancelled: false,
  minimum: 8,
  max_attendees: 25,
  attendance: 0,
  registered: 0,
  destination_name: 'Main Chat',
  registration_deleted: false,
  chat_id: '-1001',
  topic_id: 0,
  message_id: '133',
};

const secondSameDay: EventCard = {
  ...firstSameDay,
  id: 16,
  message_id: '107',
};

const laterGame: EventCard = {
  ...firstSameDay,
  id: 15,
  venue: '90 Stadium Road',
  starts_at: new Date('2027-02-08T23:00:00.000Z'),
  ends_at: new Date('2027-02-09T04:00:00.000Z'),
  attendance: 1,
  registered: 1,
  message_id: '103',
};

const tiedLaterA: EventCard = {
  ...laterGame,
  id: 31,
  starts_at: new Date('2027-02-08T23:00:00.000Z'),
  ends_at: new Date('2027-02-09T04:00:00.000Z'),
};

const tiedLaterB: EventCard = {
  ...tiedLaterA,
  id: 32,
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

function makeAdminCallback(data: string) {
  const session: AdminSession = {
    actor_id: '10',
    chat_id: '10',
    topic_id: 0,
    organisation_id: 1,
    panel_message_id: 200,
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
    callback_query: {
      id: 'callback-1',
      from: {
        ...user,
        id: 10,
        first_name: 'George',
        last_name: undefined,
        username: 'George_vesper',
      },
      chat_instance: 'test',
      data,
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
      },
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

describe('P16 Case 10: next-game follow-up includes a same-day sibling', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    conversationMemory.clear();

    jest.mocked(organisations.list).mockResolvedValue([{ id: 1, name: 'Soulful Mafclub' }]);
    jest.mocked(organisations.isAppAdmin).mockResolvedValue(true);
    jest.mocked(organisations.canManage).mockResolvedValue(true);
    jest.mocked(eventDrafts.configuration).mockResolvedValue(clubConfig as never);
    jest.mocked(eventDiscovery.list).mockResolvedValue([firstSameDay, secondSameDay, laterGame]);
    jest.mocked(eventDiscovery.event).mockImplementation(async (_actor, id) => {
      if (id === 16) {
        return secondSameDay;
      }

      if (id === 15) {
        return laterGame;
      }

      return firstSameDay;
    });
    jest.mocked(eventDiscovery.mapping).mockResolvedValue({
      event_id: 15,
      draft_id: null,
      search: '',
    });
    jest.mocked(eventDiscovery.hostNames).mockResolvedValue(new Map());
    jest.mocked(eventDiscovery.saveCard).mockResolvedValue(undefined);
    jest.mocked(eventDiscovery.roster).mockImplementation(async (_actor, id) => {
      if (id === 16) {
        return [{ name: 'Алина', guest: false, total: 1, playerNumber: 1 }];
      }

      if (id === 15) {
        return [{ name: 'George', guest: false, total: 1, playerNumber: 1 }];
      }

      return [];
    });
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

  it('resolves the other same-day game before a later date, and asks when the next games are tied', () => {
    expect(resolveNextUpcomingEvent([firstSameDay, secondSameDay, laterGame], 20)).toMatchObject({
      status: 'resolved',
      event: { id: 16 },
    });
    expect(
      resolveNextUpcomingEvent([firstSameDay, secondSameDay, laterGame], 16, new Set([20, 16])),
    ).toMatchObject({
      status: 'resolved',
      event: { id: 15 },
    });
    expect(
      resolveNextUpcomingEvent([firstSameDay, secondSameDay, laterGame], 15, new Set([20, 16, 15])),
    ).toEqual({
      status: 'none',
    });
    expect(resolveNextUpcomingEvent([firstSameDay, tiedLaterA, tiedLaterB], 20)).toEqual({
      status: 'ambiguous',
    });
  });

  it('remembers a picker choice so the other same-day game is not skipped', async () => {
    conversationMemory.record(10, 10, {
      user: 'покажи состав игры 3 января',
      botAction: 'attendance_query:roster',
      eventRefHint: 'id:15',
    });

    const pick = makeAdminCallback('ev:qpick:r:20');

    await discoveryCallback(pick.ctx);

    expect(eventDiscovery.roster).toHaveBeenCalledWith(expect.anything(), 20, 0);

    const { ctx, telegram } = makeAdminCtx('а на следующую?');

    await aiEvents(aiConfig, 'intent')(ctx, jest.fn());

    expect(interpretEvent).not.toHaveBeenCalled();
    expect(eventDiscovery.roster).toHaveBeenCalledWith(expect.anything(), 16, 0);
    expect(eventDiscovery.roster).not.toHaveBeenCalledWith(expect.anything(), 15, 0);
    expect(sentTexts(telegram)).toContain('Алина');
    expect(sentTexts(telegram)).not.toContain('George');
  });

  it('does not skip the other same-day game after a roster follow-up', async () => {
    conversationMemory.record(10, 10, {
      user: 'выбор игры',
      botAction: 'attendance_query:roster',
      eventRefHint: 'id:20',
    });
    jest.mocked(interpretEvent).mockRejectedValue(new AiError('ai_unavailable'));

    const { ctx, telegram } = makeAdminCtx('а на следующую?');

    await aiEvents(aiConfig, 'intent')(ctx, jest.fn());

    expect(interpretEvent).not.toHaveBeenCalled();
    expect(eventDiscovery.roster).toHaveBeenCalledWith(expect.anything(), 16, 0);
    expect(eventDiscovery.roster).not.toHaveBeenCalledWith(expect.anything(), 15, 0);
    expect(sentTexts(telegram)).toContain('Алина');
    expect(sentTexts(telegram)).not.toContain('George');
    expect(sentTexts(telegram)).not.toContain('ИИ сейчас недоступен');
  });

  it('advances from the second same-day game to the later game', async () => {
    conversationMemory.record(10, 10, {
      user: 'выбор игры',
      botAction: 'attendance_query:roster',
      eventRefHint: 'id:20',
    });
    conversationMemory.record(10, 10, {
      user: 'а на следующую?',
      botAction: 'attendance_query:roster',
      eventRefHint: 'id:16',
    });

    const { ctx, telegram } = makeAdminCtx('а на следующую?');

    await aiEvents(aiConfig, 'intent')(ctx, jest.fn());

    expect(interpretEvent).not.toHaveBeenCalled();
    expect(eventDiscovery.roster).toHaveBeenCalledWith(expect.anything(), 15, 0);
    expect(eventDiscovery.roster).not.toHaveBeenCalledWith(expect.anything(), 20, 0);
    expect(sentTexts(telegram)).toContain('George');
  });

  it('asks with a picker when two later games share the next start time', async () => {
    jest.mocked(eventDiscovery.list).mockResolvedValue([firstSameDay, tiedLaterA, tiedLaterB]);
    conversationMemory.record(10, 10, {
      user: 'выбор игры',
      botAction: 'attendance_query:roster',
      eventRefHint: 'id:20',
    });

    const { ctx, telegram } = makeAdminCtx('а на следующую?');

    await aiEvents(aiConfig, 'intent')(ctx, jest.fn());

    expect(interpretEvent).not.toHaveBeenCalled();
    expect(sentTexts(telegram)).toContain('Выберите игру или укажите дату:');
    expect(eventDiscovery.roster).not.toHaveBeenCalled();
  });
});
