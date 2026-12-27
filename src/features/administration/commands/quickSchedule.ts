import { torontoDate, torontoInstant } from '../../events/eventDraftValues';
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
  { id: '1700-2200', startTime: '17:00', endTime: '22:00', label: '5:00 PM–10:00 PM' },
  { id: '1800-2300', startTime: '18:00', endTime: '23:00', label: '6:00 PM–11:00 PM' },
  { id: '1900-2300', startTime: '19:00', endTime: '23:00', label: '7:00 PM–11:00 PM' },
];

function addCalendarDays(isoDate: string, days: number): string {
  const value = new Date(`${isoDate}T12:00:00Z`);

  value.setUTCDate(value.getUTCDate() + days);

  return value.toISOString().slice(0, 10);
}

function dayOfWeekUtc(isoDate: string): number {
  return new Date(`${isoDate}T12:00:00Z`).getUTCDay();
}

function formatNextSunday(isoDate: string): string {
  const month = Number(isoDate.slice(5, 7)) - 1;
  const day = Number(isoDate.slice(8, 10));

  return `📅 Вс, ${day} ${SHORT_MONTHS[month]}`;
}

export interface QuickDateOptions {
  startTime?: string;
  requireFuture?: boolean;
}

export function nextFutureTimePreset(
  isoDate: string,
  now = new Date(Date.now()),
): QuickTimePreset | undefined {
  const cutoff = now.getTime();

  return QUICK_TIME_PRESETS.find((preset) => {
    try {
      return Date.parse(torontoInstant(isoDate, preset.startTime)) > cutoff;
    } catch {
      return false;
    }
  });
}

function isSundayStillUpcoming(isoDate: string, now: Date, startTime?: string): boolean {
  if (startTime) {
    try {
      return Date.parse(torontoInstant(isoDate, startTime)) > now.getTime();
    } catch {
      // Fall back to preset check if startTime lands on a DST transition.
    }
  }

  return Boolean(nextFutureTimePreset(isoDate, now));
}

export function quickDateChips(
  now = new Date(Date.now()),
  options?: QuickDateOptions,
): QuickDateChip[] {
  const today = torontoDate(now);
  const dow = dayOfWeekUtc(today);
  const sundayOffset = (7 - dow) % 7;

  const effectiveSundayOffset =
    sundayOffset === 0 &&
    options?.requireFuture &&
    !isSundayStillUpcoming(today, now, options.startTime)
      ? 7
      : sundayOffset;

  const sunday = addCalendarDays(today, effectiveSundayOffset);

  return [{ date: sunday, label: formatNextSunday(sunday) }];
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
