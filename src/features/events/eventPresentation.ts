import type { EventSnapshot, Settings, Venue } from './eventDraftValues';

const TORONTO_TZ = 'America/Toronto';

export const defaultEventTemplate = 'Следующий игровой вечер состоится {{date}}!';

export const defaultAnnouncementTemplate =
  '📣 Регистрация открыта!\n\n🗓 {{date}}\n🕐 {{startTime}}\n📍 {{venue}}';

export const settingLabels: Record<string, string> = {
  startTime: '🕐 Начало',
  endTime: '🕐 Конец',
  price: '💰 Стоимость',
  currency: 'Валюта',
  payment: '💳 Оплата',
  min: '👥 Минимум',
  max: '👥 Максимум',
  template: 'Шаблон события',
  announcementTemplate: 'Текст анонса',
  announcementLink: 'Ссылка в анонсе',
};

export function formatTime12h(time24: string): string {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time24.trim());

  if (!match) {
    return time24;
  }

  const hour = Number(match[1]);
  const minute = match[2];

  if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
    return time24;
  }

  const period = hour < 12 ? 'AM' : 'PM';
  const hour12 = hour % 12 || 12;

  return `${hour12}:${minute} ${period}`;
}

export function formatTimeRange12h(startTime: string, endTime?: string | null): string {
  const start = formatTime12h(startTime);

  return endTime ? `${start}–${formatTime12h(endTime)}` : start;
}

export function normalizeLegacyScheduleHeader(description: string): string {
  return description
    .split('\n')
    .map((line) => {
      if (!line.startsWith('🕐 ')) {
        return line;
      }

      const withoutTz = line.replace(/\s*\(по Торонто\)\s*$/u, '');

      const multiDay =
        /^🕐 ([^,\n]+,\s*[^,\n]+),\s*(\d{1,2}:\d{2})\s*[–—-]\s*([^,\n]+,\s*[^,\n]+),\s*(\d{1,2}:\d{2})$/u.exec(
          withoutTz,
        );

      if (multiDay) {
        return `🕐 ${multiDay[1]}, ${formatTime12h(multiDay[2])} — ${multiDay[3]}, ${formatTime12h(multiDay[4])}`;
      }

      const singleDay = /^🕐 (.+),\s*(\d{1,2}:\d{2})\s*[–—-]\s*(\d{1,2}:\d{2})$/u.exec(withoutTz);

      if (singleDay) {
        return `🕐 ${singleDay[1]}, ${formatTimeRange12h(singleDay[2], singleDay[3])}`;
      }

      const bareRange = /^🕐 (\d{1,2}:\d{2})\s*[–—-]\s*(\d{1,2}:\d{2})$/u.exec(withoutTz);

      if (bareRange) {
        return `🕐 ${formatTimeRange12h(bareRange[1], bareRange[2])}`;
      }

      const singleTime = /^🕐 (.+,\s*)?(\d{1,2}:\d{2})$/u.exec(withoutTz);

      if (singleTime) {
        return `🕐 ${singleTime[1] ?? ''}${formatTime12h(singleTime[2])}`;
      }

      return withoutTz;
    })
    .join('\n');
}

export function eventScheduleHeader(snapshot: EventSnapshot): string {
  return snapshot.endDate === snapshot.date
    ? `🕐 ${friendlyDate(snapshot.date, true, true)}, ${formatTimeRange12h(snapshot.settings.startTime, snapshot.settings.endTime)}`
    : `🕐 ${friendlyDate(snapshot.date, true, true)}, ${formatTime12h(snapshot.settings.startTime)} — ${friendlyDate(snapshot.endDate, true, true)}, ${formatTime12h(snapshot.settings.endTime)}`;
}

export function refreshScheduleHeader(description: string, snapshot: EventSnapshot): string {
  const next = eventScheduleHeader(snapshot);
  let replaced = false;

  return description
    .split('\n')
    .map((line) => {
      if (!replaced && line.startsWith('🕐 ')) {
        replaced = true;

        return next;
      }

      return line;
    })
    .join('\n');
}

export function formatDateTime12h(value: Date): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: TORONTO_TZ,
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
    })
      .formatToParts(value)
      .map((part) => [part.type, part.value]),
  );

  const rawHour = Number(parts.hour);
  const hour = rawHour === 24 ? 0 : rawHour;

  return formatTime12h(`${String(hour).padStart(2, '0')}:${parts.minute}`);
}

export function formatTorontoDate(
  value: Date,
  options?: { weekday?: boolean; capitalised?: boolean; includeYear?: boolean },
): string {
  const weekday = options?.weekday ?? false;
  const capitalised = options?.capitalised ?? false;
  const includeYear = options?.includeYear ?? true;

  const parts = new Intl.DateTimeFormat('ru-RU', {
    timeZone: TORONTO_TZ,
    ...(weekday ? { weekday: 'long' } : {}),
    day: 'numeric',
    month: 'long',
    ...(includeYear ? { year: 'numeric' } : {}),
  }).formatToParts(value);

  const result = parts
    .filter((part) => part.type !== 'literal' || !part.value.includes('г.'))
    .map((part) => part.value)
    .join('')
    .trim();

  return capitalised ? result.charAt(0).toLocaleUpperCase('ru-RU') + result.slice(1) : result;
}

