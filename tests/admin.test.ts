import { eventDiscovery } from '../src/features/events/eventDiscovery';
import { organisations } from '../src/features/organisations/organisations';
import { Bot, Transformer } from 'grammy';
import { network, database } from './setup';
import { setupBotCommands } from '../src/bot';
import { EventService } from '../src/features/events/eventService';
import { attendance } from '../src/features/attendance/attendance';
import { updateAttendeeList } from '../src/utils/updateList';
import { MessageText } from '../src/const/index';
import { botInfo, event, message, user, destination } from './fixtures';

jest.mock('../src/features/events/eventService', () => ({
  EventService: { getEventByMessageId: jest.fn(), updateEventDescription: jest.fn() },
}));
jest.mock('../src/utils/updateList', () => ({ updateAttendeeList: jest.fn() }));

beforeEach(() => {
  jest.mocked(organisations.canManage).mockResolvedValue(true);
  jest.mocked(organisations.resolve).mockResolvedValue(destination);
  jest.mocked(EventService.getEventByMessageId).mockResolvedValue(event);
  jest
    .mocked(attendance.change)
    .mockReset()
    .mockResolvedValue({ status: 'changed', before: 0, after: 1, replayed: false });
});
let updateId = 0;

async function command(text: string, replyToEvent = true) {
  const bot = new Bot('999:test-only', { botInfo });
  const telegram = jest.fn(async () => ({ ok: true as const, result: true }));

  bot.api.config.use(telegram as Transformer);
  setupBotCommands(bot);
  await bot.handleUpdate({
    update_id: ++updateId,
    message: {
      ...message,
      from: { ...user, id: 1000 + updateId },
      message_id: 11,
      text,
      entities: [{ type: 'bot_command', offset: 0, length: text.split(' ')[0].length }],
      reply_to_message: replyToEvent ? message : undefined,
    },
  });
  expect(network).not.toHaveBeenCalled();

  return telegram;
}

it.each(['/addPlayer Test Guest', '/removePlayer Test Guest'])(
  'blocks non-admin %s through the command router',
  async (text) => {
    jest.mocked(organisations.canManage).mockResolvedValue(false);
    const telegram = await command(text);

    expect(EventService.getEventByMessageId).not.toHaveBeenCalled();
    expect(attendance.change).not.toHaveBeenCalled();
    expect(attendance.change).not.toHaveBeenCalled();
    expect(telegram).toHaveBeenCalledWith(
      expect.anything(),
      'sendMessage',
      expect.objectContaining({ text: MessageText.NoAccess, message_thread_id: 5 }),
      undefined,
    );
  },
);

it.each([
  ['/addPlayer Test Guest', 'manual_add'],
  ['/removePlayer Test Guest', 'manual_remove'],
] as const)('validates and routes %s for an admin', async (text, method) => {
  const telegram = await command(text);

  expect(attendance.change).toHaveBeenCalledWith(
    expect.objectContaining({
      eventId: 7,
      organisationId: 1,
      action: { kind: method, name: 'Test Guest' },
      source: { chatId: -100123, topicId: 5, messageId: 10 },
    }),
  );
  expect(updateAttendeeList).toHaveBeenCalledWith(expect.anything(), 7, -100123, 10);
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'deleteMessage',
    expect.objectContaining({ chat_id: -100123, message_id: 11 }),
    undefined,
  );
});

it('requires replying to an event before adding a player', async () => {
  const telegram = await command('/addPlayer Test Guest', false);

  expect(attendance.change).not.toHaveBeenCalled();
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'sendMessage',
    expect.objectContaining({ text: MessageText.ReplyToEventMessage }),
    undefined,
  );
});

it('rejects an empty player name', async () => {
  await command('/addPlayer');
  expect(attendance.change).not.toHaveBeenCalled();
});

it('reports an absent event without changing attendance', async () => {
  jest.mocked(EventService.getEventByMessageId).mockResolvedValue(null);
  const telegram = await command('/addPlayer Test Guest');

  expect(attendance.change).not.toHaveBeenCalled();
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'sendMessage',
    expect.objectContaining({ text: MessageText.EventNotFound }),
    undefined,
  );
});

it('blocks event creation by a non-admin before sending an event post', async () => {
  jest.mocked(organisations.canManage).mockResolvedValue(false);
  const telegram = await command('/event Game 12', false);

  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'sendMessage',
    expect.objectContaining({ text: MessageText.NoAccess }),
    undefined,
  );
  expect(telegram).not.toHaveBeenCalledWith(
    expect.anything(),
    'editMessageReplyMarkup',
    expect.anything(),
    undefined,
  );
});

