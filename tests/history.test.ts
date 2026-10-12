import {
  attendanceHistoryCommand,
  eventIdCommand,
} from '../src/features/attendance/commands/history';
import { eventDiscovery } from '../src/features/events/eventDiscovery';
import { organisations } from '../src/features/organisations/organisations';
import { context, message, destination } from './fixtures';
import { historyText } from '../src/features/events/eventDiscoveryValues';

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
  jest.mocked(eventDiscovery.history).mockReset().mockResolvedValue([]);
  jest.mocked(eventDiscovery.event).mockResolvedValue({
    revision: 0,
    id: 7,
    starts_at: null,
    ends_at: null,
    venue: null,
    description: 'Game',
    max_attendees: 12,
    attendance: 0,
    registration_deleted: false,
  });
});

it('requests whole cancellation operations scoped to the private admin and paginates by page', async () => {
  const { ctx } = historyContext('/cancellations 7 2');

  await attendanceHistoryCommand(ctx);
  expect(eventDiscovery.history).toHaveBeenCalledWith(
    { organisationId: 1, actorId: 123, chatId: -100123, topicId: 5 },
    7,
    true,
    1,
  );
});

it('renders historical names and groups guests without internal actor IDs', () => {
  const result = historyText([
    {
      id: '1',
      action: 'unregister',
      actor_name: 'George',
      actor_username: 'george',
      created_at: new Date('2026-10-08T20:00Z'),
      names: ['George', "George's +1", "George's +1"],
    },
  ]);

  expect(result).toContain('George (@george)');
  expect(result).toContain('🔴 Отмена записи');
  expect(result.match(/Отмена записи/g)).toHaveLength(1);
  expect(result.match(/George's \+1/g)).toHaveLength(2);
  expect(
    historyText([
      {
        id: '2',
        action: 'manual_remove',
        actor_name: null,
        actor_username: null,
        created_at: new Date(),
        names: ['<b>Player</b>'],
      },
    ]),
  ).toContain('Инициатор: Участник');
});

it.each([
  ['register', '🟢 Запись'],
  ['add_guest', '🟢 Добавление гостя'],
  ['manual_add', '🟢 Добавлено администратором'],
  ['remove_guest', '🔴 Удаление гостя'],
  ['manual_remove', '🔴 Удалено администратором'],
  ['unknown', 'Изменение'],
])('uses the correct attendance direction for %s', (action, label) => {
  expect(
    historyText([
      {
        id: '1',
        action,
        actor_name: 'George',
        actor_username: null,
        created_at: new Date('2026-10-11T16:00Z'),
        names: ['Player'],
      },
    ]),
  ).toContain(label);
});

it('rejects public destinations before loading history or Telegram metadata', async () => {
  const { ctx, chat } = historyContext();

  ctx.destination = destination;
  await attendanceHistoryCommand(ctx);
  expect(eventDiscovery.history).not.toHaveBeenCalled();
  expect(chat).not.toHaveBeenCalled();
});

it('rejects groups that became public and actors without current roles', async () => {
  const { ctx, chat } = historyContext();

  chat.mockResolvedValue({
    ...message.chat,
    username: 'now_public',
    accent_color_id: 0,
    max_reaction_count: 1,
  });
  await attendanceHistoryCommand(ctx);
  expect(eventDiscovery.history).not.toHaveBeenCalled();
  jest.mocked(organisations.canManage).mockResolvedValue(false);
  chat.mockClear();
  await attendanceHistoryCommand(ctx);
  expect(chat).not.toHaveBeenCalled();
});

it('does not expose database errors', async () => {
  jest.mocked(eventDiscovery.history).mockRejectedValue(new Error('private database details'));
  const { ctx, telegram } = historyContext();

  await attendanceHistoryCommand(ctx);
  expect(JSON.stringify(telegram.mock.calls)).not.toContain('private database details');
});

it('resolves replies in admin topics without registration destination middleware', async () => {
  const { ctx, telegram } = historyContext('/event_id');

  ctx.message!.reply_to_message = message;
  jest.mocked(eventDiscovery.lookup).mockResolvedValue(7);
  await eventIdCommand(ctx);
  expect(eventDiscovery.lookup).toHaveBeenCalledWith(
    expect.objectContaining({ actorId: 123, topicId: 5 }),
    10,
  );
  expect(JSON.stringify(telegram.mock.calls)).toContain('ID события: 7');
});