export function formatTorontoDateTime(value: Date): string {
  return `${formatTorontoDate(value, { weekday: false })}, ${formatDateTime12h(value)}`;
}

export function friendlyDate(date: string, weekday = true, capitalised = false): string {
  // Dates are already calendar-validated; noon UTC prevents host timezone shifts.
  const value = new Date(`${date}T12:00:00Z`);

  const parts = new Intl.DateTimeFormat('ru-RU', {
    timeZone: 'UTC',
    weekday: weekday ? 'long' : undefined,
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).formatToParts(value);

  const result = parts
    .filter((part) => part.type !== 'literal' || !part.value.includes('г.'))
    .map((part) => part.value)
    .join('');

  return capitalised ? result.charAt(0).toLocaleUpperCase('ru-RU') + result.slice(1) : result;
}

export function eventSchedule(snapshot: EventSnapshot): string {
  const date = friendlyDate(snapshot.date);

  const dates =
    snapshot.date === snapshot.endDate ? date : `${date} — ${friendlyDate(snapshot.endDate)}`;

  return `🗓 ${dates}\n🕐 ${formatTimeRange12h(snapshot.settings.startTime, snapshot.settings.endTime)}`;
}

export function settingsSummary(settings: Partial<Settings>): string {
  return Object.entries(settingLabels)
    .map(([key, label]) => {
      const value = settings[key as keyof Settings];

      const displayed =
        value === undefined
          ? 'по умолчанию'
          : typeof value === 'boolean'
            ? value
              ? 'вкл'
              : 'выкл'
            : value === ''
              ? 'без вступления'
              : (key === 'startTime' || key === 'endTime') && typeof value === 'string'
                ? formatTime12h(value)
                : String(value);

      return `${label}: ${displayed}`;
    })
    .join('\n');
}

export function venueSummary(venue: Venue): string {
  return [
    `📍 ${venue.name}\nАдрес: ${venue.address}`,
    venue.aliases.length ? `Альтернативные названия: ${venue.aliases.join(', ')}` : '',
    venue.parking ? `🚗 Паркинг: ${venue.parking}` : '',
    venue.contact ? `☎️ Контакт: ${venue.contact}` : '',
    `Обычное время:\n🕐 Начало: ${venue.defaults.startTime ? formatTime12h(venue.defaults.startTime) : 'наследуется от клуба'}\n🕐 Конец: ${venue.defaults.endTime ? formatTime12h(venue.defaults.endTime) : 'наследуется от клуба'}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function readableTime(time: string): string {
  return formatTime12h(time);
}

export function formattedClubEvent(snapshot: EventSnapshot): string {
  const { venue, settings } = snapshot;

  const price = settings.price.toLocaleString('ru-RU', {
    maximumFractionDigits: 2,
    minimumFractionDigits: Number.isInteger(settings.price) ? 0 : 2,
  });

  const intro = settings.template.replace(/\{\{(venue|date)\}\}/g, (_, field: string) =>
    field === 'venue' ? venue.name : friendlyDate(snapshot.date, false),
  );

  const scheduleLine = eventScheduleHeader(snapshot);

  const payment = settings.payment.replace(/\{\{(price|currency)\}\}/g, (_, field: string) =>
    field === 'price' ? price : settings.currency,
  );

  return [
    intro,
    scheduleLine,
    `📍 Адрес: ${venue.address}`,
    `💰 Стоимость: $${price} ${settings.currency}`,
    venue.parking ? `🚗 ${venue.parking}` : '',
    venue.contact ? `☎️ ${venue.contact}` : '',
    settings.price === 0 ? '' : payment,
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function formattedEvent(snapshot: EventSnapshot): string {
  const { venue, settings } = snapshot;

  const intro = settings.template.replace(/\{\{(venue|date)\}\}/g, (_, field: string) =>
    field === 'venue'
      ? venue.name
      : settings.template === defaultEventTemplate
        ? friendlyDate(snapshot.date, false)
        : snapshot.date,
  );

  const price = settings.price.toLocaleString('ru-RU', {
    maximumFractionDigits: 2,
    minimumFractionDigits: Number.isInteger(settings.price) ? 0 : 2,
  });

  return [
    intro,
    eventSchedule(snapshot),
    `📍 Локация: ${venue.name}\nАдрес: ${venue.address}`,
    `💰 Стоимость: ${price} ${settings.currency}`,
    venue.parking ? `🚗 Паркинг: ${venue.parking}` : '',
    venue.contact ? `☎️ Контакт: ${venue.contact}` : '',
    `💳 Оплата:\n${settings.payment}`,
    `👥 Минимум участников: ${settings.min}. Максимум: ${settings.max}.`,
  ]
    .filter(Boolean)
    .join('\n\n');
}
