import { eventCommand } from '../src/features/events/commands/event';
import { publications } from '../src/features/delivery/publications';
import { MessageText } from '../src/const/index';
import { context, message } from './fixtures';

it('persists a legacy event using the Telegram update key before requesting publication', async () => {
  jest.mocked(publications.createLegacy).mockResolvedValue(7);
  jest
    .mocked(publications.publish)
    .mockResolvedValue({ eventId: 7, deleted: false, destinations: [] });

  const { ctx, telegram } = context({
    update_id: 1,
    message: { ...message, message_id: 11, text: '/event "<Game night> & friends" 12' },
  });

  await eventCommand(ctx);
  expect(publications.createLegacy).toHaveBeenCalledWith(
    { organisationId: 1, actorId: 123, chatId: -100123, topicId: 5 },
    '<Game night> & friends',
    12,
    'telegram:999:1',
  );
  expect(publications.publish).toHaveBeenCalledWith(
    { organisationId: 1, actorId: 123, chatId: -100123, topicId: 5 },
    7,
    ctx.api,
  );
  expect(jest.mocked(publications.createLegacy).mock.invocationCallOrder[0]).toBeLessThan(
    jest.mocked(publications.publish).mock.invocationCallOrder[0],
  );
  expect(telegram).not.toHaveBeenCalledWith(
    expect.anything(),
    'editMessageReplyMarkup',
    expect.anything(),
    undefined,
  );
});
it.each([
  ['/event', MessageText.ProvideEventInfo],
  ['/event Game night twelve', MessageText.InvalidNumber],
  ['/event Game night 0', MessageText.InvalidNumber],
  ['/event Game night -1', MessageText.InvalidNumber],
  ['/event Game night 12junk', MessageText.InvalidNumber],
])('rejects invalid creation input: %s', async (text, response) => {
  const { ctx, telegram } = context({ update_id: 1, message: { ...message, text } });

  await eventCommand(ctx);
  expect(publications.createLegacy).not.toHaveBeenCalled();
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'sendMessage',
    expect.objectContaining({ text: response, message_thread_id: 5 }),
    undefined,
  );
});
it('does not publish when persistence fails', async () => {
  jest.mocked(publications.createLegacy).mockRejectedValue(new Error('DB unavailable'));
  const { ctx } = context({ update_id: 1, message: { ...message, text: '/event Night 12' } });

  await eventCommand(ctx);
  expect(publications.publish).not.toHaveBeenCalled();
});
