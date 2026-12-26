import { torontoDate } from '../../events/eventDraftValues';
import type { AdminForm, AdminFormKind } from '../adminSessionService';

const SHORT_MONTHS = [
  'янв',
  'фев',
  'мар',
  'апр',
  'мая',
  'июн',
  'июл',
  'авг',
  'сен',
  'окт',
  'ноя',
  'дек',
];

export interface QuickDateChip {
  date: string;
  label: string;
}

export interface QuickTimePreset {
  id: string;
  startTime: string;
  endTime: string;
  label: string;
}

export const QUICK_TIME_PRESETS: readonly QuickTimePreset[] = [
  { id: '1700-2200', startTime: '17:00', endTime: '22:00', label: '17:00–22:00' },
  { id: '1800-2300', startTime: '18:00', endTime: '23:00', label: '18:00–23:00' },
  { id: '1900-2300', startTime: '19:00', endTime: '23:00', label: '19:00–23:00' },
];

function addCalendarDays(isoDate: string, days: number): string {
  const value = new Date(`${isoDate}T12:00:00Z`);

  value.setUTCDate(value.getUTCDate() + days);

  return value.toISOString().slice(0, 10);
}

function dayOfWeekUtc(isoDate: string): number {
  return new Date(`${isoDate}T12:00:00Z`).getUTCDay();
}

function formatShortWeekend(isoDate: string, weekdayLabel: 'Сб' | 'Вс'): string {
  const month = Number(isoDate.slice(5, 7)) - 1;
  const day = Number(isoDate.slice(8, 10));

  return `${weekdayLabel} ${day} ${SHORT_MONTHS[month]}`;
}

export function quickDateChips(now = new Date(Date.now())): QuickDateChip[] {
  const today = torontoDate(now);
  const tomorrow = addCalendarDays(today, 1);
  const dow = dayOfWeekUtc(today);
  const saturdayOffset = (6 - dow + 7) % 7;
  const sundayOffset = (0 - dow + 7) % 7;
  const saturday = addCalendarDays(today, saturdayOffset);
  const sunday = addCalendarDays(today, sundayOffset);

  const candidates: QuickDateChip[] = [
    { date: today, label: 'Сегодня' },
    { date: tomorrow, label: 'Завтра' },
    { date: saturday, label: formatShortWeekend(saturday, 'Сб') },
    { date: sunday, label: formatShortWeekend(sunday, 'Вс') },
  ];

  const seen = new Set<string>();
  const unique: QuickDateChip[] = [];

  for (const candidate of candidates) {
    if (!seen.has(candidate.date)) {
      seen.add(candidate.date);
      unique.push(candidate);
    }
  }

  return unique;
}

export function isFormDirty(form: AdminForm): boolean {
  if (form.dirty === false) {
    return Boolean(
      form.draftId || form.reviewed || form.deliveryReview || form.setupReview || form.ai,
    );
  }

  if (form.dirty === true) {
    return true;
  }

  return Boolean(
    form.draftId ||
    form.reviewed ||
    form.deliveryReview ||
    form.setupReview ||
    form.ai ||
    Object.keys(form.values).length > 0,
  );
}

const FORM_TITLES: Record<AdminFormKind, string> = {
  event: 'Новая игра',
  edit: 'Редактирование игры',
  defaults: 'Параметры клуба',
  venue: 'Площадка',
  admin_add: 'Добавление администратора',
  org_create: 'Создание клуба',
  event_search: 'Поиск игр',
  player_add: 'Добавление игрока',
  broadcast: 'Сообщение участникам',
  bind_wizard: 'Подключение чата',
};

export function formTitle(form: Pick<AdminForm, 'kind'>): string {
  return FORM_TITLES[form.kind] ?? 'Форма';
}
