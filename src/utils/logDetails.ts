import { DraftInputError } from './input';
import { GrammyError, HttpError } from 'grammy';

const reasons = new Map(
  Object.entries({
    ai_quota: 'AI free-tier quota exceeded; no action executed',
    ai_rate_limited: 'AI provider rate limit exceeded after retries; no action executed',
    ai_configuration:
      'Gemini rejected the configured key, model or request (HTTP 400/401/403/404); check provider access',
    ai_unavailable: 'AI provider unavailable; no action executed',
    ai_invalid_response: 'AI output did not match the allowed action schema',
    '23505': 'Unique constraint violation',
    '23503': 'Foreign key constraint violation',
    '23514': 'Check constraint violation',
    '23502': 'Required database value missing',
    '40001': 'Transaction serialization conflict',
    '40P01': 'Database deadlock',
    ECONNREFUSED: 'Connection refused',
    ECONNRESET: 'Connection reset',
    ETIMEDOUT: 'Connection timed out',
    ENOTFOUND: 'Host lookup failed',
  }),
);

const applicationReasons = new Map(
  Object.entries({
    'Access denied': 'Access denied',
    'Нет доступа': 'Organisation access denied',
    'Нельзя удалить последнего администратора организации':
      'Cannot remove the last organisation administrator',
    'Event unavailable': 'Event unavailable in the requested scope',
    'Capacity is below attendance': 'Requested capacity is below current attendance',
    'Invalid capacity': 'Invalid capacity',
    'Request key reused for a different action': 'Update key reused for a different action',
  }),
);

export function errorDetails(error: unknown): Record<string, string | number> {
  if (error instanceof GrammyError) {
    const reason =
      (
        {
          400: 'Telegram rejected the request',
          401: 'Telegram authentication failed',
          403: 'Telegram permission denied',
          404: 'Telegram resource not found',
          429: 'Telegram rate limit reached',
        } as Record<number, string>
      )[error.error_code] || 'Telegram server request failed';

    return {
      errorCode: `telegram_${error.error_code}`,
      reason,
      ...(error.parameters.retry_after ? { retryAfter: error.parameters.retry_after } : {}),
    };
  }

  if (error instanceof HttpError) {
    return {
      errorCode: 'telegram_transport',
      reason: 'Telegram transport failed; send outcome may be uncertain',
    };
  }

  if (error instanceof DraftInputError) {
    const reason = error.message.startsWith('Назначение используется')
      ? 'Destination is referenced by retained events or publications'
      : error.message.includes('Площадка не найдена')
        ? 'Venue missing or ambiguous'
        : error.message.includes('Черновик недоступен')
          ? 'Draft expired, stale or unavailable'
          : error.message.includes('прав') || error.message.includes('Нужны права')
            ? 'Admin authorisation or destination required'
            : 'Invalid, missing or unsupported event/configuration input';

    return { errorCode: 'invalid_input', reason };
  }

  const code =
    error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
      ? error.code
      : undefined;

  const knownCodeReason = code ? reasons.get(code) : undefined;

  const applicationReason =
    error instanceof Error ? applicationReasons.get(error.message) : undefined;

  const reason =
    knownCodeReason ||
    applicationReason ||
    'Unexpected application failure; inspect operation and stack';

  // Error messages, SQL detail, API payloads and arbitrary stack text can contain credentials.
  const stack =
    error instanceof Error
      ? (error.stack || '')
          .split('\n')
          .slice(1)
          .map(
            (line) =>
              line.match(/(?:src|build|node_modules)\/[A-Za-z0-9_./-]+\.(?:ts|js):\d+:\d+/)?.[0],
          )
          .filter(Boolean)
          .slice(0, 5)
          .join(' <- ')
      : '';

  return {
    reason,
    ...(code && knownCodeReason ? { errorCode: code } : {}),
    ...(stack ? { stack } : {}),
  };
}

export function logDetails(values: unknown[]): Record<string, string | number | boolean> {
  const result: Record<string, string | number | boolean> = {};

  const ids = new Set([
    'organisationId',
    'eventId',
    'updateId',
    'chatId',
    'topicId',
    'userId',
    'messageId',
    'publicationId',
    'attempt',
    'retryAfter',
  ]);
  const labels = new Set(['operation', 'outcome', 'retryAt', 'retryable', 'errorCode']);

  for (const value of values) {
    if (value instanceof Error) {
      Object.assign(result, errorDetails(value));
    } else if (value && typeof value === 'object') {
      if ('error' in value) {
        Object.assign(result, errorDetails(value.error));
      }

      for (const [key, field] of Object.entries(value)) {
        if (
          ids.has(key) &&
          ((typeof field === 'number' && Number.isFinite(field)) ||
            (typeof field === 'string' && /^-?\d+$/.test(field)))
        ) {
          result[key] = field;
        } else if (
          labels.has(key) &&
          (typeof field === 'boolean' ||
            (typeof field === 'string' && /^[A-Za-z0-9_.:-]{1,80}$/.test(field)))
        ) {
          result[key] = field;
        }
      }
    }
  }

  return result;
}

export function formatLogLine(
  timestamp: unknown,
  level: unknown,
  message: unknown,
  details: unknown,
): string {
  return `${timestamp} [${level}]: ${String(message).replace(/[\r\n\x1b]/g, ' ')}${details && typeof details === 'object' && Object.keys(details).length ? ` | ${JSON.stringify(details)}` : ''}`;
}
