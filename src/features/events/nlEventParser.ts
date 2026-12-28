import { DraftInputError } from '../../utils/input';
import { eventLabel, isEventEnded } from './eventDiscoveryValues';
import { torontoDate } from './eventDraftValues';
import { parseEventIdFromMessageText } from './replyEventResolver';
import { normalizeRussianNameToNominative } from './russianNames';

const RUSSIAN_MONTHS: Record<string, number> = {
  января: 1,
  январь: 1,
  янв: 1,
  февраля: 2,
  февраль: 2,
  фев: 2,
  марта: 3,
  март: 3,
  мар: 3,
  апреля: 4,
  апрель: 4,
  апр: 4,
  мая: 5,
  май: 5,
  июня: 6,
  июнь: 6,
  июн: 6,
  июля: 7,
  июль: 7,
  июл: 7,
  августа: 8,
  август: 8,
  авг: 8,
  сентября: 9,
  сентябрь: 9,
  сен: 9,
  сент: 9,
  октября: 10,
  октябрь: 10,
  окт: 10,
  ноября: 11,
  ноябрь: 11,
  ноя: 11,
  нояб: 11,
  декабря: 12,
  декабрь: 12,
  дек: 12,
};

const ENGLISH_MONTHS: Record<string, number> = {
  january: 1,
  jan: 1,
  february: 2,
  feb: 2,
  march: 3,
  mar: 3,
  april: 4,
  apr: 4,
  may: 5,
  june: 6,
  jun: 6,
  july: 7,
  jul: 7,
  august: 8,
  aug: 8,
  september: 9,
  sep: 9,
  sept: 9,
  october: 10,
  oct: 10,
  november: 11,
  nov: 11,
  december: 12,
  dec: 12,
};

const RUSSIAN_WEEKDAYS: Record<string, number> = {
  воскресенье: 0,
  воскресенья: 0,
  вс: 0,
  понедельник: 1,
  пн: 1,
  вторник: 2,
  вт: 2,
  среду: 3,
  среда: 3,
  ср: 3,
  четверг: 4,
  чт: 4,
  пятницу: 5,
  пятница: 5,
  пт: 5,
  субботу: 6,
  суббота: 6,
  сб: 6,
};

const ENGLISH_WEEKDAYS: Record<string, number> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
};

export interface ExtractedDate {
  iso: string | null;
  invalid: boolean;
  hasExplicitYear: boolean;
  monthDay: string | null;
  weekday?: number;
  index: number;
  endIndex: number;
  raw: string;
  kind: 'calendar' | 'relative';
}

function isValidCalendarDateParts(year: number, month: number, day: number): boolean {
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }

  const check = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));

  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() + 1 === month &&
    check.getUTCDate() === day
  );
}

