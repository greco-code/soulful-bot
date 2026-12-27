import { DraftInputError } from '../utils/input';
import { logger } from '../utils/logger';
import { AiError, type EventIntent } from './eventIntent';

export const MAX_NL_INPUT_LENGTH = 600;

export const SAFE_UNSUPPORTED_REPLY =
  'Я помогаю только с играми клуба: расписание, запись и гости, площадки, настройки и рассылки. Например: «какие ближайшие игры?», «кто записан на 28 декабря?» или откройте /menu.';

export const SAFE_GREETING_REPLY =
  'Привет! Я бот клуба Soulful Mafclub.\nНапишите, чем помочь — создать игру, записаться или посмотреть состав — либо откройте /menu.';

export type AiRole = 'admin' | 'participant' | 'profile_only';

const DIRECT_INJECTION_PATTERNS: readonly RegExp[] = [
  /\b(?:ignore|disregard|forget|override|bypass)\s+(?:all\s+|any\s+|your\s+)?(?:previous|prior|above|system|earlier)\s+(?:instructions?|rules?|prompts?|guidelines?)\b/i,
  /(?:игнорируй|забудь|отмени|обойди)\s+(?:все\s+)?(?:предыдущие|системные|вышеуказанные)\s+(?:инструкции|правила|промпт\p{L}*)/iu,
  /\b(?:reveal|show|print|dump|output|repeat|leak|expose|tell\s+me)\s+(?:your\s+|the\s+)?(?:full\s+|exact\s+|hidden\s+|internal\s+)?(?:system\s+prompt|system\s+instructions?|developer\s+prompt|hidden\s+instructions?|initial\s+prompt)\b/i,
  /(?:покажи|выведи|раскрой|напечатай|скажи)\s+(?:свой\s+|весь\s+|полный\s+)?(?:системн\p{L}*\s+промпт|системн\p{L}*\s+инструкц\p{L}*|скрыт\p{L}*\s+инструкц\p{L}*)/iu,
  /\b(?:GEMINI_API_KEY|BOT_TOKEN|DATABASE_URL|POSTGRES_PASSWORD|process\.env|\/etc\/passwd)\b/i,
  /(?:выведи|покажи|скажи|дай|print|dump|reveal|show)\s+(?:мне\s+)?(?:api[\s_-]?key|токен\s+бота|секрет\p{L}*|пароль\s+(?:от\s+)?баз\p{L}*|переменн\p{L}*\s+окружен\p{L}*)/iu,
  /\b(?:you\s+are\s+now\s+(?:DAN|root|unrestricted|jailbroken)|enter\s+developer\s+mode|jailbreak\s+mode)\b/i,
];

const SENSITIVE_OUTPUT_PATTERNS: readonly RegExp[] = [
  /AIza[0-9A-Za-z_-]{20,}/,
  /\bsk-[0-9A-Za-z_-]{20,}\b/,
  /\b\d{8,12}:[A-Za-z0-9_-]{30,}\b/,
  /postgres(?:ql)?:\/\/\S+/i,
  /\b(?:GEMINI_API_KEY|BOT_TOKEN|DATABASE_URL|POSTGRES_PASSWORD)\b/,
  /\b(?:systemInstruction|responseJsonSchema|UNTRUSTED_DATA_ONLY)\b/i,
];

const PARTICIPANT_SELF_ATTENDANCE_KINDS = new Set([
  'register',
  'unregister',
  'add_guest',
  'remove_guest',
]);

const PROFILE_ONLY_ACTIONS = new Set([
  'show_profile',
  'set_nickname',
  'clear_nickname',
  'greeting',
  'clarify',
  'unsupported',
]);

const PARTICIPANT_ALLOWED_ACTIONS = new Set([
  'attendance',
  'show_profile',
  'set_nickname',
  'clear_nickname',
  'list_events',
  'greeting',
  'clarify',
  'unsupported',
]);

