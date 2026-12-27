import { DraftInputError, object, keys, text } from '../../utils/input';
import {
  defaultEventTemplate,
  defaultAnnouncementTemplate,
  formatTime12h,
  formattedEvent,
  formattedClubEvent,
  friendlyDate,
} from './eventPresentation';

export const MAX_CAPACITY = 500;

export const fieldNames: Record<string, string> = {
  startTime: 'время начала',
  endTime: 'время окончания',
  price: 'стоимость',
  currency: 'валюта',
  payment: 'текст оплаты',
  min: 'минимум участников',
  max: 'максимум участников',
  template: 'шаблон события',
  announcementTemplate: 'текст анонса',
  announcementLink: 'ссылка в анонсе',
  date: 'дата начала',
  endDate: 'дата окончания',
  venue: 'площадка',
  name: 'название',
  alias: 'альтернативное название',
  aliases: 'альтернативные названия',
  address: 'адрес',
  parking: 'паркинг',
  contact: 'контакт',
  registrationText: 'полный текст регистрации',
};

export function russianFieldName(key: string): string {
  return fieldNames[key] ?? key;
}

export interface Settings {
  startTime: string;
  endTime: string;
  price: number;
  currency: string;
  payment: string;
  min: number;
  max: number;
  template: string;
  announcementTemplate?: string;
  announcementLink?: boolean;
}

export interface Venue {
  name: string;
  aliases: string[];
  address: string;
  parking: string;
  contact: string;
  defaults: Partial<Settings>;
}

export interface EventSnapshot {
  // Unversioned snapshots keep their already-reviewed legacy presentation.
  presentationVersion?: 2 | 3;
  venue: Venue;
  settings: Settings;
  date: string;
  endDate: string;
  startsAt: string;
  endsAt: string;
}

export function parseSettings(input: unknown): Partial<Settings> {
  const data = object(input);

  keys(data, [
    'startTime',
    'endTime',
    'price',
    'currency',
    'payment',
    'min',
    'max',
    'template',
    'announcementTemplate',
    'announcementLink',
  ]);
  const result: Partial<Settings> = {};

  for (const key of ['startTime', 'endTime'] as const) {
    if (data[key] !== undefined) {
      const label = key === 'startTime' ? 'Время начала' : 'Время окончания';
      const value = text(data[key], russianFieldName(key));

      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
        throw new DraftInputError(`${label}: укажите время в формате ЧЧ:ММ (например, 18:00).`);
      }

      result[key] = value;
    }
  }

  for (const key of ['min', 'max'] as const) {
    if (data[key] !== undefined) {
      const raw = data[key];
      const label = key === 'min' ? 'Минимум участников' : 'Максимум участников';

      if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > MAX_CAPACITY) {
        throw new DraftInputError(`${label}: укажите целое число от 1 до ${MAX_CAPACITY}.`);
      }

      result[key] = raw;
    }
  }

  if (data.price !== undefined) {
    if (
      typeof data.price !== 'number' ||
      !Number.isFinite(data.price) ||
      data.price < 0 ||
      data.price > 100000 ||
      Math.abs(data.price * 100 - Math.round(data.price * 100)) > 0.000001
    ) {
      throw new DraftInputError('Стоимость: укажите число от 0 до 100 000 (с точностью до цента).');
    }

    result.price = data.price;
  }

  if (data.currency !== undefined) {
    const currency = text(data.currency, 'валюту');

    if (!/^[A-Z]{3}$/.test(currency)) {
      throw new DraftInputError('Валюта: укажите трёхбуквенный код, например CAD.');
    }

    result.currency = currency;
  }

  if (data.payment !== undefined) {
    result.payment = text(data.payment, 'текст оплаты', 500);
  }

  if (data.template !== undefined) {
    const template = text(data.template, 'шаблон события', 500, true);

    if (template.replace(/\{\{(venue|date)\}\}/g, '').match(/[{}]/)) {
      throw new DraftInputError('Шаблон события поддерживает только {{venue}} и {{date}}.');
    }

    result.template = template;
  }

  if (data.announcementTemplate !== undefined) {
    const template = text(data.announcementTemplate, 'текст анонса', 1500);

    if (template.replace(/\{\{(venue|address|date|startTime)\}\}/g, '').match(/[{}]/)) {
      throw new DraftInputError(
        'Текст анонса поддерживает только переменные {{date}}, {{startTime}}, {{venue}} и {{address}}.',
      );
    }

    result.announcementTemplate = template;
  }

  if (data.announcementLink !== undefined) {
    if (typeof data.announcementLink !== 'boolean') {
      throw new DraftInputError('Ссылка в анонсе: выберите «вкл» или «выкл».');
    }

    result.announcementLink = data.announcementLink;
  }

  if (result.min !== undefined && result.max !== undefined && result.min > result.max) {
    throw new DraftInputError(
      `Минимум участников (${result.min}) не может быть больше максимума (${result.max}).`,
    );
  }

  return result;
}

