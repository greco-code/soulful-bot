import { updateDescriptionCommand } from '../src/features/events/commands/updateDescription';
import { notifyAllCommand } from '../src/features/delivery/commands/notifyAll';
import { EventService } from '../src/features/events/eventService';
import { getEventAttendeesWithUserId } from '../src/features/attendance/queries';
import { updateAttendeeList } from '../src/utils/updateList';
import { MessageText } from '../src/const/index';
import { broadcastMessage } from '../src/features/delivery/broadcastService';
import { context, event, message } from './fixtures';
import type { Transformer } from 'grammy';

jest.mock('../src/features/events/eventService', () => ({
  EventService: { getEventByMessageId: jest.fn(), updateEventDescription: jest.fn() },
}));
jest.mock('../src/features/attendance/queries', () => ({ getEventAttendeesWithUserId: jest.fn() }));
jest.mock('../src/utils/updateList', () => ({ updateAttendeeList: jest.fn() }));

function fixture(text: string) {
  const value = context({ update_id: 1, message: { ...message, message_id: 11, text } });

  value.ctx.eventMessageId = 10;
  value.ctx.notificationText = text;

  const telegram = jest.fn(
    async (_previous: unknown, _method: string, _payload: Record<string, unknown>) => ({
      ok: true as const,
      result: message,
    }),
  );

  value.ctx.api.config.use(telegram as Transformer);

  return { ...value, telegram };
}

beforeEach(() => {
  jest.mocked(EventService.getEventByMessageId).mockReset().mockResolvedValue(event);
  jest.mocked(EventService.updateEventDescription).mockReset().mockResolvedValue(true);
  jest.mocked(updateAttendeeList).mockReset().mockResolvedValue(undefined);
  jest
    .mocked(getEventAttendeesWithUserId)
    .mockReset()
    .mockResolvedValue({
      rows: [{ user_id: '123', name: 'Test Player' }],
      rowCount: 1,
      command: 'SELECT',
      oid: 0,
      fields: [],
    });
});

afterEach(() => jest.restoreAllMocks());

it.each([' <Hall> & friends ', '🦊 Игра\nDeux  espaces', 'x'.repeat(2500)])(
  'preserves legacy description parsing and refresh-before-deletion: case %#',
  async (input) => {
    const { ctx, telegram } = fixture(`/updateDescription ${input}`);

    await updateDescriptionCommand(ctx);
    expect(EventService.updateEventDescription).toHaveBeenCalledWith(
      7,
      input.trim(),
      { organisationId: 1, chatId: -100123, topicId: 5, actorId: 123 },
      10,
    );
    expect(updateAttendeeList).toHaveBeenCalledWith(ctx, 7, -100123, 10);
    expect(telegram.mock.calls.map((call) => call[1])).toEqual(['deleteMessage']);
    expect(jest.mocked(updateAttendeeList).mock.invocationCallOrder[0]).toBeLessThan(
      telegram.mock.invocationCallOrder[0],
    );
  },
);

it.each(['/updateDescription', '/updateDescription    ', '/updateDescription\tNew'])(
  'replies and deletes empty legacy description input: %s',
  async (input) => {
    const { ctx, telegram } = fixture(input);

    await updateDescriptionCommand(ctx);
    expect(EventService.getEventByMessageId).not.toHaveBeenCalled();
    expect(telegram.mock.calls.map((call) => call[1])).toEqual(['sendMessage', 'deleteMessage']);
    expect(telegram.mock.calls[0][2]).toMatchObject({
      text: MessageText.NewDescriptionNeeded,
      message_thread_id: 5,
    });
  },
);

