import { parseEventIntent, type EventIntent } from '../src/ai/eventIntent';
import {
  parseSettings,
  resolveEventDate,
  torontoInstant,
} from '../src/features/events/eventDraftValues';
import { validateNickname } from '../src/features/profiles/playerProfileService';

const base = {
  venueRef: null,
  eventRef: null,
  date: null,
  endDate: null,
  startTime: null,
  endTime: null,
  missing: null,
};

const patches: { action: EventIntent['action']; patch: Record<string, unknown> }[] = [
  { action: 'set_nickname', patch: { profilePatch: { nickname: 'Vesper' } } },
  { action: 'notify_attendees', patch: { broadcast: { text: 'Hello' } } },
  { action: 'attendance_query', patch: { attendanceQuery: { kind: 'summary', page: 0 } } },
  { action: 'attendance', patch: { attendance: { kind: 'register' } } },
  { action: 'create_event', patch: { eventPatch: { max: 3 } } },
  { action: 'update_defaults', patch: { settingsPatch: { price: 1 } } },
  { action: 'save_venue', patch: { venuePatch: { name: 'Hall' } } },
  { action: 'create_organisation', patch: { setup: { name: 'Club' } } },
  {
    action: 'set_notifications',
    patch: { notificationPatch: { minimum_reached: { enabled: true } } },
  },
  { action: 'set_pins', patch: { pinPatch: { registration: true } } },
  { action: 'list_events', patch: { discovery: { past: false, page: 0, search: '' } } },
];

it.each(patches)(
  'accepts a single supported $action patch and rejects every mixed pair',
  ({ action, patch }) => {
    expect(parseEventIntent({ ...base, action, ...patch })).toMatchObject({ action, ...patch });

    for (const other of patches) {
      if (other.patch !== patch) {
        expect(() => parseEventIntent({ ...base, action, ...patch, ...other.patch })).toThrow(
          'ai_invalid_response',
        );
        expect(() =>
          parseEventIntent({ ...base, action: 'clarify', ...patch, ...other.patch }),
        ).toThrow('ai_invalid_response');
      }
    }
  },
);

it('accepts Unicode nicknames at the character limit while rejecting controls and overlong input', () => {
  for (const character of ['Ж', 'é', '😀', '界']) {
    expect(validateNickname(`  ${character.repeat(40)}  `)).toBe(character.repeat(40));
    expect(() => validateNickname(character.repeat(41))).toThrow();
  }

  for (const control of ['\n', '\r', '\t', '\u0000', '\u202e', '\u200b']) {
    expect(() => validateNickname(`User${control}Name`)).toThrow();
  }
});

it('checks numeric settings at valid limits and rejects nonfinite, fractional or inconsistent values', () => {
  for (const price of [0, 0.01, 19.99, 100000]) {
    expect(parseSettings({ price })).toEqual({ price });
  }

  for (const price of [-0.01, 0.001, Infinity, NaN, 100000.01]) {
    expect(() => parseSettings({ price })).toThrow();
  }

  for (const max of [0, -1, 1.5, Infinity, 2147483648]) {
    expect(() => parseSettings({ max })).toThrow();
  }

  expect(parseSettings({ min: 1, max: 1 })).toEqual({ min: 1, max: 1 });
  expect(() => parseSettings({ min: 2, max: 1 })).toThrow();
});

it.each([2026, 2027, 2028, 2029, 2030])(
  'rejects DST gaps/repeated times and accepts adjacent Toronto hours in %s',
  (year) => {
    const march = new Date(Date.UTC(year, 2, 1)).getUTCDay();
    const november = new Date(Date.UTC(year, 10, 1)).getUTCDay();
    const spring = `${year}-03-${String(8 + ((7 - march) % 7)).padStart(2, '0')}`;
    const fall = `${year}-11-${String(1 + ((7 - november) % 7)).padStart(2, '0')}`;

    expect(() => torontoInstant(spring, '02:30')).toThrow();
    expect(() => torontoInstant(fall, '01:30')).toThrow();
    expect(torontoInstant(spring, '01:30')).toBe(`${spring}T06:30:00.000Z`);
    expect(torontoInstant(spring, '03:30')).toBe(`${spring}T07:30:00.000Z`);
    expect(torontoInstant(fall, '00:30')).toBe(`${fall}T04:30:00.000Z`);
    expect(torontoInstant(fall, '02:30')).toBe(`${fall}T07:30:00.000Z`);
  },
);

it('round-trips every valid month/day in a leap year and rolls inferred dates across year boundaries', () => {
  for (let month = 1; month <= 12; month++) {
    const last = new Date(Date.UTC(2028, month, 0)).getUTCDate();

    for (let day = 1; day <= last; day++) {
      const suffix = `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

      expect(resolveEventDate(`${day}.${month}`, '2028-01-01')).toBe(`2028-${suffix}`);
      expect(torontoInstant(`2028-${suffix}`, '12:00')).toMatch(/T1[67]:00:00\.000Z$/);
    }
  }

  expect(resolveEventDate('1.1', '2028-12-31')).toBe('2029-01-01');
  expect(resolveEventDate('29.2', '2029-01-01')).toBe('2032-02-29');
});
