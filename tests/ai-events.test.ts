import { aiEvents } from '../src/features/administration/commands/aiEvents';
import { interpretEvent } from '../src/ai/gemini';
import { AiError } from '../src/ai/eventIntent';
import { adminSessions } from '../src/features/administration/adminSessions';
import { attendance } from '../src/features/attendance/attendance';
import { eventDrafts } from '../src/features/events/eventDrafts';
import { eventDiscovery } from '../src/features/events/eventDiscovery';
import { organisations } from '../src/features/organisations/organisations';
import { context, user, message, botInfo } from './fixtures';
import type { AdminSession } from '../src/features/administration/adminSessionService';
import { confirm, dispatch } from '../src/features/administration/menu/actions';

jest.mock('../src/ai/gemini', () => ({ interpretEvent: jest.fn() }));
jest.mock('../src/features/administration/menu/actions', () => ({
  confirm: jest.fn(),
  dispatch: jest.fn(),
}));

const config = { apiKey: 'synthetic-key', model: 'gemini-2.5-flash' };

const intent = {
  action: 'create_event' as const,
  venueRef: 'V1',
  eventRef: null,
  date: '2099-10-18',
  endDate: null,
  startTime: null,
  endTime: null,
  missing: null,
};

const session: AdminSession = {
  actor_id: '123',
  chat_id: '123',
  organisation_id: 1,
  token: 'old-token',
  revision: 1,
  form: null,
  form_expires_at: null,
};

function privateContext(text = 'Open next Sunday at Hall') {
  const fixture = context({
    update_id: 1,
    message: {
      message_id: 10,
      date: 0,
      from: user,
      chat: { id: 123, type: 'private', first_name: 'User' },
      text,
    },
  });

  fixture.ctx.destination = undefined;
  fixture.ctx.adminSession = { ...session };

  return fixture;
}

beforeEach(() => {
  jest.mocked(interpretEvent).mockResolvedValue(intent);
  jest.mocked(organisations.canManage).mockResolvedValue(true);
  jest.mocked(organisations.list).mockResolvedValue([{ id: 1, name: 'Club' }]);
  jest.mocked(eventDiscovery.list).mockResolvedValue([]);
  jest.mocked(eventDiscovery.lookup).mockResolvedValue(null);
  jest.mocked(eventDrafts.configuration).mockResolvedValue({
    revision: 3,
    defaults: { payment: 'SENSITIVE PAYMENT' },
    venues: [
      {
        id: 1,
        name: 'Hall',
        aliases: [],
        address: 'SENSITIVE ADDRESS',
        parking: 'SENSITIVE CONTACT',
        contact: 'CONTACT',
        defaults: {},
      },
    ],
    destinations: [],
  });
  jest.mocked(eventDrafts.prepare).mockResolvedValue({ id: 'draft', text: 'Reviewed body' });
  jest.mocked(adminSessions.change).mockImplementation(async (old, patch) => ({
    ...old,
    revision: old.revision + 1,
    token: 'new-token',
    organisation_id:
      patch.organisationId === undefined ? old.organisation_id : patch.organisationId,
    form: patch.form === undefined ? old.form : patch.form,
  }));
});

it('shows a quiet processing message before waiting for AI and removes only that message after the preview', async () => {
  const { ctx, telegram } = privateContext();
  const remove = jest.spyOn(ctx.api, 'deleteMessage').mockResolvedValue(true);

  telegram.mockImplementationOnce(async () => ({
    ok: true,
    result: { ...message, from: botInfo, message_id: 88 },
  }));

  let finish: (value: typeof intent) => void = () => {
    throw new Error('Provider not started');
  };

  let started: () => void = () => {
    throw new Error('Provider not started');
  };

  const began = new Promise<void>((resolve) => {
    started = resolve;
  });

  const pending = new Promise<typeof intent>((resolve) => {
    finish = resolve;
  });

  jest.mocked(interpretEvent).mockImplementationOnce(() => {
    started();

    return pending;
  });
  const running = aiEvents(config)(ctx, jest.fn());

  await began;
  expect(JSON.stringify(telegram.mock.calls)).toContain(
    '⏳ Обрабатываю запрос… Пожалуйста, подождите.',
  );
  expect(JSON.stringify(telegram.mock.calls)).toContain('"disable_notification":true');
  expect(eventDrafts.prepare).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
  finish(intent);
  await running;
  expect(remove).toHaveBeenCalledWith(123, 88);
  expect(eventDrafts.prepare).toHaveBeenCalled();
});

