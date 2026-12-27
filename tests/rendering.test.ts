import { GrammyError } from 'grammy';
import { logger } from '../src/utils/logger';
import { updateAttendeeList } from '../src/utils/updateList';
import { database } from './setup';
import { callback, message } from './fixtures';

function eventQuery(event = { description: 'Game night', registration_deleted: false }) {
  database.query
    .mockResolvedValue({ rows: [], rowCount: 0 })
    .mockResolvedValueOnce({ rows: [] }) // begin
    .mockResolvedValueOnce({ rows: [{ id: 1 }] })
    .mockResolvedValueOnce({ rows: [{ id: 1 }], rowCount: 1 })
    .mockResolvedValueOnce({
      rows: [{ ...event, roster_dirty: true, roster_attempts: 0, roster_retry_at: null }],
    })
    .mockResolvedValueOnce({ rows: [], rowCount: 0 }); // chat cooldown
}

beforeEach(() => {
  database.query.mockReset();
  eventQuery();
});

it('renders names, usernames, guests and total while preserving the description and buttons', async () => {
  database.query.mockResolvedValueOnce({
    rows: [
      { name: 'Test Player', user_id: 123, guest_of_user_id: null, username: 'test_player' },
      { name: "Test Player's +1", user_id: null, guest_of_user_id: 123, username: null },
      { name: 'Manual Player', user_id: null, guest_of_user_id: null, username: null },
    ],
  });
  const { ctx, telegram, network } = callback('add:7');

  const memberLookup = jest.spyOn(ctx.api, 'getChatMember');

  await updateAttendeeList(ctx, 7, -100123, 10);
  expect(memberLookup).not.toHaveBeenCalled();
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'editMessageText',
    {
      chat_id: -100123,
      message_id: 10,
      text: "Game night\n\nПредварительный состав:\n1. Test Player (@test_player)\n   └─ Test Player's +1\n2. Manual Player\n\n<b>Всего участников: 3</b>",
      reply_markup: expect.objectContaining({ inline_keyboard: expect.any(Array) }),
      parse_mode: 'HTML',
    },
    expect.anything(),
  );
  expect(database.release).toHaveBeenCalledTimes(1);
  expect(network).not.toHaveBeenCalled();
});

it('replaces the old roster rather than appending another copy', async () => {
  database.query.mockResolvedValueOnce({ rows: [] });
  const { ctx, telegram } = callback('remove:7');

  if (!ctx.callbackQuery?.message) {
    throw new Error('Missing test message');
  }

  ctx.callbackQuery.message = {
    ...message,
    text: 'Game night\n\nПредварительный состав:\n1. Old Player',
  };
  await updateAttendeeList(ctx, 7, -100123, 10);
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'editMessageText',
    expect.objectContaining({
      text: 'Game night\n\nПредварительный состав:\nПока никого нет\n\n<b>Всего участников: 0</b>',
    }),
    expect.anything(),
  );
});

it('keeps the saved player name when no username was observed', async () => {
  database.query.mockResolvedValueOnce({
    rows: [{ name: 'Test Player', user_id: 123, guest_of_user_id: null, username: null }],
  });
  const { ctx, telegram } = callback('add:7');

  const memberLookup = jest.spyOn(ctx.api, 'getChatMember');

  await updateAttendeeList(ctx, 7, -100123, 10);
  expect(memberLookup).not.toHaveBeenCalled();
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'editMessageText',
    expect.objectContaining({ text: expect.stringContaining('1. Test Player\n') }),
    expect.anything(),
  );
  expect(database.release).toHaveBeenCalledTimes(1);
});

it('releases the connection and does not edit the post when the roster query fails', async () => {
  database.query.mockReset().mockRejectedValueOnce(new Error('Database unavailable'));
  const { ctx, telegram } = callback('add:7');

  await updateAttendeeList(ctx, 7, -100123, 10);
  expect(database.release).toHaveBeenCalledTimes(1);
  expect(telegram).not.toHaveBeenCalled();
});

it('escapes stored names, guests and the database description before HTML rendering', async () => {
  database.query.mockReset();
  eventQuery({ description: '<Venue> & parking', registration_deleted: false });
  database.query.mockResolvedValueOnce({
    rows: [
      { name: '<b>A & B</b>', user_id: null, guest_of_user_id: null },
      { name: '<script>guest</script>', user_id: null, guest_of_user_id: 123 },
    ],
  });
  const { ctx, telegram } = callback('add:7');

  if (!ctx.callbackQuery?.message) {
    throw new Error('Missing fixture');
  }

  ctx.callbackQuery.message = { ...message, text: '<Venue> & parking' };
  await updateAttendeeList(ctx, 7, -100123, 10);
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'editMessageText',
    expect.objectContaining({
      text: expect.stringContaining(
        '&lt;Venue&gt; &amp; parking\n\nПредварительный состав:\n1. &lt;b&gt;A &amp; B&lt;/b&gt;\n   └─ &lt;script&gt;guest&lt;/script&gt;',
      ),
    }),
    expect.anything(),
  );
});

it('records a manually deleted post without reposting or treating deletion as an unexpected failure', async () => {
  database.query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rowCount: 1 });
  const { ctx, telegram } = callback('add:7');

  jest
    .spyOn(ctx.api, 'editMessageText')
    .mockRejectedValue(
      new GrammyError(
        'test',
        { ok: false, error_code: 400, description: 'Bad Request: message to edit not found' },
        'editMessageText',
        {},
      ),
    );
  await updateAttendeeList(ctx, 7, -100123, 10);
  expect(database.query).toHaveBeenCalledWith(
    expect.stringContaining('registration_deleted=TRUE'),
    [7, 1, -100123, 10],
  );
  expect(logger.error).not.toHaveBeenCalled();
  expect(telegram).not.toHaveBeenCalled();
});
it('does not mark a post deleted for permission failures', async () => {
  database.query.mockResolvedValueOnce({ rows: [] });
  const { ctx } = callback('add:7');

  jest
    .spyOn(ctx.api, 'editMessageText')
    .mockRejectedValue(
      new GrammyError(
        'test',
        { ok: false, error_code: 403, description: 'Forbidden' },
        'editMessageText',
        {},
      ),
    );
  await updateAttendeeList(ctx, 7, -100123, 10);
  expect(database.query).not.toHaveBeenCalledWith(
    expect.stringContaining('registration_deleted=TRUE'),
    expect.anything(),
  );
  expect(logger.error).toHaveBeenCalledWith(
    'Registration message refresh failed',
    expect.objectContaining({ eventId: 7, retryable: false }),
  );
});
it('skips later refreshes of a post already known to be deleted', async () => {
  database.query.mockReset();
  eventQuery({ description: 'Game night', registration_deleted: true });
  const { ctx, telegram } = callback('add:7');

  await updateAttendeeList(ctx, 7, -100123, 10);
  expect(telegram).not.toHaveBeenCalled();
  expect(database.query).not.toHaveBeenCalledWith(
    expect.stringContaining('FROM attendees'),
    expect.anything(),
  );
});