it.each(['missing', 'write-failed'] as const)(
  'keeps the legacy description error reply and deletion for %s',
  async (failure) => {
    const { ctx, telegram } = fixture('/updateDescription New');

    if (failure === 'missing') {
      jest.mocked(EventService.getEventByMessageId).mockResolvedValue(null);
    } else {
      jest.mocked(EventService.updateEventDescription).mockResolvedValue(false);
    }

    await updateDescriptionCommand(ctx);
    expect(updateAttendeeList).not.toHaveBeenCalled();
    expect(telegram.mock.calls.map((call) => call[1])).toEqual(['sendMessage', 'deleteMessage']);
    expect(telegram.mock.calls[0][2]).toMatchObject({
      text: failure === 'missing' ? MessageText.EventNotFound : MessageText.Error,
      message_thread_id: 5,
    });
  },
);

it('does not delete a description command when its roster refresh throws', async () => {
  const { ctx, telegram } = fixture('/updateDescription New');

  jest.mocked(updateAttendeeList).mockRejectedValueOnce(new Error('Refresh failed'));
  await expect(updateDescriptionCommand(ctx)).rejects.toThrow('Refresh failed');
  expect(EventService.updateEventDescription).toHaveBeenCalled();
  expect(telegram).not.toHaveBeenCalled();
});

it('renders legacy mentions from saved names with exact Unicode offsets', async () => {
  const { ctx, telegram } = fixture('🦊 <Hello>\nПривет');

  jest.mocked(getEventAttendeesWithUserId).mockResolvedValue({
    rows: [{ user_id: '123', name: 'Zoë 🦊 Иванова' }],
    rowCount: 1,
    command: 'SELECT',
    oid: 0,
    fields: [],
  });

  const memberLookup = jest
    .spyOn(ctx.api, 'getChatMember')
    .mockRejectedValue(new Error('Unavailable'));

  await notifyAllCommand(ctx);
  expect(getEventAttendeesWithUserId).toHaveBeenCalledWith(7, 1);
  expect(memberLookup).not.toHaveBeenCalled();
  const send = telegram.mock.calls.find((call) => call[1] === 'sendMessage');

  expect(send?.[2]).toEqual({
    chat_id: -100123,
    message_thread_id: 5,
    text: '🦊 <Hello>\nПривет\n\nZoë 🦊 Иванова',
    entities: [
      {
        type: 'text_mention',
        offset: '🦊 <Hello>\nПривет\n\n'.length,
        length: 'Zoë 🦊 Иванова'.length,
        user: { id: 123, is_bot: false, first_name: 'Zoë 🦊 Иванова' },
      },
    ],
  });
  expect(telegram.mock.calls.map((call) => call[1])).toEqual(['sendMessage', 'deleteMessage']);
});

it('includes every saved participant when Telegram member lookups would fail', async () => {
  const { ctx, telegram } = fixture('Hello');

  const rows = [
    { user_id: '123', name: 'First' },
    { user_id: '456', name: 'Second' },
  ];

  jest
    .mocked(getEventAttendeesWithUserId)
    .mockResolvedValue({ rows, rowCount: 2, command: 'SELECT', oid: 0, fields: [] });

  const memberLookup = jest
    .spyOn(ctx.api, 'getChatMember')
    .mockRejectedValue(new Error('Unavailable'));

  await notifyAllCommand(ctx);
  expect(memberLookup).not.toHaveBeenCalled();
  expect(telegram.mock.calls[0][2]).toMatchObject({
    text: 'Hello\n\nFirst Second',
    entities: [
      expect.objectContaining({ offset: 7, length: 5, user: expect.objectContaining({ id: 123 }) }),
      expect.objectContaining({
        offset: 13,
        length: 6,
        user: expect.objectContaining({ id: 456 }),
      }),
    ],
  });
});

it('still mentions the saved participant when every Telegram member lookup would fail', async () => {
  const { ctx, telegram } = fixture('Hello');

  jest.spyOn(ctx.api, 'getChatMember').mockRejectedValue(new Error('Member missing'));
  await notifyAllCommand(ctx);
  expect(ctx.api.getChatMember).not.toHaveBeenCalled();
  expect(telegram.mock.calls[0][2]).toMatchObject({
    text: 'Hello\n\nTest Player',
    entities: [expect.objectContaining({ user: expect.objectContaining({ id: 123 }) })],
  });
});