it('cleans up processing feedback on provider failure and keeps a failed cleanup from hiding the error', async () => {
  const { ctx, telegram } = privateContext();

  const remove = jest
    .spyOn(ctx.api, 'deleteMessage')
    .mockRejectedValue(new Error('Synthetic deletion failure'));

  jest.mocked(interpretEvent).mockRejectedValueOnce(new AiError('ai_quota'));
  await aiEvents(config)(ctx, jest.fn());
  expect(remove).toHaveBeenCalled();
  expect(JSON.stringify(telegram.mock.calls)).toContain('Лимит бесплатного');
  expect(interpretEvent).toHaveBeenCalledTimes(1);
});

it('continues normally if processing feedback cannot be sent', async () => {
  const { ctx, telegram } = privateContext();
  const remove = jest.spyOn(ctx.api, 'deleteMessage').mockResolvedValue(true);

  telegram.mockRejectedValueOnce(new Error('Synthetic progress send failure'));
  await aiEvents(config)(ctx, jest.fn());
  expect(eventDrafts.prepare).toHaveBeenCalled();
  expect(interpretEvent).toHaveBeenCalledTimes(1);
  expect(remove).not.toHaveBeenCalled();
});

it('selects a permitted organisation privately before any event/settings context is loaded', async () => {
  const { ctx } = privateContext('Select Club');

  ctx.adminSession!.organisation_id = null;
  jest.mocked(interpretEvent).mockResolvedValue({
    ...intent,
    action: 'select_organisation',
    venueRef: null,
    date: null,
    setup: { organisationRef: 'O1' },
  });
  await aiEvents(config)(ctx, jest.fn());
  expect(eventDrafts.configuration).not.toHaveBeenCalled();
  expect(ctx.adminSession?.organisation_id).toBe(1);
});

it('does not send a forwarded person to Gemini for an ordinary event request', async () => {
  const { ctx } = privateContext();

  ctx.message!.forward_origin = {
    type: 'user',
    date: 0,
    sender_user: { id: 789, is_bot: false, first_name: 'Unrelated Person' },
  };
  await aiEvents(config)(ctx, jest.fn());
  expect(JSON.stringify(jest.mocked(interpretEvent).mock.calls)).not.toContain('Unrelated Person');
});

it('prepares only the requested shared settings patch and does not execute it', async () => {
  jest.mocked(interpretEvent).mockResolvedValue({
    ...intent,
    action: 'update_defaults',
    venueRef: null,
    date: null,
    settingsPatch: { price: 25, payment: 'new@example.test' },
  });
  const { ctx } = privateContext('Set the price to 25 and payment to new@example.test');

  await aiEvents(config)(ctx, jest.fn());
  expect(eventDrafts.prepare).toHaveBeenCalledWith(expect.anything(), 'defaults', {
    price: 25,
    payment: 'new@example.test',
  });
  expect(confirm).not.toHaveBeenCalled();
  expect(ctx.adminSession?.form?.kind).toBe('defaults');
});

it('edits venue hours while retaining local instructions and checking the settings revision', async () => {
  jest.mocked(interpretEvent).mockResolvedValue({
    ...intent,
    action: 'save_venue',
    date: null,
    venuePatch: { startTime: '18:00', endTime: '23:00' },
  });
  const { ctx } = privateContext('Set Hall hours to 6–11 pm');

  await aiEvents(config)(ctx, jest.fn());
  expect(eventDrafts.prepare).toHaveBeenCalledWith(
    expect.anything(),
    'venue',
    expect.objectContaining({
      name: 'Hall',
      address: 'SENSITIVE ADDRESS',
      parking: 'SENSITIVE CONTACT',
      defaults: { startTime: '18:00', endTime: '23:00' },
    }),
    3,
  );
  expect(JSON.stringify(jest.mocked(interpretEvent).mock.calls)).not.toContain('SENSITIVE');
});

