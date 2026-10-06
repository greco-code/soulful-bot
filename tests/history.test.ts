import { attendanceHistoryCommand } from '../src/commands/admin/history';
import { attendance } from '../src/services/attendance';
import { organisations } from '../src/services/organisations';
import { context, message, destination } from './fixtures';

function historyContext(text = '/cancellations 7') {
  const fixture = context({ update_id: 1, message: { ...message, text } });

  fixture.ctx.destination = { ...destination, purposes: ['admin'], is_private: true };

  const chat = jest
    .spyOn(fixture.ctx.api, 'getChat')
    .mockResolvedValue({ ...message.chat, accent_color_id: 0, max_reaction_count: 1 });

  return { ...fixture, chat };
}

beforeEach(() => {
  jest.mocked(organisations.canManage).mockResolvedValue(true);
  jest.mocked(attendance.history).mockReset().mockResolvedValue([]);
});

it('requests only cancellations scoped to the private admin destination and actor', async () => {
  const { ctx } = historyContext('/cancellations 7 12');

  await attendanceHistoryCommand(ctx);
  expect(attendance.history).toHaveBeenCalledWith(
    1,
    7,
    123,
    { chatId: -100123, topicId: 5 },
    true,
    12,
  );
});

it('renders recorded names and actors as plain text without claiming pre-v2 history', async () => {
  jest.mocked(attendance.history).mockResolvedValue([
    {
      id: '1',
      attendee_id: 9,
      user_id: '123',
      guest_of_user_id: null,
      name: '<b>Player</b>',
      actor_id: '456',
      action: 'manual_remove',
      change_type: 'removed',
      occurred_at: new Date('2026-10-05T17:00:00Z'),
    },
  ]);
  const { ctx, telegram } = historyContext();

  await attendanceHistoryCommand(ctx);
  expect(telegram).toHaveBeenCalledTimes(1);
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'sendMessage',
    expect.objectContaining({ text: expect.stringContaining('инициатор 456') }),
    undefined,
  );
  expect(telegram).not.toHaveBeenCalledWith(
    expect.anything(),
    'sendMessage',
    expect.objectContaining({ parse_mode: expect.anything() }),
    undefined,
  );
});

it('rejects public destinations before retrieving history or Telegram chat metadata', async () => {
  const { ctx, chat } = historyContext();

  ctx.destination = destination;
  await attendanceHistoryCommand(ctx);
  expect(attendance.history).not.toHaveBeenCalled();
  expect(chat).not.toHaveBeenCalled();
});

it('rejects a group that became public after binding', async () => {
  const { ctx, chat } = historyContext();

  chat.mockResolvedValue({
    ...message.chat,
    username: 'now_public',
    accent_color_id: 0,
    max_reaction_count: 1,
  });
  await attendanceHistoryCommand(ctx);
  expect(attendance.history).not.toHaveBeenCalled();
});

it('checks the actor before retrieving Telegram context', async () => {
  jest.mocked(organisations.canManage).mockResolvedValue(false);
  const { ctx, chat } = historyContext();

  await attendanceHistoryCommand(ctx);
  expect(chat).not.toHaveBeenCalled();
  expect(attendance.history).not.toHaveBeenCalled();
});

it('does not expose service errors or partial records', async () => {
  jest.mocked(attendance.history).mockRejectedValue(new Error('private database details'));
  const { ctx, telegram } = historyContext();

  await attendanceHistoryCommand(ctx);
  expect(JSON.stringify(telegram.mock.calls)).not.toContain('private database details');
});