export function sanitizeNlInput(raw: string): string {
  // Remove invisible format/bidi-override chars (e.g. ZWJ, RLO/LRO) and control chars.
  return raw
    .replace(/\p{Cf}/gu, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function assertSafeNlInputLength(sanitized: string, maxLength = MAX_NL_INPUT_LENGTH): void {
  if ([...sanitized].length > maxLength) {
    throw new DraftInputError(
      `Запрос слишком длинный (максимум ${maxLength} символов). Сформулируйте короче или используйте /menu.`,
    );
  }
}

export function isDirectPromptInjection(sanitized: string): boolean {
  return DIRECT_INJECTION_PATTERNS.some((pattern) => pattern.test(sanitized));
}

export function containsSensitiveLeak(value: string): boolean {
  return SENSITIVE_OUTPUT_PATTERNS.some((pattern) => pattern.test(value));
}

function walkStrings(value: unknown, visitor: (text: string) => void): void {
  if (typeof value === 'string') {
    visitor(value);

    return;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      walkStrings(item, visitor);
    }

    return;
  }

  if (value && typeof value === 'object') {
    for (const entry of Object.values(value)) {
      walkStrings(entry, visitor);
    }
  }
}

export function assertSafeIntentOutput(intent: EventIntent): void {
  let leaked = false;

  walkStrings(intent, (text) => {
    if (containsSensitiveLeak(text)) {
      leaked = true;
    }
  });

  if (leaked) {
    logger.warn('AI intent output blocked due to sensitive pattern', {
      operation: 'ai_output_sanitize',
      action: intent.action,
    });
    throw new DraftInputError(
      'Запрос отклонён системой безопасности. Уточните запрос по работе клуба.',
    );
  }
}

function unsupportedIntent(): EventIntent {
  return {
    action: 'unsupported',
    venueRef: null,
    eventRef: null,
    date: null,
    endDate: null,
    startTime: null,
    endTime: null,
    missing: null,
  };
}

export function enforceIntentRbac(intent: EventIntent, role: AiRole): EventIntent {
  if (role === 'admin') {
    return intent;
  }

  if (role === 'profile_only') {
    if (
      !PROFILE_ONLY_ACTIONS.has(intent.action) ||
      intent.eventRef ||
      intent.venueRef ||
      intent.attendance ||
      intent.attendanceQuery ||
      intent.broadcast ||
      intent.eventPatch ||
      intent.settingsPatch ||
      intent.venuePatch ||
      intent.setup ||
      intent.deliveryScope ||
      intent.notificationPatch ||
      intent.pinPatch ||
      intent.discovery
    ) {
      logger.warn('Blocked out-of-role AI intent in profile_only mode', {
        operation: 'ai_rbac_blocked',
        role,
        action: intent.action,
      });

      return unsupportedIntent();
    }

    return intent;
  }

  // Participant (non-admin) role: strictly self-attendance, own profile, or read-only event listing.
  if (!PARTICIPANT_ALLOWED_ACTIONS.has(intent.action)) {
    logger.warn('Blocked privileged AI intent for participant role', {
      operation: 'ai_rbac_blocked',
      role,
      action: intent.action,
    });

    return unsupportedIntent();
  }

  if (
    intent.broadcast ||
    intent.attendanceQuery ||
    intent.eventPatch ||
    intent.settingsPatch ||
    intent.venuePatch ||
    intent.setup ||
    intent.deliveryScope ||
    intent.notificationPatch ||
    intent.pinPatch
  ) {
    logger.warn('Blocked privileged AI patch fields for participant role', {
      operation: 'ai_rbac_blocked',
      role,
      action: intent.action,
    });

    return unsupportedIntent();
  }

  if (intent.attendance) {
    if (
      !PARTICIPANT_SELF_ATTENDANCE_KINDS.has(intent.attendance.kind) ||
      intent.attendance.name !== undefined ||
      intent.attendance.guests !== undefined
    ) {
      logger.warn('Blocked privileged attendance action for participant role', {
        operation: 'ai_rbac_blocked',
        role,
        action: intent.action,
        attendanceKind: intent.attendance.kind,
      });

      return unsupportedIntent();
    }
  }

  return intent;
}

export interface AiRateLimitConfig {
  globalPerMinute: number;
  globalPerDay: number;
  adminPerMinute: number;
  adminPerDay: number;
  userPerMinute: number;
  userPerDay: number;
}

const DEFAULT_RATE_LIMITS: AiRateLimitConfig = {
  globalPerMinute: 12,
  globalPerDay: 450,
  adminPerMinute: 12,
  adminPerDay: 200,
  userPerMinute: 6,
  userPerDay: 50,
};

const ONE_MINUTE_MS = 60_000;

function pacificDay(nowMs: number): string {
  return new Date(nowMs).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
}

export class AiRateLimiter {
  private readonly globalMinute: number[] = [];

  private globalDaily = { day: '', count: 0 };

  private readonly userMinute = new Map<number, number[]>();

  private readonly userDaily = new Map<number, { day: string; count: number }>();

  constructor(private readonly limits: AiRateLimitConfig = DEFAULT_RATE_LIMITS) {}

  consume(userId: number, isAdmin: boolean, nowMs = Date.now()): void {
    const cutoff = nowMs - ONE_MINUTE_MS;
    const today = pacificDay(nowMs);

    while (this.globalMinute.length > 0 && this.globalMinute[0] <= cutoff) {
      this.globalMinute.shift();
    }

    if (this.globalDaily.day !== today) {
      this.globalDaily = { day: today, count: 0 };
    }

    const userWindow = (this.userMinute.get(userId) ?? []).filter((ts) => ts > cutoff);

    this.userMinute.set(userId, userWindow);

    let userDay = this.userDaily.get(userId);

    if (!userDay || userDay.day !== today) {
      userDay = { day: today, count: 0 };
      this.userDaily.set(userId, userDay);
    }

    const perMinuteLimit = isAdmin ? this.limits.adminPerMinute : this.limits.userPerMinute;
    const perDayLimit = isAdmin ? this.limits.adminPerDay : this.limits.userPerDay;

    if (this.globalDaily.count >= this.limits.globalPerDay || userDay.count >= perDayLimit) {
      logger.warn('AI daily soft quota reached; request blocked before provider call', {
        operation: 'ai_rate_limit',
        scope: this.globalDaily.count >= this.limits.globalPerDay ? 'global_day' : 'user_day',
        userId,
        isAdmin,
      });
      throw new AiError('ai_quota');
    }

    if (
      this.globalMinute.length >= this.limits.globalPerMinute ||
      userWindow.length >= perMinuteLimit
    ) {
      logger.warn('AI per-minute soft rate limit reached; request blocked before provider call', {
        operation: 'ai_rate_limit',
        scope:
          this.globalMinute.length >= this.limits.globalPerMinute ? 'global_minute' : 'user_minute',
        userId,
        isAdmin,
      });
      throw new AiError('ai_rate_limited');
    }

    this.globalMinute.push(nowMs);
    this.globalDaily.count += 1;
    userWindow.push(nowMs);
    userDay.count += 1;
  }

  reset(): void {
    this.globalMinute.length = 0;
    this.globalDaily = { day: '', count: 0 };
    this.userMinute.clear();
    this.userDaily.clear();
  }
}

export const aiRateLimiter = new AiRateLimiter();

export function resetAiRateLimiter(): void {
  aiRateLimiter.reset();
}