it('clarifies a missing new venue address and never invents one', async () => {
  jest.mocked(interpretEvent).mockResolvedValue({
    ...intent,
    action: 'save_venue',
    venueRef: null,
    date: null,
    venuePatch: { name: 'New Hall' },
  });
  const { ctx, telegram } = privateContext('Add a venue named New Hall');

  await aiEvents(config)(ctx, jest.fn());
  expect(eventDrafts.prepare).not.toHaveBeenCalled();
  expect(JSON.stringify(telegram.mock.calls)).toContain('адрес');
  expect(ctx.adminSession?.form?.kind).toBe('venue');
});

it('continues venue clarification from the original request and prepares a reviewed draft', async () => {
  jest.mocked(interpretEvent).mockResolvedValue({
    ...intent,
    action: 'save_venue',
    venueRef: null,
    date: null,
    venuePatch: { name: 'New Hall', address: '2 New Road' },
  });
  const { ctx } = privateContext('2 New Road');

  ctx.adminSession!.form = {
    kind: 'venue',
    field: null,
    values: {},
    ai: { request: 'Add New Hall', messageId: 90 },
  };
  ctx.message!.reply_to_message = { ...message, message_id: 90, from: botInfo };
  await aiEvents(config)(ctx, jest.fn());
  expect(interpretEvent).toHaveBeenCalledWith(
    config,
    'Add New Hall\nУточнение: 2 New Road',
    expect.anything(),
  );
  expect(eventDrafts.prepare).toHaveBeenCalledWith(
    expect.anything(),
    'venue',
    expect.objectContaining({ name: 'New Hall', address: '2 New Road' }),
    3,
  );
  expect(ctx.adminSession?.form?.draftId).toBe('draft');
});

it('shows authorised configuration locally without passing saved payment text to the provider', async () => {
  jest
    .mocked(interpretEvent)
    .mockResolvedValue({ ...intent, action: 'show_defaults', venueRef: null, date: null });
  jest.mocked(eventDrafts.settings).mockResolvedValue('Saved settings');
  const { ctx, telegram } = privateContext('Show settings');

  await aiEvents(config)(ctx, jest.fn());
  expect(eventDrafts.settings).toHaveBeenCalled();
  expect(JSON.stringify(telegram.mock.calls)).toContain('Saved settings');
  expect(eventDrafts.prepare).not.toHaveBeenCalled();
});

it('rejects model-invented payment or template text and mixed action fields', async () => {
  const { ctx } = privateContext('Set price to 25');

  jest.mocked(interpretEvent).mockResolvedValue({
    ...intent,
    action: 'update_defaults',
    venueRef: null,
    date: null,
    settingsPatch: { payment: 'invented@example.test' },
  });
  await aiEvents(config)(ctx, jest.fn());
  expect(eventDrafts.prepare).not.toHaveBeenCalled();
});

it('prepares an authorised event without publishing and sends only minimal provider context', async () => {
  const { ctx, telegram } = privateContext();

  await aiEvents(config)(ctx, jest.fn());
  expect(eventDrafts.prepare).toHaveBeenCalledWith(
    expect.objectContaining({ organisationId: 1, actorId: 123 }),
    'event',
    expect.objectContaining({ venueId: 1, date: '2099-10-18' }),
  );
  expect(eventDrafts.confirm).not.toHaveBeenCalled();
  expect(JSON.stringify(jest.mocked(interpretEvent).mock.calls)).not.toContain('SENSITIVE');
  expect(JSON.stringify(telegram.mock.calls)).toContain('Опубликовать событие?');
  expect(adminSessions.rememberAiMessage).toHaveBeenCalledWith(expect.anything(), 99);
});

it('rejects non-admins before retrieving context or calling Gemini', async () => {
  jest.mocked(organisations.canManage).mockResolvedValue(false);
  const { ctx } = privateContext();

  await aiEvents(config)(ctx, jest.fn());
  expect(eventDrafts.configuration).not.toHaveBeenCalled();
  expect(interpretEvent).not.toHaveBeenCalled();
});

it('accepts an explicit bot mention only in its actor-bound configured admin topic', async () => {
  const { ctx, telegram } = context({
    update_id: 1,
    message: {
      ...message,
      text: '@test_bot open Sunday at Hall',
      entities: [{ type: 'mention', offset: 0, length: 9 }],
    },
  });

  ctx.destination = { ...ctx.destination!, purposes: ['admin'] };
  ctx.adminSession = { ...session, chat_id: '-100123', topic_id: 5 };
  await aiEvents(config)(ctx, jest.fn());
  expect(eventDrafts.prepare).toHaveBeenCalled();
  expect(JSON.stringify(telegram.mock.calls)).toContain('⏳ Обрабатываю запрос');
  expect(JSON.stringify(telegram.mock.calls)).not.toContain('Test · ');
  expect(JSON.stringify(telegram.mock.calls)).toContain('"message_thread_id":5');
});

