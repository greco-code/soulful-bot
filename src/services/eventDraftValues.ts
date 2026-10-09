import {
  defaultEventTemplate,
  defaultAnnouncementTemplate,
  formattedEvent,
  formattedClubEvent,
  readableTime,
  friendlyDate,
} from './eventPresentation';

export class DraftInputError extends Error {}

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

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new DraftInputError('Нужен JSON-объект.');
  }

  return value as Record<string, unknown>;
}

export function keys(value: Record<string, unknown>, allowed: string[]): void {
  if (Object.keys(value).some((key) => !allowed.includes(key))) {
    throw new DraftInputError('Неизвестное поле.');
  }
}

export function text(value: unknown, field: string, maximum = 500, empty = false): string {
  if (typeof value !== 'string' || (!empty && !value.trim()) || value.length > maximum) {
    throw new DraftInputError(`Укажите ${field} (до ${maximum} символов).`);
  }

  return value.trim();
}

export function integer(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 2147483647) {
    throw new DraftInputError(`Укажите положительное целое ${field}.`);
  }

  return value;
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
      const value = text(data[key], key);

      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
        throw new DraftInputError(`${key}: формат HH:mm.`);
      }

      result[key] = value;
    }
  }

  for (const key of ['min', 'max'] as const) {
    if (data[key] !== undefined) {
      result[key] = integer(data[key], key);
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
      throw new DraftInputError('price: сумма с точностью до цента.');
    }

    result.price = data.price;
  }

  if (data.currency !== undefined) {
    const currency = text(data.currency, 'currency');

    if (!/^[A-Z]{3}$/.test(currency)) {
      throw new DraftInputError('currency: трёхбуквенный код, например CAD.');
    }

    result.currency = currency;
  }

  if (data.payment !== undefined) {
    result.payment = text(data.payment, 'payment', 500);
  }

  if (data.template !== undefined) {
    const template = text(data.template, 'template', 500, true);

    if (template.replace(/\{\{(venue|date)\}\}/g, '').match(/[{}]/)) {
      throw new DraftInputError('Шаблон поддерживает только {{venue}} и {{date}}.');
    }

    result.template = template;
  }

  if (data.announcementTemplate !== undefined) {
    const template = text(data.announcementTemplate, 'announcementTemplate', 1500);

    if (template.replace(/\{\{(venue|date|startTime)\}\}/g, '').match(/[{}]/)) {
      throw new DraftInputError('Анонс поддерживает {{venue}}, {{date}} и {{startTime}}.');
    }

    result.announcementTemplate = template;
  }

  if (data.announcementLink !== undefined) {
    if (typeof data.announcementLink !== 'boolean') {
      throw new DraftInputError('announcementLink: true или false.');
    }

    result.announcementLink = data.announcementLink;
  }

  if (result.min !== undefined && result.max !== undefined && result.min > result.max) {
    throw new DraftInputError('min не может превышать max.');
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
      throw new DraftInputError(`Не хватает ${key}. Укажите в настройках или событии.`);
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
    throw new DraftInputError('aliases: список до 10 названий.');
  }

  if (!legacyDefaults) {
    const defaults = object(data.defaults ?? {});

    if (Object.keys(defaults).some((key) => !['startTime', 'endTime'].includes(key))) {
      throw new DraftInputError(
        'Площадка задаёт только startTime и endTime. Стоимость, оплату и лимиты задайте для организации или события.',
      );
    }
  }

  return {
    name: text(data.name, 'name', 100),
    aliases: data.aliases.map((alias) => text(alias, 'alias', 100)),
    address: text(data.address, 'address', 200),
    parking: text(data.parking, 'parking', 500, true),
    contact: text(data.contact, 'contact', 100, true),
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

export function resolveEventDate(value: string, reference = torontoDate()): string {
  if (/^(20\d{2}|2100)-\d{2}-\d{2}$/.test(value)) {
    torontoInstant(value, '12:00');

    return value;
  }

  const match = /^(\d{1,2})([./-])(\d{1,2})$/.exec(value);

  if (!match) {
    throw new DraftInputError('Укажите дату ДД.ММ, ДД/ММ, ДД-ММ или YYYY-MM-DD.');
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
      'Конец должен быть после начала. Для ночного события укажите endDate (дату окончания).',
    );
  }

  if (requireFuture && start <= now) {
    throw new DraftInputError(
      'Начало должно быть в будущем. Укажите другую дату или время начала.',
    );
  }
}

export function torontoInstant(date: string, time: string): string {
  if (!/^(20\d{2}|2100)-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    throw new DraftInputError('Укажите точную дату YYYY-MM-DD и время HH:mm (America/Toronto).');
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
    `Дата: ${date}, ${settings.startTime} — ${endDate}, ${settings.endTime} (America/Toronto)`,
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
    date:
      (snapshot.presentationVersion === 2 || snapshot.presentationVersion === 3) &&
      snapshot.settings.announcementTemplate === defaultAnnouncementTemplate
        ? friendlyDate(snapshot.date, true, snapshot.presentationVersion === 3)
        : snapshot.date,
    startTime:
      snapshot.presentationVersion === 3 &&
      snapshot.settings.announcementTemplate === defaultAnnouncementTemplate
        ? readableTime(snapshot.settings.startTime)
        : snapshot.settings.startTime,
  };

  return (
    snapshot.settings.announcementTemplate ?? 'Регистрация открыта на {{date}}! {{venue}}'
  ).replace(
    /\{\{(venue|date|startTime)\}\}/g,
    (_, field: 'venue' | 'date' | 'startTime') => values[field],
  );
}
