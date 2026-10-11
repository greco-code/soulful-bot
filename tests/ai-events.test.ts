import { aiEvents } from '../src/commands/aiEvents';
import { interpretEvent } from '../src/ai/gemini';
import { AiError } from '../src/ai/eventIntent';
import { adminSessions } from '../src/services/adminSessions';
import { eventDrafts } from '../src/services/eventDrafts';
import { eventDiscovery } from '../src/services/eventDiscovery';
import { organisations } from '../src/services/organisations';
import { context, user, message, botInfo } from './fixtures';
import type { AdminSession } from '../src/services/adminSessionService';
import { confirm, dispatch } from '../src/commands/adminMenu/actions';

jest.mock('../src/ai/gemini', () => ({ interpretEvent: jest.fn() }));
jest.mock('../src/commands/adminMenu/actions', () => ({ confirm: jest.fn(), dispatch: jest.fn() }));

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
    form: patch.form === undefined ? old.form : patch.form,
  }));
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
  expect(JSON.stringify(telegram.mock.calls)).toContain('Ответьте на этот предпросмотр');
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
  const { ctx } = context({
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

it.each(['да', 'нет'])(
  'claims the current actor-bound review before processing %s without AI',
  async (answer) => {
    const { ctx } = privateContext(answer);

    ctx.adminSession!.form = {
      kind: 'event',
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