it('ignores ordinary group conversation and manual form input', async () => {
  const group = context({ update_id: 1, message: { ...message, text: 'Open event' } });
  const next = jest.fn();

  await aiEvents(config)(group.ctx, next);
  expect(next).toHaveBeenCalled();
  const privateChat = privateContext('18.10');

  privateChat.ctx.adminSession!.form = { kind: 'event', field: 'date', values: {} };
  await aiEvents(config)(privateChat.ctx, next);
  expect(interpretEvent).not.toHaveBeenCalled();
});

it('rejects stale or foreign text confirmations and never treats yes as a model tool call', async () => {
  const { ctx } = privateContext('да');

  ctx.adminSession!.form = {
    kind: 'event',
    field: null,
    values: {},
    draftId: 'draft',
    ai: { request: 'Original', messageId: 90 },
  };
  ctx.message!.reply_to_message = { ...message, message_id: 89, from: botInfo };
  await aiEvents(config)(ctx, jest.fn());
  expect(eventDrafts.confirm).not.toHaveBeenCalled();
  expect(interpretEvent).not.toHaveBeenCalled();
});

it('clarifies missing dates with persisted bounded context rather than inventing values', async () => {
  jest
    .mocked(interpretEvent)
    .mockResolvedValue({ ...intent, action: 'clarify', date: null, missing: 'date' });
  const { ctx, telegram } = privateContext('Open at Hall');

  await aiEvents(config)(ctx, jest.fn());
  expect(eventDrafts.prepare).not.toHaveBeenCalled();
  expect(JSON.stringify(telegram.mock.calls)).toContain('На какую дату');
  expect(ctx.adminSession?.form?.ai?.request).toBe('Open at Hall');
});

it('keeps commands available and emits no raw response when the free quota is exhausted', async () => {
  jest.mocked(interpretEvent).mockRejectedValue(new AiError('ai_quota'));
  const { ctx, telegram } = privateContext();

  await aiEvents(config)(ctx, jest.fn());
  expect(JSON.stringify(telegram.mock.calls)).toContain('Лимит бесплатного');
  expect(eventDrafts.prepare).not.toHaveBeenCalled();
});

it('supports optional AI without changing non-AI routing', async () => {
  const { ctx } = privateContext();
  const next = jest.fn();

  await aiEvents(undefined)(ctx, next);
  expect(next).toHaveBeenCalled();
  expect(interpretEvent).not.toHaveBeenCalled();
});

it.each([
  ['да', 'event'],
  ['нет', 'event'],
  ['да', 'defaults'],
  ['нет', 'defaults'],
  ['да', 'venue'],
  ['нет', 'venue'],
] as const)(
  'claims the current actor-bound review before processing %s for %s without AI',
  async (answer, kind) => {
    const { ctx } = privateContext(answer);

    ctx.adminSession!.form = {
      kind,
      field: null,
      values: {},
      draftId: 'draft',
      ai: { request: 'Original', messageId: 90 },
    };
    ctx.message!.reply_to_message = { ...message, message_id: 90, from: botInfo };
    await aiEvents(undefined)(ctx, jest.fn());
    expect(adminSessions.change).toHaveBeenCalledWith(expect.objectContaining({ revision: 1 }), {});
    expect(answer === 'да' ? confirm : dispatch).toHaveBeenCalled();
    expect(interpretEvent).not.toHaveBeenCalled();
  },
);

it('rejects a forged actor session before loading provider context', async () => {
  const { ctx } = privateContext();

  ctx.adminSession!.actor_id = '999';
  await aiEvents(config)(ctx, jest.fn());
  expect(interpretEvent).not.toHaveBeenCalled();
  expect(eventDrafts.configuration).not.toHaveBeenCalled();
});

