import { DraftInputError } from '../src/services/eventDraftValues';
import { GrammyError } from 'grammy';
import { errorDetails, formatLogLine, logDetails } from '../src/utils/logDetails';

it('preserves safe identifiers and retry context without credentials or message contents', () => {
  const error = Object.assign(new Error('postgresql://user:secret@host/db; payment email'), {
    code: '23503',
    detail: 'private row',
  });

  const details = logDetails([
    {
      error,
      eventId: 1,
      updateId: 12,
      operation: 'event_save',
      retryable: false,
      token: 'secret',
      payment: 'private',
      rawUpdate: { text: 'private' },
    },
  ]);

  expect(details).toMatchObject({
    eventId: 1,
    updateId: 12,
    operation: 'event_save',
    errorCode: '23503',
    reason: 'Foreign key constraint violation',
    retryable: false,
  });
  expect(JSON.stringify(details)).not.toMatch(/secret|private|postgresql|payment/);
  const line = formatLogLine('2026-10-08T00:00:00Z', 'error', 'Event save failed', details);

  expect(line).toContain('Event save failed');
  expect(line).toContain('event_save');
  expect(line).not.toContain('\x1b');
});

it('describes Telegram rejections without leaking payload or API description', () => {
  const error = new GrammyError(
    'secret',
    { ok: false, error_code: 429, description: 'private payload', parameters: { retry_after: 20 } },
    'sendMessage',
    { text: 'private payment' },
  );

  expect(errorDetails(error)).toEqual({
    errorCode: 'telegram_429',
    reason: 'Telegram rate limit reached',
    retryAfter: 20,
  });
});

it('keeps safe stack locations and excludes unknown exception messages and arbitrary stack lines', () => {
  const error = new Error('BOT_TOKEN=secret');

  error.stack =
    'Error: BOT_TOKEN=secret\n    at task (/workspace/src/index.ts:20:4)\n    at https://secret.example/request';
  expect(errorDetails(error)).toEqual({
    reason: 'Unexpected application failure; inspect operation and stack',
    stack: 'src/index.ts:20:4',
  });
  expect(formatLogLine('now', 'warn', 'Invalid input\nFake log entry\x1b', {})).not.toMatch(
    /[\n\x1b]/,
  );
});

it('uses English reasons for expected draft failures and ignores unknown error codes', () => {
  expect(
    errorDetails(new DraftInputError('Площадка не найдена или название неоднозначно.')),
  ).toEqual({ errorCode: 'invalid_input', reason: 'Venue missing or ambiguous' });
  expect(errorDetails({ code: 'constructor', detail: 'secret' })).toEqual({
    reason: 'Unexpected application failure; inspect operation and stack',
  });
});
