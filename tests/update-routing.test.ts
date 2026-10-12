import { Bot, BotError, type Transformer } from 'grammy';
import { setupBotCommands } from '../src/bot';
import { handleBotError } from '../src/utils/botErrors';
import { organisations } from '../src/features/organisations/organisations';
import { attendance } from '../src/features/attendance/attendance';
import { publications } from '../src/features/delivery/publications';
import { adminSessions } from '../src/features/administration/adminSessions';
import { eventDrafts } from '../src/features/events/eventDrafts';
import { logger } from '../src/utils/logger';
import { botInfo, message, user, destination, context } from './fixtures';

jest.mock('../src/utils/updateList', () => ({ updateAttendeeList: jest.fn() }));

function bot() {
  const instance = new Bot('999:test-only', { botInfo });

  instance.api.config.use(jest.fn(async () => ({ ok: true, result: true })) as Transformer);
  setupBotCommands(instance);
  jest.mocked(organisations.resolve).mockResolvedValue(destination);
  jest.mocked(organisations.canManage).mockResolvedValue(true);

  return instance;
}

it.each([true, false])(
  'routes a prompted reply with forum-topic flag %s while ignoring ordinary conversation',
  async (forum) => {
    const instance = bot();

    instance.api.config.use(
      jest.fn(async () => ({
        ok: true,
        result: { ...message, message_id: 99, from: botInfo },
      })) as Transformer,
    );
    const topicId = forum ? 5 : 0;

    jest
      .mocked(organisations.resolve)
      .mockResolvedValue({ ...destination, topic_id: topicId, purposes: ['admin'] });
    jest.mocked(organisations.list).mockResolvedValue([{ id: 1, name: 'Club' }]);
    jest.mocked(adminSessions.load).mockResolvedValue({
      actor_id: '123',
      chat_id: '-100123',
      topic_id: topicId,
      organisation_id: 1,
      token: 'group-token',
      revision: 1,
      input_message_id: 20,
      form_expires_at: new Date('2099-01-01'),
      form: { kind: 'venue', field: 'address', values: { name: 'Hall' } },
    });
    jest.mocked(adminSessions.change).mockImplementation(async (session, patch) => ({
      ...session,
      form: patch.form === undefined ? session.form : patch.form,
    }));
    jest
      .mocked(eventDrafts.configuration)
      .mockResolvedValue({ revision: 0, defaults: {}, venues: [], destinations: [] });

    await instance.handleUpdate({
      update_id: 30,
      message: { ...message, text: 'Normal conversation', entities: [] },
    });
    expect(adminSessions.load).not.toHaveBeenCalled();
    await instance.handleUpdate({
      update_id: 31,
      message: {
        ...message,
        text: '1 Test Street',
        entities: [],
        is_topic_message: forum ? true : undefined,
        message_thread_id: forum ? 5 : 20,
        reply_to_message: { ...message, message_id: 20, from: botInfo },
      },
    });
    expect(organisations.resolve).toHaveBeenCalledWith(-100123, topicId);
    expect(adminSessions.load).toHaveBeenCalledWith(123, -100123, undefined, topicId);
    expect(adminSessions.change).toHaveBeenCalledWith(expect.anything(), {
      form: expect.objectContaining({
        field: null,
        values: { name: 'Hall', address: '1 Test Street' },
      }),
    });
  },
);

it('allows consecutive messages and commands from the same user without a cooldown', async () => {
  const instance = bot();

  jest.mocked(publications.createLegacy).mockResolvedValue(7);
  jest
    .mocked(publications.publish)
    .mockResolvedValue({ eventId: 7, deleted: false, destinations: [] });
  await instance.handleUpdate({
    update_id: 1,
    message: { ...message, text: 'Hello', entities: [] },
  });

  for (const id of [2, 3]) {
    await instance.handleUpdate({
      update_id: id,
      message: {
        ...message,
        text: '/event "Test" 3',
        entities: [{ type: 'bot_command', offset: 0, length: 6 }],
      },
    });
  }

  expect(publications.createLegacy).toHaveBeenCalledTimes(2);
  expect(jest.mocked(publications.createLegacy).mock.calls.map((call) => call[3])).toEqual([
    'telegram:999:2',
    'telegram:999:3',
  ]);
});

it('allows consecutive button actions and preserves each transactional update key', async () => {
  const instance = bot();

  jest
    .mocked(attendance.change)
    .mockResolvedValue({ status: 'changed', before: 0, after: 1, replayed: false });

  for (const id of [4, 5]) {
    await instance.handleUpdate({
      update_id: id,
      callback_query: { id: String(id), from: user, chat_instance: 'test', data: 'add:7', message },
    });
  }

  expect(attendance.change).toHaveBeenCalledTimes(2);
  expect(jest.mocked(attendance.change).mock.calls.map((call) => call[0].requestKey)).toEqual([
    'telegram:999:4',
    'telegram:999:5',
  ]);
});

it('logs one failed update and attempts one safe reply without rerunning the handler', async () => {
  const { ctx } = context({ update_id: 6, message });
  const reply = jest.spyOn(ctx, 'reply').mockRejectedValue(new Error('Telegram unavailable'));

  await handleBotError(new BotError(new Error('Handler failure'), ctx));
  expect(logger.error).toHaveBeenCalledWith(
    'Telegram update handling failed',
    expect.objectContaining({ updateId: 6, operation: 'handle_update' }),
  );
  expect(reply).toHaveBeenCalledTimes(1);
  expect(logger.warn).toHaveBeenCalledWith(
    'Failure notification could not be delivered',
    expect.objectContaining({ updateId: 6 }),
  );
});
