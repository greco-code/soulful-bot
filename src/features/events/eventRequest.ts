import { DraftInputError } from '../../utils/input';
import type { EventIntent } from '../../ai/eventIntent';
import { exactText } from './configuration';
import { torontoDate, torontoInstant } from './eventDraftValues';

const clock = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Toronto',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function localTime(instant: Date): string {
  const parts = Object.fromEntries(
    clock.formatToParts(instant).map((part) => [part.type, part.value]),
  );

  return `${parts.hour}:${parts.minute}`;
}

export function eventRequestValues(
  intent: EventIntent,
  base: Record<string, unknown>,
  referenceTime: string,
  request: string,
): Record<string, unknown> {
  const patch = intent.eventPatch ?? {};

  const {
    location: _location,
    address: _address,
    startInMinutes: _startInMinutes,
    durationMinutes: _durationMinutes,
    registrationText,
    ...settingChanges
  } = patch;

  exactText(settingChanges, request);
  exactText({ registrationText }, request);

  const settings = typeof base.settings === 'object' && base.settings !== null ? base.settings : {};

  const values: Record<string, unknown> = {
    ...base,
    ...(registrationText === undefined ? {} : { registrationText }),
    ...(intent.date ? { date: intent.date, endDate: intent.endDate ?? intent.date } : {}),
    ...(intent.endDate ? { endDate: intent.endDate } : {}),
    settings: {
      ...settings,
      ...(intent.startTime ? { startTime: intent.startTime } : {}),
      ...(intent.endTime ? { endTime: intent.endTime } : {}),
      ...settingChanges,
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

  let start: Date | undefined;

  if (patch.startInMinutes !== undefined) {
    start = new Date(Date.parse(referenceTime) + patch.startInMinutes * 60000);

    if (!Number.isFinite(start.getTime())) {
      throw new DraftInputError('Уточните время начала.');
    }

    values.date = torontoDate(start);
    values.endDate = values.date;
    explicit.startTime = localTime(start);
  } else if (
    patch.durationMinutes !== undefined &&
    typeof values.date === 'string' &&
    typeof explicit.startTime === 'string'
  ) {
    start = new Date(torontoInstant(values.date, explicit.startTime));
  }

  if (patch.durationMinutes !== undefined) {
    if (!start) {
      throw new DraftInputError('Во сколько начать событие? Укажите время или «через час».');
    }

    const end = new Date(start.getTime() + patch.durationMinutes * 60000);

    values.endDate = torontoDate(end);
    explicit.endTime = localTime(end);
    // Never encode an ambiguous fall-back clock as a different instant.
    torontoInstant(String(values.date), String(explicit.startTime));
    torontoInstant(String(values.endDate), String(explicit.endTime));
  }

  return values;
}