it('includes the active past/date search in provider choices and opens its scoped event card', async () => {
  const row = {
    id: 23,
    revision: 4,
    venue: 'Hall',
    starts_at: new Date('2020-10-18T22:00:00Z'),
    ends_at: new Date('2020-10-19T03:00:00Z'),
    description: 'Saved event',
    attendance: 5,
    max_attendees: 25,
    registration_deleted: false,
  };
  const { ctx } = privateContext('Show that event');

  ctx.adminSession!.event_list = { past: true, page: 0, search: '2020-10-18' };
  jest
    .mocked(eventDiscovery.list)
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([row]);
  jest.mocked(eventDiscovery.event).mockResolvedValue(row);
  jest.mocked(interpretEvent).mockResolvedValue({
    ...intent,
    action: 'show_event',
    venueRef: null,
    date: null,
    eventRef: 'E1',
  });
  await aiEvents(config)(ctx, jest.fn());
  expect(eventDiscovery.list).toHaveBeenCalledWith(expect.anything(), true, 0, '2020-10-18');
  expect(interpretEvent).toHaveBeenCalledWith(
    config,
    'Show that event',
    expect.objectContaining({
      events: [expect.objectContaining({ ref: 'E1', startsAt: '2020-10-18T22:00:00.000Z' })],
    }),
  );
  expect(eventDiscovery.event).toHaveBeenCalledWith(expect.anything(), 23);
});

it('rejects invented venue references without preparing a draft', async () => {
  jest.mocked(interpretEvent).mockResolvedValue({ ...intent, venueRef: 'V2' });
  const { ctx } = privateContext();

  await aiEvents(config)(ctx, jest.fn());
  expect(eventDrafts.prepare).not.toHaveBeenCalled();
});

it('retains local payment settings and revision during an AI time edit', async () => {
  jest.mocked(eventDiscovery.list).mockResolvedValue([
    {
      id: 7,
      venue: 'Hall',
      starts_at: new Date('2099-10-18T21:00:00Z'),
      ends_at: new Date('2099-10-19T02:00:00Z'),
    } as Awaited<ReturnType<typeof eventDiscovery.list>>[number],
  ]);
  jest.mocked(eventDrafts.editable).mockResolvedValue({
    eventId: 7,
    revision: 2,
    settings: { price: 20, payment: 'SENSITIVE PAYMENT' },
  });
  jest.mocked(interpretEvent).mockResolvedValue({
    ...intent,
    action: 'edit_event',
    venueRef: null,
    eventRef: 'E1',
    date: null,
    startTime: '18:00',
  });
  const { ctx } = privateContext('Move the event to 6 pm');

  await aiEvents(config)(ctx, jest.fn());
  expect(eventDrafts.prepare).toHaveBeenCalledWith(
    expect.anything(),
    'edit',
    expect.objectContaining({
      eventId: 7,
      revision: 2,
      settings: { price: 20, payment: 'SENSITIVE PAYMENT', startTime: '18:00' },
    }),
  );
  expect(JSON.stringify(jest.mocked(interpretEvent).mock.calls)).not.toContain('SENSITIVE');
});

it('continues private pending creation without Reply and supplies its original trusted clock', async () => {
  const { ctx } = privateContext('через час по торонто');

  ctx.adminSession!.form = {
    kind: 'event',
    field: null,
    values: {},
    ai: { request: 'Create at Hall today', messageId: 90, referenceTime: '2026-10-11T20:00:00Z' },
  };
  await aiEvents(config)(ctx, jest.fn());
  expect(interpretEvent).toHaveBeenCalledWith(
    config,
    'Create at Hall today\nУточнение: через час по торонто',
    expect.objectContaining({ now: '2026-10-11T20:00:00Z' }),
  );
});

it('starts an explicit new creation without carrying an unrelated pending venue task', async () => {
  const { ctx } = privateContext('Создай инвент на сегодня стадиум роуд');

  ctx.adminSession!.form = {
    kind: 'venue',
    field: null,
    values: {},
    ai: { request: 'Save a new venue', messageId: 90 },
  };
  await aiEvents(config)(ctx, jest.fn());
  expect(interpretEvent).toHaveBeenCalledWith(config, ctx.message!.text, expect.anything());
});

