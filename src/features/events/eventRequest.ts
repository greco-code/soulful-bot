import { DraftInputError } from '../../utils/input';
import type { EventIntent } from '../../ai/eventIntent';
import { exactText } from './configuration';
import { torontoDate, torontoInstant, torontoTime } from './eventDraftValues';
import {
  extractCreateDate,
  extractEditNewDate,
  extractExplicitCapacity,
  extractExplicitEventTitle,
  extractExplicitPrice,
  extractExplicitTimeRange,
  hasRelativeStartPhrase,
  nextCalendarDate,
  normalizeCurrencyPatch,
} from './nlEventParser';

export function eventRequestValues(
  intent: EventIntent,
  base: Record<string, unknown>,
  referenceTime: string,
  request: string,
  venueNames: readonly string[] = [],
  options?: { isRefinement?: boolean },
): Record<string, unknown> {
  const patch = intent.eventPatch ?? {};

  const {
    location: _location,
    address: _address,
    startInMinutes: rawStartInMinutes,
    durationMinutes: rawDurationMinutes,
    registrationText,
    ...rawSettingChanges
  } = patch;

  const settingChanges = normalizeCurrencyPatch(rawSettingChanges, request);

  exactText(settingChanges, request);
  exactText({ registrationText }, request);

  const refDate = torontoDate(new Date(referenceTime));
  const isCreate = intent.action === 'create_event' && !options?.isRefinement;
  const capacity = extractExplicitCapacity(request);

  if (capacity.invalid) {
    throw new DraftInputError('Количество участников должно быть положительным числом.');
  }

  const parsedDate =
    isCreate || options?.isRefinement
      ? extractCreateDate(request, refDate)
      : extractEditNewDate(request, refDate);

  if (parsedDate.invalid) {
    throw new DraftInputError(
      'Некорректная дата. Проверьте день, месяц и год (например, 31 декабря 2026).',
    );
  }

  const parsedTimes = extractExplicitTimeRange(request);
  const explicitPrice = extractExplicitPrice(request);

  const explicitTitle =
    isCreate && settingChanges.template === undefined && registrationText === undefined
      ? extractExplicitEventTitle(request, venueNames)
      : undefined;

  const intentMatchesRelativeWeekday =
    parsedDate.kind === 'relative' &&
    Boolean(intent.date) &&
    rawStartInMinutes === undefined &&
    (parsedDate.weekday === undefined ||
      new Date(`${intent.date}T12:00:00Z`).getUTCDay() === parsedDate.weekday);

  const effectiveDate =
    parsedDate.kind === 'calendar'
      ? (parsedDate.date ?? intent.date ?? undefined)
      : intentMatchesRelativeWeekday
        ? (intent.date ?? parsedDate.date ?? undefined)
        : (parsedDate.date ?? intent.date ?? undefined);
  const effectiveStartTime = parsedTimes.startTime ?? intent.startTime ?? undefined;
  const effectiveEndTime = parsedTimes.endTime ?? intent.endTime ?? undefined;

  const explicitEndDate =
    intent.endDate ??
    (parsedTimes.overnight && effectiveDate ? nextCalendarDate(effectiveDate) : undefined);

  const settings = typeof base.settings === 'object' && base.settings !== null ? base.settings : {};

  const values: Record<string, unknown> = {
    ...base,
    ...(registrationText === undefined ? {} : { registrationText }),
    ...(effectiveDate ? { date: effectiveDate, endDate: explicitEndDate ?? effectiveDate } : {}),
    ...(explicitEndDate ? { endDate: explicitEndDate } : {}),
    settings: {
      ...settings,
      ...(effectiveStartTime ? { startTime: effectiveStartTime } : {}),
      ...(effectiveEndTime ? { endTime: effectiveEndTime } : {}),
      ...settingChanges,
      ...(settingChanges.price === undefined && explicitPrice !== undefined
        ? { price: explicitPrice }
        : {}),
      ...(settingChanges.min === undefined && capacity.min !== undefined
        ? { min: capacity.min }
        : {}),
      ...(settingChanges.max === undefined && capacity.max !== undefined
        ? { max: capacity.max }
        : {}),
      ...(settingChanges.template === undefined && explicitTitle !== undefined
        ? { template: explicitTitle }
        : {}),
    },
  };
  const explicit = values.settings as Record<string, unknown>;

  if (patch.location && !intent.venueRef) {
    if (
      !request.toLocaleLowerCase().includes(patch.location.toLocaleLowerCase()) ||
      (patch.address && !request.toLocaleLowerCase().includes(patch.address.toLocaleLowerCase()))
    ) {
      throw new DraftInputError('Уточните точное название или адрес места.');
    }

    delete values.venueId;
    values.venue = patch.location;
    values.oneOffVenue = {
      name: patch.location,
      address: patch.address ?? patch.location,
      aliases: [],
      parking: '',
      contact: '',
      defaults: {},
    };
  }

  // Only allow relative startInMinutes when the user actually wrote a relative start phrase ("через час", "in an hour")
  // and did NOT supply an explicit calendar date or clock time.
  const allowStartInMinutes =
    rawStartInMinutes !== undefined &&
    hasRelativeStartPhrase(request) &&
    !parsedDate.date &&
    !parsedTimes.startTime;

  // Only apply durationMinutes when an explicit end time was NOT already given.
  const allowDurationMinutes = rawDurationMinutes !== undefined && !effectiveEndTime;

  let start: Date | undefined;

  if (allowStartInMinutes) {
    start = new Date(Date.parse(referenceTime) + rawStartInMinutes * 60000);

    if (!Number.isFinite(start.getTime())) {
      throw new DraftInputError('Уточните время начала.');
    }

    values.date = torontoDate(start);
    values.endDate = values.date;
    explicit.startTime = torontoTime(start);
  } else if (
    allowDurationMinutes &&
    typeof values.date === 'string' &&
    typeof explicit.startTime === 'string'
  ) {
    start = new Date(torontoInstant(values.date, explicit.startTime));
  }

  if (allowDurationMinutes) {
    if (!start) {
      throw new DraftInputError('Во сколько начать событие? Укажите время или «через час».');
    }

    const end = new Date(start.getTime() + rawDurationMinutes * 60000);

    values.endDate = torontoDate(end);
    explicit.endTime = torontoTime(end);
    // Never encode an ambiguous fall-back clock as a different instant.
    torontoInstant(String(values.date), String(explicit.startTime));
    torontoInstant(String(values.endDate), String(explicit.endTime));
  }

  return values;
}