function formatIsoDate(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function addDaysToIsoDate(isoDate: string, days: number): string {
  const base = new Date(`${isoDate}T12:00:00Z`);

  base.setUTCDate(base.getUTCDate() + days);

  return base.toISOString().slice(0, 10);
}

export function nextCalendarDate(isoDate: string): string {
  return addDaysToIsoDate(isoDate, 1);
}

function resolveYearForMonthDay(
  month: number,
  day: number,
  referenceDate: string,
  mode: 'future' | 'lookup',
): { iso: string | null; invalid: boolean; monthDay: string } {
  const monthDay = `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

  if (!isValidCalendarDateParts(2000, month, day)) {
    return { iso: null, invalid: true, monthDay };
  }

  const refYear = Number(referenceDate.slice(0, 4));

  if (mode === 'future') {
    for (let year = refYear; year <= 2100; year++) {
      if (isValidCalendarDateParts(year, month, day)) {
        const candidate = formatIsoDate(year, month, day);

        if (candidate >= referenceDate) {
          return { iso: candidate, invalid: false, monthDay };
        }
      }
    }

    return { iso: null, invalid: true, monthDay };
  }

  // Lookup mode: pick the occurrence closest to referenceDate (preferring current/upcoming within 300 days).
  const refMs = Date.parse(`${referenceDate}T12:00:00Z`);
  let bestIso: string | null = null;
  let bestScore = Infinity;

  for (const year of [refYear - 1, refYear, refYear + 1]) {
    if (!isValidCalendarDateParts(year, month, day)) {
      continue;
    }

    const candidate = formatIsoDate(year, month, day);
    const diffDays = (Date.parse(`${candidate}T12:00:00Z`) - refMs) / 86_400_000;
    const score = diffDays >= -7 ? Math.abs(diffDays) : Math.abs(diffDays) + 60;

    if (score < bestScore) {
      bestScore = score;
      bestIso = candidate;
    }
  }

  return { iso: bestIso, invalid: bestIso === null, monthDay };
}

function overlaps(spans: { start: number; end: number }[], start: number, end: number): boolean {
  return spans.some((span) => start < span.end && end > span.start);
}

export function extractExplicitDates(
  text: string,
  referenceDate: string,
  mode: 'future' | 'lookup' = 'future',
): ExtractedDate[] {
  const results: ExtractedDate[] = [];
  const spans: { start: number; end: number }[] = [];

  const pushSpan = (entry: ExtractedDate) => {
    spans.push({ start: entry.index, end: entry.endIndex });
    results.push(entry);
  };

  // 1. ISO dates: YYYY-MM-DD
  for (const match of text.matchAll(/(?:^|[^\d])(\d{4})-(\d{2})-(\d{2})(?=$|[^\d])/g)) {
    const start = (match.index ?? 0) + match[0].indexOf(match[1]);
    const end = start + match[1].length + 6;

    if (overlaps(spans, start, end)) {
      continue;
    }

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const valid = isValidCalendarDateParts(year, month, day);

    pushSpan({
      iso: valid ? formatIsoDate(year, month, day) : null,
      invalid: !valid,
      hasExplicitYear: true,
      monthDay: `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
      index: start,
      endIndex: end,
      raw: `${match[1]}-${match[2]}-${match[3]}`,
      kind: 'calendar',
    });
  }

  // 2. DMY with explicit year: DD.MM.YYYY or DD/MM/YYYY
  for (const match of text.matchAll(/(?:^|[^\d])(\d{1,2})([./])(\d{1,2})\2(\d{4})(?=$|[^\d])/g)) {
    const raw = `${match[1]}${match[2]}${match[3]}${match[2]}${match[4]}`;
    const start = (match.index ?? 0) + match[0].indexOf(raw);
    const end = start + raw.length;

    if (overlaps(spans, start, end)) {
      continue;
    }

    const day = Number(match[1]);
    const month = Number(match[3]);
    const year = Number(match[4]);
    const valid = isValidCalendarDateParts(year, month, day);

    pushSpan({
      iso: valid ? formatIsoDate(year, month, day) : null,
      invalid: !valid,
      hasExplicitYear: true,
      monthDay: `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
      index: start,
      endIndex: end,
      raw,
      kind: 'calendar',
    });
  }

  // 3. Russian day + month (+ optional year): "31 декабря 2026", "28 декабря", "31 февраля 2020"
  const ruMonthRe =
    /(?:^|[^\p{L}\d])(\d{1,2})\s+([а-яё]+)\.?(?:\s+(\d{4})(?:\s*г\.?)?)?(?=$|[^\p{L}\d])/giu;

  for (const match of text.matchAll(ruMonthRe)) {
    const month = RUSSIAN_MONTHS[match[2].toLowerCase()];

    if (!month) {
      continue;
    }

    const start = (match.index ?? 0) + match[0].indexOf(match[1]);
    const end = (match.index ?? 0) + match[0].length;

    if (overlaps(spans, start, end)) {
      continue;
    }

    const day = Number(match[1]);
    const raw = text.slice(start, end).trim();

    if (match[3]) {
      const year = Number(match[3]);
      const valid = isValidCalendarDateParts(year, month, day);

      pushSpan({
        iso: valid ? formatIsoDate(year, month, day) : null,
        invalid: !valid,
        hasExplicitYear: true,
        monthDay: `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
        index: start,
        endIndex: end,
        raw,
        kind: 'calendar',
      });
    } else {
      const resolved = resolveYearForMonthDay(month, day, referenceDate, mode);

      pushSpan({
        iso: resolved.iso,
        invalid: resolved.invalid,
        hasExplicitYear: false,
        monthDay: resolved.monthDay,
        index: start,
        endIndex: end,
        raw,
        kind: 'calendar',
      });
    }
  }

  // 4. English month + day or day + month (+ optional year)
  const enMonthDayRe =
    /(?:^|[^\p{L}\d])(january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?(?=$|[^\p{L}\d])/giu;

  for (const match of text.matchAll(enMonthDayRe)) {
    const month = ENGLISH_MONTHS[match[1].toLowerCase()];

    if (!month) {
      continue;
    }

    const start = (match.index ?? 0) + match[0].indexOf(match[1]);
    const end = (match.index ?? 0) + match[0].length;

    if (overlaps(spans, start, end)) {
      continue;
    }

    const day = Number(match[2]);
    const raw = text.slice(start, end).trim();

    if (match[3]) {
      const year = Number(match[3]);
      const valid = isValidCalendarDateParts(year, month, day);

      pushSpan({
        iso: valid ? formatIsoDate(year, month, day) : null,
        invalid: !valid,
        hasExplicitYear: true,
        monthDay: `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
        index: start,
        endIndex: end,
        raw,
        kind: 'calendar',
      });
    } else {
      const resolved = resolveYearForMonthDay(month, day, referenceDate, mode);

      pushSpan({
        iso: resolved.iso,
        invalid: resolved.invalid,
        hasExplicitYear: false,
        monthDay: resolved.monthDay,
        index: start,
        endIndex: end,
        raw,
        kind: 'calendar',
      });
    }
  }

  // 5. Short DMY without year: DD.MM or DD/MM (skip currency amounts like $15.50 or 15.50$)
  for (const match of text.matchAll(/(?:^|[^\d$])(\d{1,2})([./])(\d{1,2})(?=$|[^\d.$€£₽])/g)) {
    const raw = `${match[1]}${match[2]}${match[3]}`;
    const start = (match.index ?? 0) + match[0].indexOf(raw);
    const end = start + raw.length;

    if (overlaps(spans, start, end)) {
      continue;
    }

    const day = Number(match[1]);
    const month = Number(match[3]);

    if (day < 1 || day > 31 || month < 1 || month > 12) {
      continue;
    }

    // Avoid matching prices like "цена 15.50" or "price 10.00"
    const before = text.slice(Math.max(0, start - 15), start).toLowerCase();

    if (/(?:цена|стоимость|price|cost|fee|по|за)\s*$/u.test(before)) {
      continue;
    }

    const resolved = resolveYearForMonthDay(month, day, referenceDate, mode);

    pushSpan({
      iso: resolved.iso,
      invalid: resolved.invalid,
      hasExplicitYear: false,
      monthDay: resolved.monthDay,
      index: start,
      endIndex: end,
      raw,
      kind: 'calendar',
    });
  }

  // 6. Relative day words (сегодня / завтра / послезавтра / today / tomorrow)
  const relDayRe =
    /(?:^|[^\p{L}])(послезавтра|завтра|сегодня|day\s+after\s+tomorrow|tomorrow|today)(?=$|[^\p{L}])/giu;

  for (const match of text.matchAll(relDayRe)) {
    const word = match[1].toLowerCase().replace(/\s+/g, ' ');
    const start = (match.index ?? 0) + match[0].indexOf(match[1]);
    const end = start + match[1].length;

    if (overlaps(spans, start, end)) {
      continue;
    }

    const offset =
      word === 'сегодня' || word === 'today' ? 0 : word === 'завтра' || word === 'tomorrow' ? 1 : 2;
    const iso = addDaysToIsoDate(referenceDate, offset);

    pushSpan({
      iso,
      invalid: false,
      hasExplicitYear: true,
      monthDay: iso.slice(5),
      index: start,
      endIndex: end,
      raw: match[1],
      kind: 'relative',
    });
  }

  // 7. Russian weekdays: "в пятницу", "в следующую субботу", "на воскресенье"
  const ruWeekdayRe =
    /(?:^|[^\p{L}])(?:(?:в|во|на)\s+)?(?:(эт[уо]|ближайш\p{L}+|следующ\p{L}+)\s+)?(понедельник|вторник|сред[уа]|четверг|пятниц[уа]|суббот[уа]|воскресень[ея])(?=$|[^\p{L}])/giu;

  for (const match of text.matchAll(ruWeekdayRe)) {
    const targetDow = RUSSIAN_WEEKDAYS[match[2].toLowerCase()];

    if (targetDow === undefined) {
      continue;
    }

    const start = (match.index ?? 0) + (match[0].length - match[0].trimStart().length);
    const end = (match.index ?? 0) + match[0].length;

    if (overlaps(spans, start, end)) {
      continue;
    }

    const refDow = new Date(`${referenceDate}T12:00:00Z`).getUTCDay();
    const delta = (targetDow - refDow + 7) % 7 || 7;
    const iso = addDaysToIsoDate(referenceDate, delta);

    pushSpan({
      iso,
      invalid: false,
      hasExplicitYear: true,
      monthDay: iso.slice(5),
      weekday: targetDow,
      index: start,
      endIndex: end,
      raw: text.slice(start, end).trim(),
      kind: 'relative',
    });
  }

  // 8. English weekdays: "next Sunday", "on Friday"
  const enWeekdayRe =
    /(?:^|[^\p{L}])(?:(?:on|for)\s+)?(?:(this|next)\s+)?(monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?=$|[^\p{L}])/giu;

  for (const match of text.matchAll(enWeekdayRe)) {
    const targetDow = ENGLISH_WEEKDAYS[match[2].toLowerCase()];

    if (targetDow === undefined) {
      continue;
    }

    const start = (match.index ?? 0) + (match[0].length - match[0].trimStart().length);
    const end = (match.index ?? 0) + match[0].length;

    if (overlaps(spans, start, end)) {
      continue;
    }

    const refDow = new Date(`${referenceDate}T12:00:00Z`).getUTCDay();
    const delta = (targetDow - refDow + 7) % 7 || 7;
    const iso = addDaysToIsoDate(referenceDate, delta);

    pushSpan({
      iso,
      invalid: false,
      hasExplicitYear: true,
      monthDay: iso.slice(5),
      weekday: targetDow,
      index: start,
      endIndex: end,
      raw: text.slice(start, end).trim(),
      kind: 'relative',
    });
  }

  results.sort((a, b) => a.index - b.index);

  return results;
}

export function extractCreateDate(
  text: string,
  referenceDate: string,
): { date: string | null; invalid: boolean; kind?: 'calendar' | 'relative'; weekday?: number } {
  const dates = extractExplicitDates(text, referenceDate, 'future');

  if (!dates.length) {
    return { date: null, invalid: false };
  }

  if (dates[0].invalid) {
    return { date: null, invalid: true, kind: dates[0].kind };
  }

  return {
    date: dates[0].iso,
    invalid: false,
    kind: dates[0].kind,
    ...(dates[0].weekday !== undefined ? { weekday: dates[0].weekday } : {}),
  };
}

export function extractSelectorDate(
  text: string,
  referenceDate: string,
  action: string,
): { date: string | null; monthDay: string | null; hasExplicitYear: boolean; invalid: boolean } {
  const dates = extractExplicitDates(text, referenceDate, 'lookup');

  if (!dates.length) {
    return { date: null, monthDay: null, hasExplicitYear: false, invalid: false };
  }

  if (action === 'edit_event') {
    // If there are two dates ("перенеси игру 28 декабря на 30 декабря"), the first is the selector.
    if (dates.length >= 2) {
      const first = dates[0];

      return {
        date: first.iso,
        monthDay: first.monthDay,
        hasExplicitYear: first.hasExplicitYear,
        invalid: first.invalid,
      };
    }

    // With one date in an edit request, check whether it modifies the event's date ("перенеси на 30 декабря",
    // "поменяй дату на 30 декабря") vs selects which event ("игры 28 декабря", "события 28 декабря", "на игре 28 декабря").
    const only = dates[0];
    const before = text.slice(0, only.index).toLowerCase();

    const looksLikeNewDate =
      /(?:перенес\p{L}*|сдвин\p{L}*|поменя\p{L}*\s+дат\p{L}*|измен\p{L}*\s+дат\p{L}*|move(?:\s+\w+){0,2}|reschedule(?:\s+\w+){0,2}|change\s+date(?:\s+to)?)\s+(?:игр\p{L}*\s+|событи\p{L}*\s+|эт\p{L}*\s+)*?(?:на|to|в|во)\s*$/u.test(
        before,
      );

    if (looksLikeNewDate) {
      return { date: null, monthDay: null, hasExplicitYear: false, invalid: false };
    }
  }

  const target = dates[0];

  return {
    date: target.iso,
    monthDay: target.monthDay,
    hasExplicitYear: target.hasExplicitYear,
    invalid: target.invalid,
  };
}

export function extractEditNewDate(
  text: string,
  referenceDate: string,
): { date: string | null; invalid: boolean; kind?: 'calendar' | 'relative'; weekday?: number } {
  const dates = extractExplicitDates(text, referenceDate, 'future');

  if (!dates.length) {
    return { date: null, invalid: false };
  }

  if (dates.length >= 2) {
    const second = dates[1];

    return {
      date: second.iso,
      invalid: second.invalid,
      kind: second.kind,
      ...(second.weekday !== undefined ? { weekday: second.weekday } : {}),
    };
  }

  const only = dates[0];
  const before = text.slice(0, only.index).toLowerCase();

  const looksLikeNewDate =
    /(?:перенес\p{L}*|сдвин\p{L}*|поменя\p{L}*\s+дат\p{L}*|измен\p{L}*\s+дат\p{L}*|дат\p{L}*\s+(?:на|:)|move|reschedule|change\s+date)\s+(?:игр\p{L}*\s+|событи\p{L}*\s+|эт\p{L}*\s+)*?(?:на|to|в|во)?\s*$/u.test(
      before,
    );

  if (!looksLikeNewDate) {
    return { date: null, invalid: false };
  }

  return {
    date: only.iso,
    invalid: only.invalid,
    kind: only.kind,
    ...(only.weekday !== undefined ? { weekday: only.weekday } : {}),
  };
}

function formatClock(hourRaw: string, minuteRaw?: string, meridiem?: string): string | null {
  let hour = Number(hourRaw);
  const minute = minuteRaw !== undefined ? Number(minuteRaw) : 0;

  if (!Number.isInteger(hour) || !Number.isInteger(minute) || minute < 0 || minute > 59) {
    return null;
  }

  if (meridiem) {
    const lower = meridiem.toLowerCase();

    if (hour < 1 || hour > 12) {
      return null;
    }

    if (lower === 'pm' && hour < 12) {
      hour += 12;
    } else if (lower === 'am' && hour === 12) {
      hour = 0;
    }
  } else if (hour < 0 || hour > 23) {
    return null;
  }

  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export function extractExplicitTimeRange(text: string): {
  startTime?: string;
  endTime?: string;
  overnight?: boolean;
} {
  // Pattern 1: "с 19:00 до 23:00", "с 19 до 23", "с 18:30 по 22:00"
  const ruRange = text.match(
    /(?:^|[^\p{L}\d])с\s+(\d{1,2})(?::(\d{2}))?\s+(?:до|по|-|–|—)\s+(\d{1,2})(?::(\d{2}))?(?=$|[^\d:])/iu,
  );

  if (ruRange) {
    const startTime = formatClock(ruRange[1], ruRange[2]);
    const endTime = formatClock(ruRange[3], ruRange[4]);

    if (startTime && endTime) {
      return { startTime, endTime, overnight: endTime <= startTime };
    }
  }

  // Pattern 2: "19:00–23:00", "20:00-23:30", "19:00 — 23:00"
  const colonRange = text.match(
    /(?:^|[^\d:])(\d{1,2}):(\d{2})\s*(?:-|–|—|до|to)\s*(\d{1,2}):(\d{2})(?=$|[^\d:])/iu,
  );

  if (colonRange) {
    const startTime = formatClock(colonRange[1], colonRange[2]);
    const endTime = formatClock(colonRange[3], colonRange[4]);

    if (startTime && endTime) {
      return { startTime, endTime, overnight: endTime <= startTime };
    }
  }

  // Pattern 3: English "from 7 pm to 11 pm" / "from 19:00 to 23:00"
  const enRange = text.match(
    /\bfrom\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s+(?:to|-|–|—)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/iu,
  );

  if (enRange) {
    const startTime = formatClock(enRange[1], enRange[2], enRange[3]);
    const endTime = formatClock(enRange[4], enRange[5], enRange[6]);

    if (startTime && endTime) {
      return { startTime, endTime, overnight: endTime <= startTime };
    }
  }

  // Pattern 4: Single end time ("конец в 23:30", "до 23:30")
  const singleEnd = text.match(
    /(?:конец|окончани\p{L}*|закончи\p{L}*|до|end(?:\s+time)?(?:\s+at)?)\s+(?:в\s+|на\s+)?(\d{1,2}):(\d{2})(?=$|[^\d:])/iu,
  );

  // Pattern 5: Single start time ("начало в 20:00", "сделай начало на 20:00", "в 19:00", "at 18:00")
  const singleStart = text.match(
    /(?:начал\p{L}*(?:\s+в|\s+на)?|старт(?:\s+в|\s+на)?|в|на|at|start(?:\s+at)?)\s+(\d{1,2}):(\d{2})(?=$|[^\d:])/iu,
  );

  const result: { startTime?: string; endTime?: string; overnight?: boolean } = {};

  if (singleStart) {
    const formatted = formatClock(singleStart[1], singleStart[2]);

    if (formatted) {
      result.startTime = formatted;
    }
  }

  if (singleEnd) {
    const formatted = formatClock(singleEnd[1], singleEnd[2]);

    if (formatted && formatted !== result.startTime) {
      result.endTime = formatted;
    }
  }

  if (result.startTime && result.endTime) {
    result.overnight = result.endTime <= result.startTime;
  }

  return result;
}

export function hasRelativeStartPhrase(text: string): boolean {
  return /(?:^|[^\p{L}])(?:через\s+(?:\d+|час|полчаса|минут\p{L}*|пару|несколько)|in\s+(?:an?\s+hour|half\s+an\s+hour|\d+\s*(?:min|mins|minute|minutes|hr|hrs|hour|hours)))(?=$|[^\p{L}\d])/iu.test(
    text,
  );
}

export function detectExplicitCurrency(text: string, candidate?: string): string | null {
  if (
    /(?:^|[^\p{L}])(?:USD|US\$|U\.S\.?\s*\$|доллар\p{L}*\s+сша|американск\p{L}*\s+доллар\p{L}*|амер\.?\s*доллар\p{L}*)(?=$|[^\p{L}])/iu.test(
      text,
    ) ||
    /US\$/i.test(text)
  ) {
    return 'USD';
  }

  if (
    /(?:^|[^\p{L}])(?:CAD|канадск\p{L}*\s+доллар\p{L}*)(?=$|[^\p{L}])/iu.test(text) ||
    /(?:CA|C)\$/i.test(text)
  ) {
    return 'CAD';
  }

  if (/(?:^|[^\p{L}])(?:EUR|евро)(?=$|[^\p{L}])/iu.test(text) || text.includes('€')) {
    return 'EUR';
  }

  if (/(?:^|[^\p{L}])(?:GBP|фунт\p{L}*)(?=$|[^\p{L}])/iu.test(text) || text.includes('£')) {
    return 'GBP';
  }

  if (/(?:^|[^\p{L}])(?:RUB|RUR|рубл\p{L}*)(?=$|[^\p{L}])/iu.test(text) || text.includes('₽')) {
    return 'RUB';
  }

  if (
    candidate &&
    /^[A-Z]{3}$/.test(candidate) &&
    new RegExp(`(?:^|[^\\p{L}])${candidate}(?=$|[^\\p{L}])`, 'iu').test(text)
  ) {
    return candidate;
  }

  return null;
}

export function normalizeCurrencyPatch<T extends { currency?: string }>(
  patch: T,
  request: string,
): T {
  const explicit = detectExplicitCurrency(request, patch.currency);

  if (explicit) {
    return { ...patch, currency: explicit };
  }

  if (patch.currency !== undefined) {
    const copy = { ...patch };

    delete copy.currency;

    return copy;
  }

  return patch;
}

export function extractExplicitPrice(text: string): number | undefined {
  if (/(?:^|[^\p{L}])(?:бесплатн\p{L}*|free)(?=$|[^\p{L}])/iu.test(text)) {
    return 0;
  }

  const patterns: RegExp[] = [
    /(?:цена|цену|стоимость|прайс|вход|билет|price|cost|fee)\s*(?:на\s+|—\s*|:\s*|to\s+)?(?:(?:US|CA|C)?\$|€|£|₽)?\s*(\d+(?:[.,]\d{1,2})?)\s*(?:\$|€|£|₽|CAD|USD|EUR|GBP|RUB|доллар\p{L}*|рубл\p{L}*|евро)?(?=$|[^\d])/iu,
    /(?:(?:US|CA|C)?\$|€|£|₽)\s*(\d+(?:[.,]\d{1,2})?)(?=$|[^\d])/iu,
    /(?:^|[^\d])(\d+(?:[.,]\d{1,2})?)\s*(?:\$|€|£|₽|CAD|USD|EUR|GBP|RUB)(?=$|[^\p{L}\d])/iu,
    /(?:^|[^\p{L}])за\s+(\d+(?:[.,]\d{1,2})?)\s*(?:\$|доллар\p{L}*|cad|usd|eur|€|₽|рубл\p{L}*)(?=$|[^\p{L}\d])/iu,
  ];

  for (const pattern of patterns) {
    const match = text.match(pattern);

    if (match) {
      const value = Number(match[1].replace(',', '.'));

      if (Number.isFinite(value) && value >= 0 && value <= 100000) {
        return value;
      }
    }
  }

  return undefined;
}

export function extractExplicitCapacity(text: string): {
  min?: number;
  max?: number;
  invalid?: boolean;
} {
  const result: { min?: number; max?: number; invalid?: boolean } = {};

  const minMatch = text.match(/(?:^|[^\p{L}])(?:минимум|мин\.?|min\.?)\s*(?:на\s+|:\s*)?(-?\d+)/iu);

  if (minMatch) {
    const parsed = Number(minMatch[1]);

    if (parsed < 1) {
      result.invalid = true;
    } else {
      result.min = parsed;
    }
  }

  const maxMatch = text.match(
    /(?:^|[^\p{L}])(?:максимум|макс\.?|max\.?)\s*(?:на\s+|:\s*)?(-?\d+)/iu,
  );

  if (maxMatch) {
    const parsed = Number(maxMatch[1]);

    if (parsed < 1) {
      result.invalid = true;
    } else {
      result.max = parsed;
    }
  }

  // Catch negative player counts like "на -5 человек"
  if (/(?:^|[^\p{L}\d])-\d+\s*(?:человек|игрок|участник|people|players)/iu.test(text)) {
    result.invalid = true;
  }

  return result;
}

const TITLE_BOUNDARY_RE =
  /(?:\s+(?:на|в|во)\s+(?:\d{1,2}\s+[а-яё]+|\d{1,2}[./]\d{1,2}|\d{4}-\d{2}-\d{2}|сегодня|завтра|послезавтра|(?:эт[уо]|ближайш\p{L}+|следующ\p{L}+)\s+(?:понедельник|вторник|сред[уа]|четверг|пятниц[уа]|суббот[уа]|воскресень[ея])|понедельник|вторник|сред[уа]|четверг|пятниц[уа]|суббот[уа]|воскресень[ея])|\s+с\s+\d{1,2}(?::\d{2})?\s+(?:до|по|-|–|—)|,\s*(?:площадка|адрес|локация|минимум|максимум|цена|стоимость)|(?:^|\s)(?:площадка|адрес|локация|минимум|максимум|цена|стоимость)(?=$|[^\p{L}]))/iu;

export function extractExplicitEventTitle(
  text: string,
  venueNames: readonly string[] = [],
): string | undefined {
  // Explicit quoted title anywhere after create verb: Создай игру «Название» / "Название"
  const quoted = text.match(
    /(?:созда(?:й|ть)|откро(?:й|ть)|сдела(?:й|ть))\s+(?:нов(?:ую|ое)\s+)?(?:игр[уы]|событи[ея]|вечер|встреч[уы])\s*[«"„]([^»"“]{2,120})[»"“]/iu,
  );

  if (quoted) {
    const candidate = quoted[1].trim();

    if (candidate && text.includes(candidate)) {
      return candidate;
    }
  }

  const createPrefix = text.match(
    /^(?:(?:пожалуйста|пж)[,\s]+)?(?:созда(?:й|ть)|откро(?:й|ть)|сдела(?:й|ть))\s+(?:нов(?:ую|ое)\s+)?(?:игр[уы]|событи[ея]|вечер|встреч[уы]|инвент|ивент)\s+(.+)$/iu,
  );

  if (!createPrefix) {
    return undefined;
  }

  const afterVerb = createPrefix[1];
  const boundaryMatch = afterVerb.match(TITLE_BOUNDARY_RE);

  if (!boundaryMatch || boundaryMatch.index === undefined || boundaryMatch.index === 0) {
    return undefined;
  }

  const rawTitle = afterVerb
    .slice(0, boundaryMatch.index)
    .replace(/^[,:\s-]+|[,:\s-]+$/g, '')
    .trim();

  if (rawTitle.length < 2 || rawTitle.length > 120) {
    return undefined;
  }

  // Skip if it starts with a preposition introducing venue/date/time/price ("в 50 High Park", "на завтра", "по цене", "в пятницу")
  if (/^(?:на|в|во|по|с|за|для|от|до|у)\s+/iu.test(rawTitle)) {
    return undefined;
  }

  // Skip if it matches a known venue name/alias
  const lowerTitle = rawTitle.toLocaleLowerCase('ru-RU');

  if (
    venueNames.some((name) => {
      const lowerVenue = name.trim().toLocaleLowerCase('ru-RU');

      return (
        lowerVenue.length > 0 &&
        (lowerVenue === lowerTitle ||
          lowerTitle.includes(lowerVenue) ||
          lowerVenue.includes(lowerTitle))
      );
    })
  ) {
    return undefined;
  }

  // Ensure exact substring match so exactText validation always passes
  return text.includes(rawTitle) ? rawTitle : undefined;
}

export interface TargetableEvent {
  id: number;
  venue: string | null;
  starts_at: Date | null;
  ends_at: Date | null;
  description: string;
  cancelled?: boolean;
  registration_deleted?: boolean;
}

export interface TargetableVenue {
  id: number;
  name: string;
  address: string;
  aliases: string[];
}

export function matchVenueFromText<T extends TargetableVenue>(
  text: string,
  venues: readonly T[],
): T[] {
  const normalized = text.toLocaleLowerCase('ru-RU');
  const exactMatches: T[] = [];

  for (const venue of venues) {
    const tokens = [venue.name, venue.address, ...venue.aliases]
      .map((token) => token.trim().toLocaleLowerCase('ru-RU'))
      .filter((token) => token.length >= 3);

    if (tokens.some((token) => normalized.includes(token))) {
      exactMatches.push(venue);
    }
  }

  if (exactMatches.length > 0) {
    return exactMatches;
  }

  // Street-name fallback without building number (e.g. "High Park Ave" matching "50 High Park Ave")
  const streetMatches: T[] = [];

  for (const venue of venues) {
    const stripped = venue.name
      .replace(/^\d+\s+/, '')
      .trim()
      .toLocaleLowerCase('ru-RU');

    if (stripped.length >= 5 && normalized.includes(stripped)) {
      streetMatches.push(venue);
    }
  }

  return streetMatches;
}

function eventTorontoDate(event: TargetableEvent): string | null {
  return event.starts_at ? torontoDate(event.starts_at) : null;
}

function isEventActive(event: TargetableEvent): boolean {
  return !event.cancelled && !event.registration_deleted && !isEventEnded(event);
}

function formatEventChoiceList(events: readonly TargetableEvent[]): string {
  return events
    .slice(0, 6)
    .map((event) => `• ${eventLabel(event, false)}`)
    .join('\n');
}

function formatRussianCalendarDate(isoDate: string): string {
  const value = new Date(`${isoDate}T12:00:00Z`);

  return value
    .toLocaleDateString('ru-RU', {
      timeZone: 'UTC',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    })
    .replace(/\s*г\.?$/u, '');
}

export type EventTargetResolution<T extends TargetableEvent> =
  | { status: 'resolved'; eventRef: string; event: T }
  | { status: 'not_found'; message: string }
  | { status: 'ambiguous'; message: string }
  | { status: 'unspecified' };

export function resolveNlEventTarget<T extends TargetableEvent>(input: {
  action: string;
  request: string;
  candidates: readonly T[];
  venues?: readonly TargetableVenue[];
  repliedEventRef: string | null;
  contextEventRef: string | null;
  modelEventRef: string | null;
  referenceDate: string;
  preferActive?: boolean;
}): EventTargetResolution<T> {
  const {
    action,
    request,
    candidates,
    venues = [],
    repliedEventRef,
    contextEventRef,
    modelEventRef,
    referenceDate,
    preferActive = true,
  } = input;

  const refFor = (event: T): string => `E${candidates.findIndex((row) => row.id === event.id) + 1}`;

  const byRef = (ref: string | null): T | undefined => {
    if (!ref || !/^E[1-9]\d{0,2}$/.test(ref)) {
      return undefined;
    }

    return candidates[Number(ref.slice(1)) - 1];
  };

  const activeUpcoming = candidates.filter(isEventActive);

  const upcomingListText = activeUpcoming.length
    ? `\n\nБлижайшие игры:\n${formatEventChoiceList(activeUpcoming)}`
    : '\n\nАктивных предстоящих игр сейчас нет.';

  // 1. Explicit numeric event ID in request ("#12", "ID события: 12")
  const explicitId = parseEventIdFromMessageText(request);

  if (explicitId !== null) {
    const found = candidates.find((row) => row.id === explicitId);

    if (found) {
      return { status: 'resolved', eventRef: refFor(found), event: found };
    }

    return {
      status: 'not_found',
      message: `Событие #${explicitId} не найдено.${upcomingListText}`,
    };
  }

  // 2. Explicit date in request ("28 декабря", "31 декабря 2026", "28.12")
  const selectorDate = extractSelectorDate(request, referenceDate, action);

  if (selectorDate.invalid) {
    return {
      status: 'not_found',
      message: 'Указана некорректная дата. Проверьте день и месяц и повторите запрос.',
    };
  }

  const matchedVenues = matchVenueFromText(request, venues);

  const filterByVenue = (pool: readonly T[]): T[] => {
    if (!matchedVenues.length) {
      return [...pool];
    }

    const venueNames = new Set(
      matchedVenues.map((venue) => venue.name.trim().toLocaleLowerCase('ru-RU')),
    );

    const narrowed = pool.filter(
      (event) => event.venue && venueNames.has(event.venue.trim().toLocaleLowerCase('ru-RU')),
    );

    return narrowed.length > 0 ? narrowed : [...pool];
  };

  if (selectorDate.date) {
    const matchesDate = (event: T): boolean => {
      const localDate = eventTorontoDate(event);

      if (!localDate) {
        return false;
      }

      if (selectorDate.hasExplicitYear) {
        return localDate === selectorDate.date;
      }

      return (
        localDate === selectorDate.date ||
        (selectorDate.monthDay !== null && localDate.slice(5) === selectorDate.monthDay)
      );
    };

    const allOnDate = candidates.filter(matchesDate);
    const activeOnDate = allOnDate.filter(isEventActive);

    const pool = preferActive
      ? activeOnDate.length > 0
        ? activeOnDate
        : []
      : activeOnDate.length > 0
        ? activeOnDate
        : allOnDate;
    const narrowed = filterByVenue(pool);

    if (narrowed.length === 1) {
      return { status: 'resolved', eventRef: refFor(narrowed[0]), event: narrowed[0] };
    }

    if (narrowed.length > 1) {
      return {
        status: 'ambiguous',
        message: `На ${formatRussianCalendarDate(selectorDate.date)} найдено несколько игр. Уточните площадку или ответьте на нужную карточку:\n${formatEventChoiceList(narrowed)}`,
      };
    }

    // Explicit date matched 0 events -> NEVER silently fall back to contextEventRef or nearest event!
    return {
      status: 'not_found',
      message: `На ${formatRussianCalendarDate(selectorDate.date)} ${preferActive ? 'активных ' : ''}игр не найдено.${upcomingListText}`,
    };
  }

  // 3. Replied event card/post takes precedence when no conflicting explicit date was given.
  const replied = byRef(repliedEventRef);

  if (replied) {
    return { status: 'resolved', eventRef: refFor(replied), event: replied };
  }

  // 4. Explicit venue mention without date
  if (matchedVenues.length > 0) {
    const venueNames = new Set(
      matchedVenues.map((venue) => venue.name.trim().toLocaleLowerCase('ru-RU')),
    );

    const venueActive = activeUpcoming.filter(
      (event) => event.venue && venueNames.has(event.venue.trim().toLocaleLowerCase('ru-RU')),
    );

    if (venueActive.length === 1) {
      return { status: 'resolved', eventRef: refFor(venueActive[0]), event: venueActive[0] };
    }

    if (venueActive.length > 1) {
      return {
        status: 'ambiguous',
        message: `На этой площадке несколько предстоящих игр. Укажите дату или ответьте на нужную карточку:\n${formatEventChoiceList(venueActive)}`,
      };
    }
  }

  // 5. Active panel context (e.g. "отмени игру" / "кто вышел оттуда?" right after viewing an event card)
  const contextEvent = byRef(contextEventRef);

  if (contextEvent) {
    // Respect model selection ONLY if it equals contextEvent or no explicit disambiguation is needed
    return { status: 'resolved', eventRef: refFor(contextEvent), event: contextEvent };
  }

  // 6. No explicit date, no reply, no venue match, no panel context:
  // If multiple active upcoming events exist, NEVER silently default to the nearest event!
  if (activeUpcoming.length > 1) {
    return {
      status: 'ambiguous',
      message: `У вас несколько предстоящих игр. Укажите дату и площадку или ответьте на карточку нужной игры:${upcomingListText}`,
    };
  }

  const modelSelected = byRef(modelEventRef);

  if (modelSelected) {
    return { status: 'resolved', eventRef: refFor(modelSelected), event: modelSelected };
  }

  if (activeUpcoming.length === 1) {
    return { status: 'resolved', eventRef: refFor(activeUpcoming[0]), event: activeUpcoming[0] };
  }

  return { status: 'unspecified' };
}

export function isNextEventFollowUp(text: string): boolean {
  const cleaned = text
    .toLocaleLowerCase('ru-RU')
    .replace(/[?!.…]+$/u, '')
    .replace(/\s+/g, ' ')
    .trim();

  return (
    /^(?:а\s+)?(?:на\s+)?следующ(?:ую|ей|ая)(?:\s+игр[уые]?)?$/u.test(cleaned) ||
    /^(?:а\s+)?(?:the\s+)?next(?:\s+(?:one|game))?$/u.test(cleaned)
  );
}

function eventStartMs(event: TargetableEvent): number {
  return event.starts_at?.getTime() ?? Number.POSITIVE_INFINITY;
}

export function resolveNextUpcomingEvent<T extends TargetableEvent>(
  events: readonly T[],
  previousId: number | null,
  visitedIds: ReadonlySet<number> = previousId === null ? new Set() : new Set([previousId]),
): { status: 'resolved'; event: T } | { status: 'none' } | { status: 'ambiguous' } {
  const upcoming = events
    .filter(isEventActive)
    .slice()
    .sort((left, right) => eventStartMs(left) - eventStartMs(right) || left.id - right.id);

  if (previousId === null) {
    if (upcoming.length === 1) {
      return { status: 'resolved', event: upcoming[0] };
    }

    if (upcoming.length > 1) {
      return { status: 'ambiguous' };
    }

    return { status: 'none' };
  }

  const current = upcoming.find((event) => event.id === previousId);

  if (!current) {
    if (upcoming.length === 1) {
      return { status: 'resolved', event: upcoming[0] };
    }

    if (upcoming.length > 1) {
      return { status: 'ambiguous' };
    }

    return { status: 'none' };
  }

  const seen = new Set(visitedIds);

  seen.add(previousId);

  const remaining = upcoming.filter(
    (event) => !seen.has(event.id) && eventStartMs(event) >= eventStartMs(current),
  );

  if (!remaining.length) {
    return { status: 'none' };
  }

  const nextStart = eventStartMs(remaining[0]);
  const tied = remaining.filter((event) => eventStartMs(event) === nextStart);

  if (tied.length > 1) {
    return { status: 'ambiguous' };
  }

  return { status: 'resolved', event: tied[0] };
}

const CANCEL_EXCLUDED_WORDS =
  /(?:^|[^\p{L}])(?:запис[ьи]|брон[ьи]|гост[ьяей]|участник|игрок|ник(?=$|[^\p{L}])|никнейм|черновик|уведомлен|анонс|закреп|админ|чат|площадк)/iu;

export function matchDirectCancelRequest(
  rawText: string,
  hasRepliedEvent: boolean,
): { matched: boolean; explicitEventId: number | null } {
  const cleaned = rawText
    .replace(/@[a-z0-9_]{3,}/giu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned || CANCEL_EXCLUDED_WORDS.test(cleaned)) {
    return { matched: false, explicitEventId: null };
  }

  // Match "отмени игру", "отмени игру #12", "отмени игру 28 декабря", "отмени игру на 31.12.2026", "удали событие 28 декабря"
  const explicitTarget = cleaned.match(
    /^(?:(?:пожалуйста|пж|pls|please)[,\s]+)?(?:отмен(?:и|ить|ите)|удал(?:и|ить|ите)|аннулир(?:уй|овать)|cancel|delete)\s+(?:(?:эт(?:о|у)|данн(?:ое|ую))\s+)?(?:событи[ея]|игр[уы]|встреч[уы]|мероприяти[ея]|event|game)(?:\s+(.+))?[!.\s]*$/iu,
  );

  if (explicitTarget) {
    const tail = (explicitTarget[1] ?? '').trim();

    if (!tail) {
      return { matched: true, explicitEventId: null };
    }

    const idOnly = tail.match(
      /^(?:(?:id\s*[:#]?|[#№])\s*)?([1-9]\d{0,9})(?:\s+(?:пожалуйста|пж|pls|please))?[!.\s]*$/iu,
    );

    if (idOnly) {
      const parsed = Number(idOnly[1]);

      return {
        matched: true,
        explicitEventId: Number.isSafeInteger(parsed) ? parsed : null,
      };
    }

    // Allow date/venue tail (e.g. "28 декабря", "на 28 декабря", "31 декабря 2026 на 50 High Park Ave")
    // Reject if it contains another command verb or unrelated sentence.
    if (tail.length <= 120 && !/[?:]/.test(tail)) {
      const explicitId = parseEventIdFromMessageText(tail);

      return { matched: true, explicitEventId: explicitId };
    }
  }

  if (hasRepliedEvent) {
    const shortReply = cleaned.match(
      /^(?:(?:пожалуйста|пж|pls|please)[,\s]+)?(?:отмен(?:и|ить|ите)|удал(?:и|ить|ите)|cancel|delete)(?:\s+(?:эт[оу]|его|е[её]|this|it))?(?:\s+(?:пожалуйста|пж|pls|please))?[!.\s]*$/iu,
    );

    if (shortReply) {
      return { matched: true, explicitEventId: null };
    }
  }

  return { matched: false, explicitEventId: null };
}

export function matchDirectRosterQuery(rawText: string): { matched: boolean } {
  const cleaned = rawText
    .replace(/@[a-z0-9_]{3,}/giu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) {
    return { matched: false };
  }

  // Exclude history / cancellations queries ("кто вышел?", "кто отменил?", "история")
  if (/(?:вышел|вышл|отмен|уш[её]л|ушли|истори)/iu.test(cleaned)) {
    return { matched: false };
  }

  // Exclude summary/count queries ("сколько мест", "сколько записалось")
  if (/^(?:(?:и|а|ну|теперь)\s+)?(?:сколько|how\s+many)/iu.test(cleaned)) {
    return { matched: false };
  }

  const rosterRe =
    /^(?:(?:и|а|ну|теперь|потом|ещ[её]|также|пожалуйста|пж)[,\s]+)*(?:(?:покажи|выведи|дай|скажи|подскажи|скинь|пришли|show|list)\s+)?(?:(?:новый|текущий|актуальный|обновл[её]нный|свежий|полный|итоговый|current|updated|new)\s+)?(?:кто\s+(?:записан\p{L}*|записал\p{L}*|ид[её]т|прид[её]т|участву\p{L}*|в\s+списке|в\s+составе)|список\s+(?:игроков|участников|записанных|записавшихся)|состав(?:\s+(?:игр[ыу]|события|участников|игроков|на\s+.*)|$|[?!.\s]*$)|участники\s+(?:игр[ыу]|события|на\s+)|who(?:'s|\s+is|\s+are)\s+(?:registered|signed\s+up|going|attending)|roster\b)/iu;

  return { matched: rosterRe.test(cleaned) };
}

export interface DirectRosterMutationMatch {
  matched: boolean;
  kind?: 'manual_add' | 'manual_remove';
  name?: string;
  guests?: number;
}

const ROSTER_EXCLUDED_OBJECTS =
  /^(?:площадк\p{L}*|админ\p{L}*|организац\p{L}*|чат\p{L}*|тем\p{L}*|событи\p{L}*|игр\p{L}*|встреч\p{L}*|ник(?=$|[^\p{L}])|никнейм\p{L}*|меня|себя|моего\s+гостя|гостя|своего\s+гостя|уведомлен\p{L}*|закреп\p{L}*)/iu;

export const MAX_GUESTS_PER_ACTION = 50;

const RUSSIAN_GUEST_WORDS: Record<string, number> = {
  один: 1,
  одного: 1,
  одним: 1,
  одной: 1,
  одну: 1,
  два: 2,
  двух: 2,
  двумя: 2,
  три: 3,
  трёх: 3,
  трех: 3,
  тремя: 3,
  четыре: 4,
  четырёх: 4,
  четырех: 4,
  четырьмя: 4,
  пять: 5,
  пяти: 5,
  пятью: 5,
  шесть: 6,
  шести: 6,
  шестью: 6,
  семь: 7,
  семи: 7,
  семью: 7,
  восемь: 8,
  восьми: 8,
  восемью: 8,
  девять: 9,
  девяти: 9,
  девятью: 9,
  десять: 10,
  десяти: 10,
  десятью: 10,
  одиннадцать: 11,
  одиннадцати: 11,
  двенадцать: 12,
  двенадцати: 12,
  тринадцать: 13,
  тринадцати: 13,
  четырнадцать: 14,
  четырнадцати: 14,
  пятнадцать: 15,
  пятнадцати: 15,
  шестнадцать: 16,
  шестнадцати: 16,
  семнадцать: 17,
  семнадцати: 17,
  восемнадцать: 18,
  восемнадцати: 18,
  девятнадцать: 19,
  девятнадцати: 19,
  двадцать: 20,
  двадцати: 20,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};

function parseGuestCountToken(token: string): number | null {
  const lower = token.trim().toLowerCase();

  if (/^\d{1,2}$/.test(lower)) {
    const parsed = Number(lower);

    return Number.isInteger(parsed) ? parsed : null;
  }

  return RUSSIAN_GUEST_WORDS[lower] ?? null;
}

export function parseSelfGuestCount(raw: string): number | undefined {
  const text = raw.trim();

  if (!text) {
    return undefined;
  }

  const plusMatch = text.match(
    /(?:^|[\s(])(?:\+|плюс\s+)(\d{1,2}|[а-яёa-z]+)(?:\s+(?:мо(?:й|его|их)|сво(?:й|его|их))?\s*(?:гост(?:ь|я|ей|ем|ями)|друз(?:ей|ья)|guests?))?(?=$|[\s).,!?])/iu,
  );

  if (plusMatch) {
    const count = parseGuestCountToken(plusMatch[1]);

    if (count !== null && count >= 1 && count <= MAX_GUESTS_PER_ACTION) {
      return count;
    }
  }

  const countBeforeGuest = text.match(
    /(?:^|\s)(\d{1,2}|[а-яёa-z]+)\s+(?:(?:мо(?:й|его|их|им)|сво(?:й|его|их|им)|my|own)\s+)?(?:гост(?:ь|я|ей|ем|ями)|друз(?:ей|ья|ьями)|guests?|friends?)(?=$|[\s.,!?])/iu,
  );

  if (countBeforeGuest) {
    const count = parseGuestCountToken(countBeforeGuest[1]);

    if (count !== null && count >= 1 && count <= MAX_GUESTS_PER_ACTION) {
      return count;
    }
  }

  const possessiveBeforeCount = text.match(
    /(?:мо(?:й|его|их|им)|сво(?:й|его|их|им)|my|own)\s+(\d{1,2}|[а-яёa-z]+)\s+(?:гост(?:ь|я|ей|ем|ями)|друз(?:ей|ья|ьями)|guests?|friends?)(?=$|[\s.,!?])/iu,
  );

  if (possessiveBeforeCount) {
    const count = parseGuestCountToken(possessiveBeforeCount[1]);

    if (count !== null && count >= 1 && count <= MAX_GUESTS_PER_ACTION) {
      return count;
    }
  }

  return undefined;
}

const SELF_GUEST_HOST_WORDS =
  /^(?:мо(?:й|его|ему|им|их)|сво(?:й|его|ему|им|их)|последн(?:ий|его|их)|меня|себя|my|own|last)$/iu;

export function parseRemoveGuestsTarget(raw: string): { name: string; guests: number } | null {
  const trimmed = raw
    .trim()
    .replace(/[.,!?]+$/, '')
    .trim();

  if (!trimmed) {
    return null;
  }

  // 1. "2 гостей Алины", "одного гостя Алины", "2 гостей у Алины", "1 гостя от Максима"
  const countBeforeHost = trimmed.match(
    /^(\d{1,2}|[а-яё]+)\s+гост(?:я|ей|ь)\s+(?:(?:у|от)\s+)?(.+)$/iu,
  );

  if (countBeforeHost) {
    const count = parseGuestCountToken(countBeforeHost[1]);
    const host = countBeforeHost[2].trim();

    if (
      count !== null &&
      count >= 1 &&
      count <= MAX_GUESTS_PER_ACTION &&
      host &&
      host.length <= 100 &&
      !SELF_GUEST_HOST_WORDS.test(host) &&
      !ROSTER_EXCLUDED_OBJECTS.test(host)
    ) {
      return { name: host, guests: count };
    }
  }

  // 2. "у Алины 2 гостей", "у Максима одного гостя", "от Алины 2 гостей"
  const hostBeforeCount = trimmed.match(
    /^(?:у|от)\s+(.+?)\s+(\d{1,2}|[а-яё]+)\s+гост(?:я|ей|ь)$/iu,
  );

  if (hostBeforeCount) {
    const host = hostBeforeCount[1].trim();
    const count = parseGuestCountToken(hostBeforeCount[2]);

    if (
      count !== null &&
      count >= 1 &&
      count <= MAX_GUESTS_PER_ACTION &&
      host &&
      host.length <= 100 &&
      !SELF_GUEST_HOST_WORDS.test(host) &&
      !ROSTER_EXCLUDED_OBJECTS.test(host)
    ) {
      return { name: host, guests: count };
    }
  }

  // 3. Singular without numeral: "гостя Алины", "гостя у Алины", "у Алины гостя"
  const singleBeforeHost = trimmed.match(/^гост(?:я|ь)\s+(?:(?:у|от)\s+)?(.+)$/iu);

  if (singleBeforeHost) {
    const host = singleBeforeHost[1].trim();

    if (
      host &&
      host.length <= 100 &&
      !SELF_GUEST_HOST_WORDS.test(host) &&
      !ROSTER_EXCLUDED_OBJECTS.test(host)
    ) {
      return { name: host, guests: 1 };
    }
  }

  const singleAfterHost = trimmed.match(/^(?:у|от)\s+(.+?)\s+гост(?:я|ь)$/iu);

  if (singleAfterHost) {
    const host = singleAfterHost[1].trim();

    if (
      host &&
      host.length <= 100 &&
      !SELF_GUEST_HOST_WORDS.test(host) &&
      !ROSTER_EXCLUDED_OBJECTS.test(host)
    ) {
      return { name: host, guests: 1 };
    }
  }

  // 4. English: "2 guests of Alina", "1 guest from George", "Alina's 2 guests"
  const enOf = trimmed.match(/^(\d{1,2})\s+guests?\s+(?:of|from)\s+(.+)$/iu);

  if (enOf) {
    const count = Number(enOf[1]);
    const host = enOf[2].trim();

    if (
      Number.isInteger(count) &&
      count >= 1 &&
      count <= 10 &&
      host &&
      host.length <= 100 &&
      !SELF_GUEST_HOST_WORDS.test(host)
    ) {
      return { name: host, guests: count };
    }
  }

  const enPossessive = trimmed.match(/^(.+?)'s\s+(\d{1,2})\s+guests?$/iu);

  if (enPossessive) {
    const host = enPossessive[1].trim();
    const count = Number(enPossessive[2]);

    if (
      Number.isInteger(count) &&
      count >= 1 &&
      count <= 10 &&
      host &&
      host.length <= 100 &&
      !SELF_GUEST_HOST_WORDS.test(host)
    ) {
      return { name: host, guests: count };
    }
  }

  return null;
}

export function matchDirectRosterMutation(rawText: string): DirectRosterMutationMatch {
  const cleaned = rawText
    .replace(/@[a-z0-9_]{3,}/giu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) {
    return { matched: false };
  }

  // Add: "Добавь Тест Игрок +1 на игру 28 декабря", "Добавь Алину и 5 ее гостей", "Добавь Vesper"
  const addMatch = cleaned.match(
    /^(?:(?:пожалуйста|пж|теперь|и|а)[,\s]+)*(?:добав(?:ь|ить|ьте)|запиш(?:и|ите)|записать|внес(?:и|ти|ите))\s+(?:(?:игрока|участника)\s+)?(.+?)(?:\s+(?:на|в)\s+(?:(?:эт[уо]\s+)?(?:игр[уы]|событи[ея]|вечер|встреч[уы])(?:\s+.*)?))?[!.\s]*$/iu,
  );

  if (addMatch) {
    const rawTarget = addMatch[1].trim();

    if (!rawTarget || ROSTER_EXCLUDED_OBJECTS.test(rawTarget)) {
      return { matched: false };
    }

    const parsed = parseNameAndGuests(rawTarget);

    if (!parsed.name || ROSTER_EXCLUDED_OBJECTS.test(parsed.name)) {
      return { matched: false };
    }

    const normalizedName = normalizeRussianNameToNominative(parsed.name);

    return {
      matched: true,
      kind: 'manual_add',
      name: normalizedName,
      ...(parsed.guests ? { guests: parsed.guests } : {}),
    };
  }

  // Remove: "Убери Анна с игры 28 декабря", "Удали джорджа", "Удали 2 гостей Алины с игры 28 декабря"
  const removeMatch = cleaned.match(
    /^(?:(?:пожалуйста|пж|теперь|и|а)[,\s]+)*(?:убер(?:и|ите)|убрать|удал(?:и|ить|ите)|исключ(?:и|ить|ите)|вычеркн(?:и|уть|ите)|remove|delete)\s+(?:(?:игрока|участника)\s+)?(.+?)(?:\s+(?:с|со|из|на|from)\s+(?:(?:эт(?:ой|ого|у)|the|this)\s+)?(?:игр[ыуе]|событи[яеи]|вечер[ае]?|встреч[ие]|game|event)(?:\s+.*)?|\s+(?:на\s+)?\d{1,2}\s+(?:январ\p{L}*|феврал\p{L}*|март\p{L}*|апрел\p{L}*|ма[яй]|июн\p{L}*|июл\p{L}*|август\p{L}*|сентябр\p{L}*|октябр\p{L}*|ноябр\p{L}*|декабр\p{L}*)(?:\s+\d{4})?)?[!.\s]*$/iu,
  );

  if (removeMatch) {
    const rawTarget = removeMatch[1].trim();

    if (!rawTarget) {
      return { matched: false };
    }

    // Check partial guest removal ("2 гостей Алины", "одного гостя Максима", "гостя Алины") before generic exclusions.
    const partialGuests = parseRemoveGuestsTarget(rawTarget);

    if (partialGuests) {
      return {
        matched: true,
        kind: 'manual_remove',
        name: normalizeRussianNameToNominative(partialGuests.name),
        guests: partialGuests.guests,
      };
    }

    if (ROSTER_EXCLUDED_OBJECTS.test(rawTarget)) {
      return { matched: false };
    }

    const name = rawTarget.replace(/[.,!?]+$/, '').trim();

    if (!name || name.length > 100 || ROSTER_EXCLUDED_OBJECTS.test(name)) {
      return { matched: false };
    }

    return { matched: true, kind: 'manual_remove', name };
  }

  return { matched: false };
}

export function matchDirectSelfAttendance(rawText: string): {
  matched: boolean;
  kind?: 'register' | 'unregister' | 'add_guest' | 'remove_guest';
} {
  const cleaned = rawText
    .replace(/@[a-z0-9_]{3,}/giu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) {
    return { matched: false };
  }

  const tailRe =
    '(?:\\s+(?:на|в|с|со|из)\\s+(?:(?:эт(?:у|о|ой|ого)\\s+)?(?:игр[уы]|событи[ея]|вечер\\p{L}*|встреч[уи])(?:\\s+.*)?))?[!.\s]*$';

  // Reject combined multi-op phrases like "запиши меня и гостя" / "добавь меня +1"
  if (/(?:\+\s*\d|и\s+(?:ещ[её]\s+)?(?:моего\s+|своего\s+)?гост|с\s+гост)/iu.test(cleaned)) {
    return { matched: false };
  }

  if (
    new RegExp(
      `^(?:(?:пожалуйста|пж|теперь)[,\\s]+)*(?:добав(?:ь|ьте)|запиш(?:и|ите)|внеси(?:те)?)\\s+(?:меня|себя)${tailRe}`,
      'iu',
    ).test(cleaned)
  ) {
    return { matched: true, kind: 'register' };
  }

  if (
    new RegExp(
      `^(?:(?:пожалуйста|пж|теперь)[,\\s]+)*(?:(?:отмен(?:и|ите)|убер(?:и|ите)|удал(?:и|ите))\\s+(?:мою\\s+запись|свою\\s+запись|меня|себя)|выпиш(?:и|ите)\\s+(?:меня|себя))${tailRe}`,
      'iu',
    ).test(cleaned)
  ) {
    return { matched: true, kind: 'unregister' };
  }

  if (
    new RegExp(
      `^(?:(?:пожалуйста|пж|теперь)[,\\s]+)*(?:добав(?:ь|ьте)|запиш(?:и|ите))\\s+(?:(?:мне|моего|своего)\\s+)?(?:гостя|\\+\\s*1)${tailRe}`,
      'iu',
    ).test(cleaned)
  ) {
    return { matched: true, kind: 'add_guest' };
  }

  if (
    new RegExp(
      `^(?:(?:пожалуйста|пж|теперь)[,\\s]+)*(?:убер(?:и|ите)|удал(?:и|ите))\\s+(?:(?:моего|своего|последнего)\\s+)?гостя${tailRe}`,
      'iu',
    ).test(cleaned)
  ) {
    return { matched: true, kind: 'remove_guest' };
  }

  return { matched: false };
}

export function parseNameAndGuests(raw: string): { name: string; guests?: number } {
  const trimmed = raw
    .trim()
    .replace(/[.,!?]+$/, '')
    .trim();

  // 1. Trailing "+1", "+2", "(+1)", "+ 5 гостей", "плюс 5 гостей"
  const plusMatch = trimmed.match(
    /^(.+?)\s*(?:\(\s*\+\s*(\d{1,2})\s*\)|(?:\+|плюс)\s*(\d{1,2}|[а-яё]+)(?:\s+(?:е[её]|его|их|своих)?\s*гост(?:ь|я|ей|ем|ями))?)$/iu,
  );

  if (plusMatch) {
    const baseName = plusMatch[1].trim();
    const guestCount = parseGuestCountToken(plusMatch[2] ?? plusMatch[3]);

    if (baseName && guestCount !== null && guestCount >= 1 && guestCount <= MAX_GUESTS_PER_ACTION) {
      return { name: baseName, guests: guestCount };
    }
  }

  // 2. Natural Russian phrases: "Алину и 5 ее гостей", "Алину и 5 её гостей", "Ивана и 3 его гостя", "Алину с 5 гостями", "Алину и двух гостей"
  const ruNaturalMatch = trimmed.match(
    /^(.+?)\s+(?:и|с|со)\s+(?:(?:е[её]|его|их|своих|своим[и]?)\s+)?(\d{1,2}|[а-яё]+)\s+(?:(?:е[её]|его|их|своих|своим[и]?)\s+)?гост(?:ь|я|ей|ем|ями)$/iu,
  );

  if (ruNaturalMatch) {
    const baseName = ruNaturalMatch[1].trim();
    const guestCount = parseGuestCountToken(ruNaturalMatch[2]);

    if (baseName && guestCount !== null && guestCount >= 1 && guestCount <= MAX_GUESTS_PER_ACTION) {
      return { name: baseName, guests: guestCount };
    }
  }

  // 3. Singular Russian guest without numeral: "Алину и ее гостя", "Алину с гостем"
  const ruSingleGuest = trimmed.match(
    /^(.+?)\s+(?:и|с|со)\s+(?:(?:е[её]|его|сво(?:его|им))\s+)?гост(?:я|ем)$/iu,
  );

  if (ruSingleGuest) {
    const baseName = ruSingleGuest[1].trim();

    if (baseName) {
      return { name: baseName, guests: 1 };
    }
  }

  // 4. English phrases: "Alina and 5 guests", "Alina with 5 guests", "Alina + 5 guests"
  const enNaturalMatch = trimmed.match(
    /^(.+?)\s+(?:and|with|\+)\s+(?:(?:her|his|their)\s+)?(\d{1,2})\s+guests?$/iu,
  );

  if (enNaturalMatch) {
    const baseName = enNaturalMatch[1].trim();
    const guestCount = Number(enNaturalMatch[2]);

    if (
      baseName &&
      Number.isInteger(guestCount) &&
      guestCount >= 1 &&
      guestCount <= MAX_GUESTS_PER_ACTION
    ) {
      return { name: baseName, guests: guestCount };
    }
  }

  return { name: trimmed };
}

function capitaliseFirst(value: string): string {
  return value ? value[0].toLocaleUpperCase('ru-RU') + value.slice(1) : value;
}

export function extractBroadcastText(rawText: string): string | null {
  const cleaned = rawText
    .replace(/@[a-z0-9_]{3,}/giu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) {
    return null;
  }

  // 1. Explicit colon or quoted message: "Напиши всем: я опаздываю", "Сообщи участникам «Игра в 7»"
  const quotedOrColon = cleaned.match(
    /(?:сообщ(?:и|ить|ите)|напиш(?:и|ите)|отправ(?:ь|ить|ьте)|переда(?:й|йте)|оповест(?:и|ите)|предупред(?:и|ите)|разошл(?:и|ите)|notify|broadcast|message|tell)\s+(?:всем|участникам|игрокам|записанным|записавшимся|everyone|all|attendees|players)(?:[^:«"„]{0,80})?\s*(?::\s*(.+)|[«"„]([^»"“]+)[»"“])\s*$/iu,
  );

  if (quotedOrColon) {
    const extracted = (quotedOrColon[1] ?? quotedOrColon[2] ?? '').trim();

    if (extracted.length >= 2 && extracted.length <= 1500) {
      return extracted;
    }
  }

  // 2. Subordinate clause: "Теперь сообщи всем что я опаздываю", "Напиши участникам, что игра в 7"
  const clauseMatch = cleaned.match(
    /(?:сообщ(?:и|ить|ите)|напиш(?:и|ите)|отправ(?:ь|ить|ьте)|переда(?:й|йте)|оповест(?:и|ите)|предупред(?:и|ите)|разошл(?:и|ите)|notify|broadcast|message|tell)\s+(?:(?:всем|участникам|игрокам|записанным|записавшимся|everyone|all|attendees|players)(?:\s+(?:участникам|игрокам|записанным|на\s+игр[уе]|игры|события))?\s*)?(?:,\s*)?(?:что|о\s+том[,\s]+что|that)\s+(.+)$/iu,
  );

  if (clauseMatch) {
    const extracted = clauseMatch[1].trim();

    if (extracted.length >= 2 && extracted.length <= 1500) {
      return capitaliseFirst(extracted);
    }
  }

  return null;
}

export function hasClubScopeCue(rawText: string): boolean {
  return /(?:^|[^\p{L}])(?:в\s+клубе|клуба|для\s+клуба|у\s+клуба|организаци[июя]|всей\s+организации|общи[ех]|по\s+умолчанию|у\s+нас|in\s+the\s+club|club|organisation|organization|org-wide|default)(?=$|[^\p{L}])/iu.test(
    rawText,
  );
}

export function matchDirectClubSettingsQuery(
  rawText: string,
  referenceDate: string,
): { matched: boolean; action?: 'show_notifications' | 'show_pins' } {
  const cleaned = rawText
    .replace(/@[a-z0-9_]{3,}/giu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) {
    return { matched: false };
  }

  // Must NOT be a mutation request
  if (
    /(?:включ|выключ|отключ|измен|поменя|настро[йя]|установ|переключ|сброс|enable|disable|turn\s+(?:on|off)|set|change|update)/iu.test(
      cleaned,
    )
  ) {
    return { matched: false };
  }

  // Must NOT reference a specific event by date or ID
  if (
    parseEventIdFromMessageText(cleaned) !== null ||
    extractExplicitDates(cleaned, referenceDate, 'lookup').length > 0 ||
    /(?:для\s+(?:эт(?:ой|ого)\s+)?(?:игр[ыу]|событи[яе])|на\s+(?:эт[уо]\s+)?(?:игр[уы]|событи[ея]))/iu.test(
      cleaned,
    )
  ) {
    return { matched: false };
  }

  const isQuestion =
    /^(?:(?:какие|что|покаж(?:и|ите)|вывед(?:и|ите)|расскаж(?:и|ите)|список|настройки|статус|show|list|what)\b)/iu.test(
      cleaned,
    ) || cleaned.endsWith('?');

  if (!isQuestion) {
    return { matched: false };
  }

  if (/(?:уведомлен\p{L}*|оповещен\p{L}*|notifications?)/iu.test(cleaned)) {
    return { matched: true, action: 'show_notifications' };
  }

  if (/(?:закреп\p{L}*|пины|pins?)/iu.test(cleaned)) {
    return { matched: true, action: 'show_pins' };
  }

  return { matched: false };
}

export function matchDirectDeleteVenueRequest(rawText: string): {
  matched: boolean;
  venueQuery: string;
} {
  const cleaned = rawText
    .replace(/@[a-z0-9_]{3,}/giu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const match = cleaned.match(
    /^(?:(?:пожалуйста|пж|pls|please)[,\s]+)?(?:удал(?:и|ить|ите)|убер(?:и|ите)|убрать|delete|remove)\s+(?:площадк[уи]|локаци[юи]|venue)(?:\s+(.+))?[!.\s]*$/iu,
  );

  if (!match) {
    return { matched: false, venueQuery: '' };
  }

  const venueQuery = (match[1] ?? '')
    .trim()
    .replace(/^[«"'„]+|[»"'“.,!?]+$/g, '')
    .trim();

  return { matched: true, venueQuery };
}

export function isStandaloneCommand(text: string): boolean {
  const cleaned = text
    .replace(/@[a-z0-9_]{3,}/giu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return /^(?:созда(?:й|ть)|откро(?:й|ть)|отмен(?:и|ить|ите)|удал(?:и|ить|ите)|убер(?:и|ите)|убрать|добав(?:ь|ить|ьте)|запиш(?:и|ите)|записать|напиш(?:и|ите)|отправ(?:ь|ить|ьте)|сообщ(?:и|ить|ите)|покаж(?:и|ите)|вывед(?:и|ите)|какие|кто|сколько|список|состав|участники|поменя(?:й|йте)|измен(?:и|ить|ите)|перенес(?:и|ти|ите)|сдела(?:й|ть|йте)|выбер(?:и|ите)|подключ(?:и|ить|ите)|отключ(?:и|ить|ите)|create|open|cancel|delete|remove|add|show|list|who|how\s+many|notify|broadcast|change|edit|move|set)(?=$|[^\p{L}])/iu.test(
    cleaned,
  );
}

export function hasOppositeAttendanceIntent(previousRequest: string, nextInput: string): boolean {
  const prevAdd = /(?:^|[^\p{L}])(?:добав|запиш|запис|внес|register|add)\p{L}*/iu.test(
    previousRequest,
  );

  const prevRemove =
    /(?:^|[^\p{L}])(?:убер|убрат|удал|исключ|вычерк|отмен|unregister|remove)\p{L}*/iu.test(
      previousRequest,
    );
  const nextAdd = /^(?:добав|запиш|запис|внес|register|add)\p{L}*/iu.test(nextInput.trim());

  const nextRemove = /^(?:убер|убрат|удал|исключ|вычерк|unregister|remove)\p{L}*/iu.test(
    nextInput.trim(),
  );

  return (prevAdd && nextRemove) || (prevRemove && nextAdd);
}

const NON_REFINEMENT_COMMAND_RE =
  /^(?:созда(?:й|ть)|откро(?:й|ть)|отмен(?:и|ить|ите)|удал(?:и|ить|ите)|напиш(?:и|ите)|отправ(?:ь|ить|ьте)|сообщ(?:и|ить|ите)|покаж(?:и|ите)|вывед(?:и|ите)|какие|кто|сколько|список|состав|участники|добав(?:ь|ить|ьте)\s+(?:игрока|участника|площадку|админа)|убер(?:и|ите)\s+(?:игрока|участника|площадку)|запиш(?:и|ите)|выбер(?:и|ите)\s+организац|create|open|cancel|delete|show|list|who|how\s+many|notify|broadcast)(?=$|[^\p{L}])/iu;

const REFINEMENT_FIELD_RE =
  /(?:цен[ауы]|стоимост|прайс|бесплатн|free|price|cost|врем|начал|конец|окончани|часов|с\s+\d{1,2}|\d{1,2}:\d{2}|минимум|максимум|мин(?=$|[^\p{L}])|макс(?=$|[^\p{L}])|лимит|игрок|участник|площадк|локаци|адрес|оплат|реквизит|шаблон|заголов|текст|дат[ауы]|перенес|сдвин|\$|cad|usd|eur|€|₽|понедельник|вторник|сред[уа]|четверг|пятниц[уа]|суббот[уа]|воскресень|завтра|сегодня|послезавтра|\d{1,2}\s+(?:январ|феврал|март|апрел|ма[яй]|июн|июл|август|сентябр|октябр|ноябр|декабр)|\d{1,2}\.\d{1,2})/iu;

export function isDraftRefinement(
  input: string,
  form: { kind: string; draftId?: string; ai?: { request: string } } | null | undefined,
  responding: boolean,
  privateChat: boolean,
  replyingToBotEvent: boolean,
): boolean {
  if (!form?.ai || !form.draftId || !['event', 'edit'].includes(form.kind)) {
    return false;
  }

  if (replyingToBotEvent || (!responding && !privateChat)) {
    return false;
  }

  const cleaned = input
    .replace(/@[a-z0-9_]{3,}/giu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned || NON_REFINEMENT_COMMAND_RE.test(cleaned)) {
    return false;
  }

  // If the user explicitly targets an existing event ("игры 28 декабря", "события #5", "по умолчанию"), do NOT hijack it as a draft refinement.
  if (
    /(?:игр[ыу]\s+\d|событи[яе]\s+\d|по\s+умолчанию|для\s+клуба|настройк\p{L}*\s+клуба|default)/iu.test(
      cleaned,
    ) ||
    parseEventIdFromMessageText(cleaned) !== null
  ) {
    return false;
  }

  return responding || REFINEMENT_FIELD_RE.test(cleaned);
}

export function hasExplicitRegistrationTextCue(text: string): boolean {
  return /(?:^|[^\p{L}])(?:текст\p{L}*\s+(?:поста|регистраци\p{L}*|объявлени\p{L}*|событи\p{L}*|игр\p{L}*)|(?:с|со)\s+текстом|полн\p{L}*\s+текст|кастомн\p{L}*\s+текст|свой\s+текст|описани\p{L}*\s+(?:игр\p{L}*|событи\p{L}*|регистр\p{L}*|поста)|шаблон\p{L}*\s+регистр\p{L}*|текст\s*:|registration\s+text|post\s+text|custom\s+(?:post\s+|registration\s+)?text|custom\s+registration|change\s+(?:my\s+|the\s+)?registration|registration\s*:)(?=$|[^\p{L}])/iu.test(
    text,
  );
}

export function hasExplicitPaymentInstructionsCue(text: string): boolean {
  return /(?:^|[^\p{L}])(?:реквизит\p{L}*|e-?transfer|инструкци\p{L}*|перевод\p{L}*|карт\p{L}*|оплат\p{L}*\s+(?:на|через|по|:)|(?:поменя\p{L}*|измен\p{L}*|обнов\p{L}*|укаж\p{L}*|добав\p{L}*|сдела\p{L}*)\s+(?:\p{L}+\s+)?оплат\p{L}*|payment(?:\s+instructions?)?)(?=$|[^\p{L}])/iu.test(
    text,
  );
}

export function assertValidScheduleDates(text: string, referenceDate: string): void {
  const dates = extractExplicitDates(text, referenceDate, 'future');

  if (dates.some((entry) => entry.invalid)) {
    throw new DraftInputError(
      'Некорректная дата. Проверьте день, месяц и год (например, 31 декабря 2026).',
    );
  }
}