it('prepares one preview for an unsaved location with free pricing and relative duration', async () => {
  const { ctx } = privateContext('High Park free in an hour for three hours');

  jest.mocked(interpretEvent).mockResolvedValue({
    ...intent,
    venueRef: null,
    date: null,
    eventPatch: { location: 'High Park', price: 0, startInMinutes: 60, durationMinutes: 180 },
  });
  await aiEvents(config)(ctx, jest.fn());
  expect(eventDrafts.prepare).toHaveBeenCalledWith(
    expect.anything(),
    'event',
    expect.objectContaining({
      venue: 'High Park',
      oneOffVenue: expect.objectContaining({ address: 'High Park' }),
      settings: expect.objectContaining({ price: 0 }),
    }),
  );
  expect(ctx.adminSession?.form?.draftId).toBe('draft');
});

it('keeps creation context after schedule validation fails, instead of treating the correction as an edit', async () => {
  const { ctx } = privateContext('Open at Hall today');

  jest
    .mocked(eventDrafts.prepare)
    .mockRejectedValueOnce(
      new (await import('../src/utils/input')).DraftInputError('Начало должно быть в будущем.'),
    );
  await aiEvents(config)(ctx, jest.fn());
  expect(ctx.adminSession?.form?.kind).toBe('event');
  expect(ctx.adminSession?.form?.ai?.request).toBe('Open at Hall today');
  expect(ctx.adminSession?.form?.ai?.referenceTime).toBeDefined();
});

it('still rejects plain private confirmation without replying to the reviewed preview', async () => {
  const { ctx } = privateContext('да');

  ctx.adminSession!.form = {
    kind: 'event',
    field: null,
    values: {},
    draftId: 'draft',
    ai: { request: 'Original', messageId: 90 },
  };
  await aiEvents(config)(ctx, jest.fn());
  expect(confirm).not.toHaveBeenCalled();
  expect(interpretEvent).not.toHaveBeenCalled();
});

it('routes admin attendance to one reviewed operation without a second AI call', async () => {
  const { attendanceReviews } = await import('../src/features/attendance/attendanceReviews');
  const { ctx } = privateContext('Добавь участника Vesper на Hall');

  const row = {
    id: 1,
    revision: 0,
    starts_at: new Date('2099-10-18T22:00:00Z'),
    ends_at: new Date('2099-10-19T03:00:00Z'),
    venue: 'Hall',
    description: 'Synthetic',
    max_attendees: 25,
    attendance: 0,
    registration_deleted: false,
  };

  jest.mocked(eventDiscovery.list).mockResolvedValue([row]);
  jest
    .mocked(attendanceReviews.events)
    .mockResolvedValue([{ ...row, chat_id: '-100123', topic_id: 5, message_id: 77 }]);
  jest.mocked(attendanceReviews.prepare).mockResolvedValue({
    id: 'review',
    request: 'Original',
    message_id: null,
    event_id: 1,
    event_revision: 0,
    target_id: null,
    action: { kind: 'manual_add', name: 'Vesper' },
  });
  jest.mocked(interpretEvent).mockResolvedValue({
    ...intent,
    action: 'attendance',
    attendance: { kind: 'manual_add', name: 'Vesper' },
    eventRef: 'E1',
    venueRef: null,
    date: null,
  });
  await aiEvents(config)(ctx, jest.fn());
  expect(interpretEvent).toHaveBeenCalledTimes(1);
  expect(attendance.change).toHaveBeenCalledWith(
    expect.objectContaining({
      eventId: 1,
      actorId: 123,
      action: { kind: 'manual_add', name: 'Vesper' },
    }),
  );
  expect(eventDrafts.prepare).not.toHaveBeenCalled();
});

