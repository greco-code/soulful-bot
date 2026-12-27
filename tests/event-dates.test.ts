import { resolveEventDate, torontoDate } from '../src/features/events/eventDraftValues';
import { applyFormInput, formHours } from '../src/features/administration/commands/adminFormValues';
import type { AdminForm } from '../src/features/administration/adminSessionService';

const hours = { startTime: '17:00', endTime: '22:00' };

it('uses the Toronto calendar date on either side of local midnight', () => {
  expect(torontoDate(new Date('2026-10-09T03:59:00Z'))).toBe('2026-10-08');
  expect(torontoDate(new Date('2026-10-09T04:00:00Z'))).toBe('2026-10-09');
});

it.each(['11.10', '11/10', '11-10', '2026-10-11'])(
  'resolves %s as day-first input and retains explicit ISO dates',
  (value) => {
    expect(resolveEventDate(value, '2026-10-08')).toBe('2026-10-11');
  },
);

it('rolls over the year and finds the next valid leap date', () => {
  expect(resolveEventDate('1.1', '2026-12-31')).toBe('2027-01-01');
  expect(resolveEventDate('29.02', '2026-10-08')).toBe('2028-02-29');
  expect(resolveEventDate('29.02', '2028-03-01')).toBe('2032-02-29');
  expect(resolveEventDate('2026-01-01', '2026-10-08')).toBe('2026-01-01');
});

it.each(['31.04', '30.02', '00.01', '1.13', '10/11/26', '10.11/12', '2026-02-29'])(
  'rejects impossible or ambiguous dates %s',
  (value) => {
    expect(() => resolveEventDate(value, '2026-10-08')).toThrow();
  },
);

it('resolves an end day/month relative to the start date across New Year', () => {
  const form: AdminForm = {
    kind: 'event',
    field: 'endDate',
    values: { date: '2026-12-31', settings: { startTime: '22:00', endTime: '02:00' } },
  };

  expect(applyFormInput(form, '1.1', {}, new Date('2026-10-08T16:00:00Z')).values.endDate).toBe(
    '2027-01-01',
  );
  expect(() => applyFormInput({ ...form, values: {} }, '1.1')).toThrow('начала');
});

it('keeps today before start and rejects a passed start without silently moving it to next year', () => {
  const form: AdminForm = { kind: 'event', field: 'date', values: {} };
  const before = new Date('2026-10-08T20:59:00Z');
  const atStart = new Date('2026-10-08T21:00:00Z');

  expect(applyFormInput(form, '8.10', hours, before).values).toEqual({
    date: '2026-10-08',
    endDate: '2026-10-08',
  });
  expect(() => applyFormInput(form, '8.10', hours, atStart)).toThrow('будущем');
});

it('validates same-day intervals, hours and DST at input without preventing started-event corrections', () => {
  const form: AdminForm = { kind: 'event', field: 'startTime', values: { date: '2026-10-09' } };
  const now = new Date('2026-10-08T16:00:00Z');

  expect(() => applyFormInput(form, '22:00', hours, now)).toThrow('дату окончания');
  expect(() => applyFormInput(form, '25:00', hours, now)).toThrow('ЧЧ:ММ');
  expect(() =>
    applyFormInput({ ...form, values: { date: '2027-03-14' } }, '02:30', hours, now),
  ).toThrow('переводе часов');
  expect(() =>
    applyFormInput({ ...form, values: { date: '2026-11-01' } }, '01:30', hours, now),
  ).toThrow('переводе часов');
  expect(
    applyFormInput({ ...form, kind: 'edit', values: { date: '2026-10-07' } }, '18:00', hours, now)
      .values.settings,
  ).toEqual({ startTime: '18:00' });
});

it('shows resolved venue hours and preserves explicit hours when selecting another venue', () => {
  const venues = [
    { id: 1, name: 'A', defaults: hours },
    { id: 2, name: 'B', defaults: { startTime: '18:00', endTime: '23:00' } },
  ];
  const form: AdminForm = { kind: 'event', field: null, values: { venueId: 2, venue: 'B' } };

  expect(formHours(form, hours, venues)).toEqual({ startTime: '18:00', endTime: '23:00' });
  expect(
    formHours(
      { ...form, values: { ...form.values, settings: { startTime: '19:00' } } },
      hours,
      venues,
    ),
  ).toEqual({ startTime: '19:00', endTime: '23:00' });
  expect(
    formHours(
      { ...form, kind: 'venue', values: { defaults: { startTime: '18:00' } } },
      hours,
      venues,
    ),
  ).toEqual({ startTime: '18:00', endTime: '22:00' });
});

it('allows correcting unrelated incomplete settings while resolving hours', () => {
  const form: AdminForm = {
    kind: 'event',
    field: 'max',
    values: { settings: { min: 25, max: 20 } },
  };

  expect(formHours(form, hours, [])).toEqual(hours);
  expect(applyFormInput(form, '30', hours).values.settings).toEqual({ min: 25, max: 30 });
});
