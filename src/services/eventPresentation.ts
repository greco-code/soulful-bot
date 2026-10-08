import type { EventSnapshot, Settings, Venue } from './eventDraftValues';

export const defaultEventTemplate = 'Следующий игровой вечер состоится {{date}}!';

export const defaultAnnouncementTemplate =
  '📣 Регистрация открыта!\n\n🗓 {{date}}\n🕐 {{startTime}} (Toronto)\n📍 {{venue}}';

export const settingLabels: Record<string, string> = {
  startTime: '🕐 Начало (HH:mm)',
  endTime: '🕐 Конец (HH:mm)',
  price: '💰 Стоимость',
  currency: 'Валюта',
  payment: '💳 Оплата',
  min: '👥 Минимум',
  max: '👥 Максимум',
  template: 'Шаблон события',
  announcementTemplate: 'Текст анонса',
  announcementLink: 'Ссылка в анонсе',
};

export function friendlyDate(date: string, weekday = true): string {
  // Dates are already calendar-validated; noon UTC prevents host timezone shifts.
  const value = new Date(`${date}T12:00:00Z`);

  const parts = new Intl.DateTimeFormat('ru-RU', {
    timeZone: 'UTC',
    weekday: weekday ? 'long' : undefined,
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).formatToParts(value);

  return parts
    .filter((part) => part.type !== 'literal' || !part.value.includes('г.'))
    .map((part) => part.value)
    .join('');
}

export function eventSchedule(snapshot: EventSnapshot): string {
  const date = friendlyDate(snapshot.date);

  const dates =
    snapshot.date === snapshot.endDate ? date : `${date} — ${friendlyDate(snapshot.endDate)}`;

  return `🗓 ${dates}\n🕐 ${snapshot.settings.startTime}–${snapshot.settings.endTime} (Toronto)`;
}

export function settingsSummary(settings: Partial<Settings>): string {
  return Object.entries(settingLabels)
    .map(([key, label]) => {
      const value = settings[key as keyof Settings];

      const displayed =
        value === undefined
          ? 'не задано / наследуется'
          : typeof value === 'boolean'
            ? value
              ? 'да'
              : 'нет'
            : value === ''
              ? 'без вступления'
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
    `Параметры площадки:\n${settingsSummary(venue.defaults)}`,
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