it.each(['summary', 'roster', 'history', 'cancellations'] as const)(
  'answers %s from local database results with one provider call and no mutation',
  async (kind) => {
    const { ctx, telegram } = privateContext('Кто записался на игру в Hall?');

    const event = {
      id: 7,
      revision: 1,
      venue: 'Hall',
      starts_at: new Date('2099-10-18T22:00Z'),
      ends_at: new Date('2099-10-19T03:00Z'),
      description: 'SENSITIVE DESCRIPTION',
      attendance: 4,
      max_attendees: 25,
      registration_deleted: false,
    };

    jest.spyOn(ctx.api, 'getChat').mockResolvedValue({
      id: 123,
      type: 'private',
      first_name: 'User',
      accent_color_id: 0,
      max_reaction_count: 0,
    });
    jest.mocked(eventDiscovery.list).mockResolvedValue([event]);
    jest.mocked(eventDiscovery.event).mockResolvedValue(event);
    jest
      .mocked(eventDiscovery.attendanceSummary)
      .mockResolvedValue({ ...event, minimum: 12, registered: 2, guests: 1, manual: 1 });
    jest
      .mocked(eventDiscovery.roster)
      .mockResolvedValue([{ name: 'SENSITIVE PLAYER', guest: false, total: 1 }]);
    jest.mocked(eventDiscovery.history).mockResolvedValue([
      {
        id: '1',
        action: 'unregister',
        actor_name: 'SENSITIVE ACTOR',
        actor_username: null,
        created_at: new Date(),
        names: ['SENSITIVE PLAYER'],
      },
    ]);
    jest.mocked(interpretEvent).mockResolvedValue({
      ...intent,
      action: 'attendance_query',
      venueRef: null,
      date: null,
      eventRef: 'E1',
      attendanceQuery: { kind, page: 0 },
    });

    await aiEvents(config)(ctx, jest.fn());

    expect(interpretEvent).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(jest.mocked(interpretEvent).mock.calls)).not.toContain('SENSITIVE');
    expect(eventDrafts.prepare).not.toHaveBeenCalled();
    const output = JSON.stringify(telegram.mock.calls);

    expect(output).toContain(kind === 'summary' ? 'Свободных мест: 21' : 'SENSITIVE PLAYER');

    if (kind === 'cancellations') {
      expect(eventDiscovery.history).toHaveBeenCalledWith(expect.anything(), 7, true, 0);
    }
  },
);

it.each(['public', 'unknown', 'mismatch', 'revoked'])(
  'denies sensitive query results when the current source is %s',
  async (source) => {
    const { ctx, telegram } = privateContext('Кто вышел?');

    const event = {
      id: 7,
      revision: 1,
      venue: 'Hall',
      starts_at: null,
      ends_at: null,
      description: 'Game',
      attendance: 0,
      max_attendees: 25,
      registration_deleted: false,
    };

    if (source === 'revoked') {
      jest.mocked(organisations.canManage).mockResolvedValue(false);
      jest.mocked(organisations.list).mockResolvedValue([]);
    } else {
      jest.spyOn(ctx.api, 'getChat').mockResolvedValue({
        id: source === 'mismatch' ? 456 : 123,
        type: 'supergroup',
        title: 'Group',
        username: source === 'public' ? 'public_group' : undefined,
        accent_color_id: 0,
        max_reaction_count: 0,
      });
    }

    jest.mocked(eventDiscovery.list).mockResolvedValue([event]);
    jest.mocked(interpretEvent).mockResolvedValue({
      ...intent,
      action: 'attendance_query',
      venueRef: null,
      date: null,
      eventRef: 'E1',
      attendanceQuery: { kind: 'cancellations', page: 0 },
    });

    await aiEvents(config)(ctx, jest.fn());

    expect(eventDiscovery.history).not.toHaveBeenCalled();
    expect(eventDiscovery.roster).not.toHaveBeenCalled();
    expect(eventDrafts.prepare).not.toHaveBeenCalled();
    expect(JSON.stringify(telegram.mock.calls)).not.toContain('SENSITIVE PLAYER');
  },
);

it('retains a question about an unspecified event without attendance or draft writes', async () => {
  const { ctx, telegram } = privateContext('Сколько мест осталось?');

  jest.mocked(interpretEvent).mockResolvedValue({
    ...intent,
    action: 'attendance_query',
    venueRef: null,
    date: null,
    eventRef: null,
    attendanceQuery: { kind: 'summary', page: 0 },
  });

  await aiEvents(config)(ctx, jest.fn());

  expect(adminSessions.change).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      form: expect.objectContaining({ ai: { request: 'Сколько мест осталось?' } }),
    }),
  );
  expect(JSON.stringify(telegram.mock.calls)).toContain('Какое событие?');
  expect(eventDiscovery.attendanceSummary).not.toHaveBeenCalled();
  expect(eventDrafts.prepare).not.toHaveBeenCalled();
});