it('replies and deletes when no Telegram accounts are registered', async () => {
  const { ctx, telegram } = fixture('Hello');

  jest
    .mocked(getEventAttendeesWithUserId)
    .mockResolvedValue({ rows: [], rowCount: 0, command: 'SELECT', oid: 0, fields: [] });
  await notifyAllCommand(ctx);
  expect(telegram.mock.calls.map((call) => call[1])).toEqual(['sendMessage', 'deleteMessage']);
  expect(telegram.mock.calls[0][2]).toMatchObject({
    text: 'Нет зарегистрированных участников с аккаунтами Telegram для этого события.',
  });
});

it('lets attendee-query failures escape before notification delivery or cleanup', async () => {
  const { ctx, telegram } = fixture('Hello');

  jest.mocked(getEventAttendeesWithUserId).mockRejectedValueOnce(new Error('Database unavailable'));
  await expect(notifyAllCommand(ctx)).rejects.toThrow('Database unavailable');
  expect(telegram).not.toHaveBeenCalled();
});

it('reports a send failure and deletes without retrying the notification', async () => {
  const { ctx, telegram } = fixture('Hello');

  jest.spyOn(ctx.api, 'sendMessage').mockRejectedValueOnce(new Error('Send failed'));
  await notifyAllCommand(ctx);
  expect(ctx.api.sendMessage).toHaveBeenCalledTimes(2);
  expect(telegram.mock.calls.map((call) => call[1])).toEqual(['sendMessage', 'deleteMessage']);
  expect(telegram.mock.calls[0][2]).toMatchObject({
    text: MessageText.Error,
    message_thread_id: 5,
  });
});

it('preserves the legacy cleanup retry after a successful send but failed command deletion', async () => {
  const { ctx, telegram } = fixture('Hello');

  jest.spyOn(ctx.api, 'deleteMessage').mockRejectedValueOnce(new Error('Deletion failed'));
  await notifyAllCommand(ctx);
  expect(ctx.api.deleteMessage).toHaveBeenCalledTimes(2);
  expect(
    telegram.mock.calls.filter((call) => call[1] === 'sendMessage').map((call) => call[2].text),
  ).toEqual(['Hello\n\nTest Player', MessageText.Error]);
});

it.each([0, 1, 7, 40])('keeps reviewed broadcast mention boundaries for %i recipients', (count) => {
  const names = ['Zoë 🦊', 'Иван Иванов', '李雷', '<Hello> & friends'];

  const recipients = Array.from({ length: count }, (_, index) => ({
    id: String(100 + index),
    name: `${names[index % names.length]} ${index}`,
  }));
  const result = broadcastMessage('  🦊 Body\nSecond line', recipients);

  expect(result.text.startsWith('  🦊 Body\nSecond line')).toBe(true);
  expect(result.entities).toHaveLength(count);

  for (const [index, entity] of result.entities.entries()) {
    expect(result.text.slice(entity.offset, entity.offset + entity.length)).toBe(
      recipients[index].name,
    );
    expect(entity).toMatchObject({
      type: 'text_mention',
      user: { id: Number(recipients[index].id), is_bot: false, first_name: recipients[index].name },
    });
  }
});

it('retains the reviewed broadcast length limit and strict recipient IDs', () => {
  const recipients = [{ id: '123', name: 'abc' }];

  expect(broadcastMessage('x'.repeat(4091), recipients).text).toHaveLength(4096);
  expect(() => broadcastMessage('x'.repeat(4092), recipients)).toThrow('слишком длинное');
  expect(() => broadcastMessage('Body', [{ id: '123junk', name: 'abc' }])).toThrow(
    'Некорректный ID',
  );
});
