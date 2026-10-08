import { Bot, BotError, type Transformer } from 'grammy';
import { setupBotCommands } from '../src/commands/handlers';
import { handleBotError } from '../src/utils/botErrors';
import { organisations } from '../src/services/organisations';
import { attendance } from '../src/services/attendance';
import { publications } from '../src/services/publications';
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