it('retains the event from the current actor panel for a follow-up without sending previous answers', async () => {
  const { ctx } = privateContext('Кто вышел оттуда?');

  const event = {
    id: 77,
    revision: 1,
    venue: 'Context Hall',
    starts_at: null,
    ends_at: null,
    description: 'SENSITIVE OLD ANSWER',
    attendance: 0,
    max_attendees: 25,
    registration_deleted: false,
  };

  ctx.adminSession = {
    ...session,
    panel_message_id: 88,
    panel_expires_at: new Date(Date.now() + 60000),
  };
  jest
    .mocked(eventDiscovery.mapping)
    .mockResolvedValue({ event_id: 77, draft_id: null, search: '' });
  jest.mocked(eventDiscovery.event).mockResolvedValue(event);
  jest
    .mocked(interpretEvent)
    .mockResolvedValue({ ...intent, action: 'unsupported', venueRef: null, date: null });

  await aiEvents(config)(ctx, jest.fn());

  expect(eventDiscovery.mapping).toHaveBeenCalledWith(
    expect.objectContaining({ organisationId: 1, actorId: 123 }),
    88,
    true,
  );
  expect(interpretEvent).toHaveBeenCalledWith(
    config,
    'Кто вышел оттуда?',
    expect.objectContaining({
      contextEventRef: 'E1',
      repliedEventRef: null,
      events: [expect.objectContaining({ ref: 'E1', venue: 'Context Hall' })],
    }),
  );
  expect(JSON.stringify(jest.mocked(interpretEvent).mock.calls)).not.toContain(
    'SENSITIVE OLD ANSWER',
  );
});

it('does not reuse an expired panel as conversational context', async () => {
  const { ctx } = privateContext('Кто вышел оттуда?');

  ctx.adminSession = {
    ...session,
    panel_message_id: 88,
    panel_expires_at: new Date(Date.now() - 1000),
  };
  await aiEvents(config)(ctx, jest.fn());

  expect(eventDiscovery.mapping).not.toHaveBeenCalled();
  expect(interpretEvent).toHaveBeenCalledWith(
    config,
    expect.anything(),
    expect.objectContaining({ contextEventRef: null }),
  );
});

it('uses an explicit event reply instead of the current panel context', async () => {
  const { ctx } = privateContext('Кто вышел из этой игры?');

  ctx.message!.reply_to_message = { ...message, from: botInfo, message_id: 55 };
  ctx.adminSession = {
    ...session,
    panel_message_id: 88,
    panel_expires_at: new Date(Date.now() + 60000),
  };
  jest.mocked(eventDiscovery.lookup).mockResolvedValue(null);
  await aiEvents(config)(ctx, jest.fn());

  expect(eventDiscovery.mapping).not.toHaveBeenCalled();
  expect(interpretEvent).toHaveBeenCalledWith(
    config,
    expect.anything(),
    expect.objectContaining({ contextEventRef: null }),
  );
});

it('previews complete event-only edits without mutating settings or publishing before confirmation', async () => {
  const { ctx } = privateContext(
    'Для этого события максимум 25, оплата pay@example.test, текст Exact registration',
  );

  const event = {
    id: 7,
    revision: 2,
    venue: 'Hall',
    starts_at: new Date('2099-10-18T22:00Z'),
    ends_at: new Date('2099-10-19T03:00Z'),
    description: 'Saved',
    attendance: 2,
    max_attendees: 20,
    registration_deleted: false,
  };

  jest.mocked(eventDiscovery.list).mockResolvedValue([event]);
  jest.mocked(eventDrafts.editable).mockResolvedValue({
    eventId: 7,
    revision: 2,
    date: '2099-10-18',
    settings: { price: 20, currency: 'CAD' },
  });
  jest.mocked(interpretEvent).mockResolvedValue({
    ...intent,
    action: 'edit_event',
    eventRef: 'E1',
    venueRef: null,
    date: null,
    eventPatch: { max: 25, payment: 'pay@example.test', registrationText: 'Exact registration' },
  });

  await aiEvents(config)(ctx, jest.fn());

  expect(eventDrafts.prepare).toHaveBeenCalledWith(
    expect.anything(),
    'edit',
    expect.objectContaining({
      eventId: 7,
      registrationText: 'Exact registration',
      settings: expect.objectContaining({
        max: 25,
        payment: 'pay@example.test',
        price: 20,
        currency: 'CAD',
      }),
    }),
  );
  expect(confirm).not.toHaveBeenCalled();
  expect(JSON.stringify(jest.mocked(interpretEvent).mock.calls)).not.toContain('SENSITIVE PAYMENT');
});