it('rejects commands in an unbound topic without falling back to another organisation', async () => {
  jest.mocked(organisations.resolve).mockResolvedValue(null);
  const telegram = await command('/addPlayer Test Guest');

  expect(EventService.getEventByMessageId).not.toHaveBeenCalled();
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'sendMessage',
    expect.objectContaining({ text: MessageText.NoAccess }),
    undefined,
  );
});

it('rejects a partially numeric admin ID without changing roles', async () => {
  await command('/addAdmin 123junk');
  expect(organisations.setAdmin).not.toHaveBeenCalled();
});

it('reports a full event for manual additions instead of claiming the player was added', async () => {
  jest
    .mocked(attendance.change)
    .mockResolvedValue({ status: 'full', before: 12, after: 12, replayed: false });
  const telegram = await command('/addPlayer Extra Guest');

  expect(updateAttendeeList).not.toHaveBeenCalled();
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'sendMessage',
    expect.objectContaining({ text: MessageText.EventFull }),
    undefined,
  );
});

it('reports a failed manual transaction without refreshing or confirming success', async () => {
  jest.mocked(attendance.change).mockRejectedValue(new Error('Write failed'));
  const telegram = await command('/addPlayer Extra Guest');

  expect(updateAttendeeList).not.toHaveBeenCalled();
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'sendMessage',
    expect.objectContaining({ text: MessageText.Error }),
    undefined,
  );
});

it('routes capacity changes through the authorised transactional service', async () => {
  await command('/updateMax 14');
  expect(attendance.setCapacity).toHaveBeenCalledWith(
    expect.objectContaining({
      organisationId: 1,
      eventId: 7,
      source: { chatId: -100123, topicId: 5, messageId: 10 },
    }),
    14,
  );
});

it('lets an admin retrieve the event ID needed for private history commands', async () => {
  jest.mocked(eventDiscovery.lookup).mockResolvedValue(7);
  const telegram = await command('/event_id');

  expect(eventDiscovery.lookup).toHaveBeenCalledWith(
    { organisationId: 1, actorId: 1000 + updateId, chatId: -100123, topicId: 5 },
    10,
  );
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'sendMessage',
    expect.objectContaining({ text: 'ID события: 7' }),
    undefined,
  );
});

it('refreshes a changed description from the database through the ordered roster path', async () => {
  jest.mocked(EventService.updateEventDescription).mockResolvedValue(true);
  await command('/updateDescription <Hall> & friends');

  expect(EventService.updateEventDescription).toHaveBeenCalledWith(
    7,
    '<Hall> & friends',
    { organisationId: 1, actorId: 1015, chatId: -100123, topicId: 5 },
    10,
  );
  expect(updateAttendeeList).toHaveBeenCalledWith(expect.anything(), 7, -100123, 10);
});

it.each([
  ['', 'Пожалуйста, укажите текст для уведомления.'],
  ['x'.repeat(501), MessageText.InputTooLong],
  ['🦊'.repeat(251), MessageText.InputTooLong],
])('rejects empty or oversized legacy notification input: case %#', async (body, response) => {
  const telegram = await command(`/notifyAll ${body}`);

  expect(EventService.getEventByMessageId).not.toHaveBeenCalled();
  expect(database.query).not.toHaveBeenCalled();
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'sendMessage',
    expect.objectContaining({ text: response, message_thread_id: 5 }),
    undefined,
  );
  expect(telegram).not.toHaveBeenCalledWith(
    expect.anything(),
    'deleteMessage',
    expect.anything(),
    undefined,
  );
});

it.each(['x'.repeat(500), '🦊'.repeat(250)])(
  'allows notification bodies at the legacy UTF-16 limit: case %#',
  async (body) => {
    database.query.mockResolvedValueOnce({ rows: [] });
    const telegram = await command(`/notifyAll ${body}`);

    expect(EventService.getEventByMessageId).toHaveBeenCalled();
    expect(database.query).toHaveBeenCalledWith(expect.any(String), [7, 1]);
    expect(telegram).toHaveBeenCalledWith(
      expect.anything(),
      'sendMessage',
      expect.objectContaining({
        text: 'Нет зарегистрированных участников с аккаунтами Telegram для этого события.',
      }),
      undefined,
    );
  },
);