export function resolveSettings(
  org: Partial<Settings>,
  venue: Partial<Settings>,
  explicit: Partial<Settings>,
): Settings {
  const merged = parseSettings({
    ...org,
    startTime: venue.startTime ?? org.startTime,
    endTime: venue.endTime ?? org.endTime,
    ...explicit,
  });
  const { startTime, endTime, price, currency, payment, min, max, template } = merged;

  for (const key of [
    'startTime',
    'endTime',
    'price',
    'currency',
    'payment',
    'min',
    'max',
  ] as const) {
    if (merged[key] === undefined) {
      throw new DraftInputError(
        `Не указано поле «${russianFieldName(key)}». Задайте его в параметрах клуба или в игре.`,
      );
    }
  }

  // Narrow each field after reporting the first missing setting.
  if (
    startTime === undefined ||
    endTime === undefined ||
    price === undefined ||
    currency === undefined ||
    payment === undefined ||
    min === undefined ||
    max === undefined
  ) {
    throw new DraftInputError('Недостаточно настроек.');
  }

  return {
    startTime,
    endTime,
    price,
    currency,
    payment,
    min,
    max,
    template: template ?? defaultEventTemplate,
    announcementTemplate: merged.announcementTemplate ?? defaultAnnouncementTemplate,
    announcementLink: merged.announcementLink ?? true,
  };
}

export function venueHours(
  defaults: Partial<Settings>,
): Partial<Pick<Settings, 'startTime' | 'endTime'>> {
  return parseSettings({ startTime: defaults.startTime, endTime: defaults.endTime });
}

export function parseVenue(input: unknown, legacyDefaults = false): Venue {
  const data = object(input);

  keys(data, ['name', 'aliases', 'address', 'parking', 'contact', 'defaults']);

  if (!Array.isArray(data.aliases) || data.aliases.length > 10) {
    throw new DraftInputError('Альтернативные названия: укажите не более 10 значений.');
  }

  if (!legacyDefaults) {
    const defaults = object(data.defaults ?? {});

    if (Object.keys(defaults).some((key) => !['startTime', 'endTime'].includes(key))) {
      throw new DraftInputError(
        'Для площадки задаются только время начала и окончания. Стоимость, оплату и лимиты укажите в параметрах клуба или в игре.',
      );
    }
  }

  return {
    name: text(data.name, 'название площадки', 100),
    aliases: data.aliases.map((alias) => text(alias, 'альтернативное название', 100)),
    address: text(data.address, 'адрес', 200),
    parking: text(data.parking, 'паркинг', 500, true),
    contact: text(data.contact, 'контакт', 100, true),
    defaults: parseSettings(data.defaults ?? {}),
  };
}

// This release supports Toronto only, 2000–2100: the valid offsets are UTC-4 and UTC-5.
// Round-trip both candidates to reject invalid calendar dates, DST gaps and repeated hours.
const formatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Toronto',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export function torontoDate(now = new Date(Date.now())): string {
  const parts = Object.fromEntries(
    formatter.formatToParts(now).map((part) => [part.type, part.value]),
  );

  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function torontoTime(instant: Date): string {
  const parts = Object.fromEntries(
    formatter.formatToParts(instant).map((part) => [part.type, part.value]),
  );

  return `${parts.hour}:${parts.minute}`;
}

