import { handleCallbackQuery } from '../src/features/attendance/commands/callback_query';
import { attendance } from '../src/features/attendance/attendance';
import { AttendanceStatus } from '../src/features/attendance/attendanceService';
import { updateAttendeeList } from '../src/utils/updateList';
import { MessageText } from '../src/const/index';
import { callback } from './fixtures';

jest.mock('../src/utils/updateList', () => ({ updateAttendeeList: jest.fn() }));
beforeEach(() => {
  jest
    .mocked(attendance.change)
    .mockReset()
    .mockResolvedValue({ status: 'changed', before: 0, after: 1, replayed: false });
});

it.each([
  ['add:7', 'register', MessageText.RSVPConfirmed],
  ['remove:7', 'unregister', MessageText.RSVCanceled],
  ['addGuest:7', 'add_guest', MessageText.GuestAdded],
  ['removeGuest:7', 'remove_guest', MessageText.GuestRemoved],
])(
  'routes %s with trusted actor, organisation, update key, and message source',
  async (data, kind, text) => {
    const { ctx, telegram } = callback(data);

    await handleCallbackQuery(ctx);
    expect(attendance.change).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 7,
        actorId: 123,
        organisationId: 1,
        requestKey: 'telegram:999:1',
        source: { chatId: -100123, topicId: 5, messageId: 10 },
        action: expect.objectContaining({ kind }),
      }),
    );
    expect(telegram).toHaveBeenCalledWith(
      expect.anything(),
      'answerCallbackQuery',
      expect.objectContaining({ text }),
      undefined,
    );
    expect(updateAttendeeList).toHaveBeenCalledWith(ctx, 7, -100123, 10);
  },
);

it.each<[string, AttendanceStatus, string]>([
  ['add:7', 'already_registered', MessageText.AlreadyRegistered],
  ['add:7', 'full', MessageText.EventFull],
  ['addGuest:7', 'full', MessageText.EventFull],
  ['addGuest:7', 'not_registered', MessageText.NotRegisteredForGuest],
  ['remove:7', 'not_registered', MessageText.NotRegistered],
  ['removeGuest:7', 'no_guest', MessageText.NoGuestToRemove],
])(
  'reports %s outcome %s without publishing a successful roster update',
  async (data, status, text) => {
    jest
      .mocked(attendance.change)
      .mockResolvedValue({ status, before: 1, after: 1, replayed: false });
    const { ctx, telegram } = callback(data);

    await handleCallbackQuery(ctx);
    expect(updateAttendeeList).not.toHaveBeenCalled();
    expect(telegram).toHaveBeenCalledWith(
      expect.anything(),
      'answerCallbackQuery',
      expect.objectContaining({ text }),
      undefined,
    );
  },
);

it('does not confirm a failed database transaction', async () => {
  jest.mocked(attendance.change).mockRejectedValue(new Error('Database unavailable'));
  const { ctx, telegram } = callback('add:7');

  await handleCallbackQuery(ctx);
  expect(updateAttendeeList).not.toHaveBeenCalled();
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'answerCallbackQuery',
    expect.objectContaining({ text: MessageText.Error }),
    undefined,
  );
});

it('refreshes the current roster after replay without introducing another mutation path', async () => {
  jest
    .mocked(attendance.change)
    .mockResolvedValue({ status: 'changed', before: 0, after: 1, replayed: true });
  await handleCallbackQuery(callback('add:7').ctx);
  expect(attendance.change).toHaveBeenCalledTimes(1);
  expect(updateAttendeeList).toHaveBeenCalledTimes(1);
});

it('still refreshes committed attendance if the Telegram callback acknowledgement fails', async () => {
  const { ctx } = callback('add:7');

  jest.spyOn(ctx, 'answerCallbackQuery').mockRejectedValue(new Error('Callback expired'));
  await handleCallbackQuery(ctx);
  expect(attendance.change).toHaveBeenCalledTimes(1);
  expect(updateAttendeeList).toHaveBeenCalledTimes(1);
});

it('rejects callbacks in an unbound topic', async () => {
  const { ctx } = callback('add:7');

  ctx.destination = undefined;
  await handleCallbackQuery(ctx);
  expect(attendance.change).not.toHaveBeenCalled();
});

it.each(['', 'add:7:extra', 'add:7junk', 'add:0', 'add:9007199254740992', 'unknown:7'])(
  'rejects malformed/unsupported callback %s',
  async (data) => {
    await handleCallbackQuery(callback(data).ctx);
    expect(attendance.change).not.toHaveBeenCalled();
  },
);