export function resolveEventDate(value: string, reference = torontoDate()): string {
  if (/^(20\d{2}|2100)-\d{2}-\d{2}$/.test(value)) {
    torontoInstant(value, '12:00');

    return value;
  }

  const fullMatch = /^(\d{1,2})([./-])(\d{1,2})\2(\d{4})$/.exec(value);

  if (fullMatch) {
    const day = Number(fullMatch[1]);
    const month = Number(fullMatch[3]);
    const year = Number(fullMatch[4]);

    if (year < 2000 || year > 2100) {
      throw new DraftInputError('Укажите год в диапазоне 2000–2100.');
    }

    const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

    torontoInstant(iso, '12:00');

    return iso;
  }

  const match = /^(\d{1,2})([./-])(\d{1,2})$/.exec(value);

  if (!match) {
    throw new DraftInputError(
      'Укажите дату в формате ДД.ММ, ДД.ММ.ГГГГ или ГГГГ-ММ-ДД (например, 29.12 или 29.12.2026).',
    );
  }

  const day = Number(match[1]);
  const month = Number(match[3]);
  const suffix = `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

  // A leap year admits every possible day/month, while rejecting 31 April and similar input.
  torontoInstant(`2000-${suffix}`, '12:00');

  for (let year = Number(reference.slice(0, 4)); year <= 2100; year++) {
    const candidate = `${year}-${suffix}`;
    const calendar = new Date(`${candidate}T12:00:00Z`);

    if (candidate >= reference && calendar.toISOString().slice(0, 10) === candidate) {
      return candidate;
    }
  }

  throw new DraftInputError(
    'Ближайшая дата вне поддерживаемого диапазона 2000–2100. Укажите другую дату.',
  );
}

export function validateSchedule(
  startsAt: string,
  endsAt: string,
  requireFuture: boolean,
  now = Date.now(),
): void {
  const start = Date.parse(startsAt);
  const end = Date.parse(endsAt);

  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    throw new DraftInputError(
      'Время окончания должно быть позже времени начала. Для ночной игры укажите дату окончания или введите интервал (например, 23:30–23:59).',
    );
  }

  if (requireFuture && start <= now) {
    throw new DraftInputError(
      'Начало должно быть в будущем. Укажите другую дату или время начала.',
    );
  }
}

function isValidCalendarDate(date: string): boolean {
  const match = /^(20\d{2}|2100)-(\d{2})-(\d{2})$/.exec(date);

  if (!match) {
    return false;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }

  const calendar = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));

  return (
    calendar.getUTCFullYear() === year &&
    calendar.getUTCMonth() + 1 === month &&
    calendar.getUTCDate() === day
  );
}

export function torontoInstant(date: string, time: string): string {
  if (!/^(20\d{2}|2100)-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    throw new DraftInputError(
      'Укажите корректную дату (например, 31 декабря 2026) и время (например, 6:00 PM или 18:00).',
    );
  }

  if (!isValidCalendarDate(date)) {
    throw new DraftInputError(
      'Некорректная дата. Проверьте день и месяц (например, 31 декабря 2026).',
    );
  }

  const matches = [4, 5]
    .map((offset) => new Date(`${date}T${time}:00-0${offset}:00`))
    .filter((candidate) => {
      if (!Number.isFinite(candidate.getTime())) {
        return false;
      }

      const parts = Object.fromEntries(
        formatter.formatToParts(candidate).map((part) => [part.type, part.value]),
      );

      return (
        `${parts.year}-${parts.month}-${parts.day}` === date &&
        `${parts.hour}:${parts.minute}` === time
      );
    });

  if (matches.length !== 1) {
    throw new DraftInputError(
      'Дата/время не существуют или неоднозначны при переводе часов. Укажите другое точное время.',
    );
  }

  return matches[0].toISOString();
}

export function renderEvent(snapshot: EventSnapshot): string {
  if (snapshot.presentationVersion === 3) {
    return formattedClubEvent(snapshot);
  }

  if (snapshot.presentationVersion === 2) {
    return formattedEvent(snapshot);
  }

  const { venue, settings, date, endDate } = snapshot;

  const intro = settings.template.replace(/\{\{(venue|date)\}\}/g, (_, field: string) =>
    field === 'venue' ? venue.name : date,
  );

  return [
    intro,
    `Локация: ${venue.name}`,
    `Дата: ${friendlyDate(date, false)}, ${formatTime12h(settings.startTime)} — ${friendlyDate(endDate, false)}, ${formatTime12h(settings.endTime)}`,
    `Адрес: ${venue.address}`,
    `Стоимость: ${settings.price.toFixed(2)} ${settings.currency}`,
    venue.parking && `Паркинг: ${venue.parking}`,
    venue.contact && `Контакт: ${venue.contact}`,
    `Оплата: ${settings.payment}`,
    `Минимум участников: ${settings.min}. Максимум: ${settings.max}.`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function renderAnnouncement(snapshot: EventSnapshot): string {
  const values = {
    venue: snapshot.venue.name,
    address: snapshot.venue.address ?? '',
    date:
      snapshot.presentationVersion === 3
        ? friendlyDate(snapshot.date, true, true)
        : snapshot.presentationVersion === 2 &&
            snapshot.settings.announcementTemplate === defaultAnnouncementTemplate
          ? friendlyDate(snapshot.date, true, false)
          : friendlyDate(snapshot.date, false),
    startTime: formatTime12h(snapshot.settings.startTime),
  };

  return (snapshot.settings.announcementTemplate ?? 'Регистрация открыта на {{date}}! {{venue}}')
    .replace(/\s*\(по Торонто\)/g, '')
    .replace(
      /\{\{(venue|address|date|startTime)\}\}/g,
      (_, field: 'venue' | 'address' | 'date' | 'startTime') => values[field],
    );
}

export const unavailable = () =>
  new DraftInputError(
    'Черновик недоступен, устарел или уже подтверждён. Откройте предпросмотр заново.',
  );
