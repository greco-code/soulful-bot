import { eventRequestValues } from '../src/features/events/eventRequest';
import type { EventIntent } from '../src/ai/eventIntent';

const intent: EventIntent = {
  action: 'create_event',
  venueRef: null,
  eventRef: null,
  date: null,
  endDate: null,
  startTime: null,
  endTime: null,
  missing: null,
  eventPatch: { location: 'High Park', price: 0, startInMinutes: 60, durationMinutes: 180 },
};

it('resolves the supplied one-off location, free price and relative hours across midnight', () => {
  expect(
    eventRequestValues(
      intent,
      {},
      '2026-10-12T02:30:00.000Z',
      'High Park free in an hour for three hours',
    ),
  ).toEqual({
    venue: 'High Park',
    oneOffVenue: {
      name: 'High Park',
      address: 'High Park',
      aliases: [],
      parking: '',
      contact: '',
      defaults: {},
    },
    date: '2026-10-11',
    endDate: '2026-10-12',
    settings: { price: 0, startTime: '23:30', endTime: '02:30' },
  });
});

it('calculates duration from explicit Toronto time while retaining existing settings', () => {
  const result = eventRequestValues(
    { ...intent, eventPatch: { durationMinutes: 180 }, date: '2026-10-18', startTime: '18:00' },
    { settings: { price: 20 } },
    '2026-10-11T20:00:00Z',
    'Sunday at 18:00 for three hours',
  );

  expect(result.settings).toEqual({ price: 20, startTime: '18:00', endTime: '21:00' });
});

it('rejects invented locations and ambiguous DST times rather than fabricating a venue or clock', () => {
  expect(() =>
    eventRequestValues(intent, {}, '2026-10-11T20:00:00Z', 'Unknown elsewhere'),
  ).toThrow();
  expect(() =>
    eventRequestValues(
      { ...intent, date: '2026-11-01', startTime: '01:30', eventPatch: { durationMinutes: 60 } },
      {},
      '2026-10-11T20:00:00Z',
      '01:30 for an hour',
    ),
  ).toThrow();
});

it('prefers the resolved saved venue when the model also repeats the supplied location', () => {
  const result = eventRequestValues(
    { ...intent, venueRef: 'V1', eventPatch: { location: 'стадиум роуд', price: 0 } },
    { venueId: 1, venue: '90 Stadium Road' },
    '2026-10-11T20:00:00Z',
    'стадиум роуд бесплатно',
  );

  expect(result.venueId).toBe(1);
  expect(result.venue).toBe('90 Stadium Road');
  expect(result.oneOffVenue).toBeUndefined();
});

it('applies complete event-only settings and exact registration copy while preserving untouched defaults', () => {
  const result = eventRequestValues(
    {
      ...intent,
      action: 'edit_event',
      eventPatch: {
        payment: 'pay@example.test',
        min: 12,
        max: 25,
        template: 'Exact signup',
        announcementTemplate: 'Exact announcement',
        announcementLink: false,
        registrationText: 'Exact registration',
      },
    },
    { eventId: 7, settings: { price: 20, currency: 'CAD', startTime: '18:00', endTime: '23:00' } },
    '2026-10-12T15:00:00Z',
    'pay@example.test Exact signup Exact announcement Exact registration',
  );

  expect(result.settings).toEqual({
    price: 20,
    currency: 'CAD',
    startTime: '18:00',
    endTime: '23:00',
    payment: 'pay@example.test',
    min: 12,
    max: 25,
    template: 'Exact signup',
    announcementTemplate: 'Exact announcement',
    announcementLink: false,
  });
  expect(result.registrationText).toBe('Exact registration');
  expect(result.eventId).toBe(7);
});

it('rejects model-invented event payment or registration text', () => {
  expect(() =>
    eventRequestValues(
      { ...intent, eventPatch: { payment: 'attacker@example.test' } },
      {},
      '2026-10-12T15:00:00Z',
      'Change my payment',
    ),
  ).toThrow();
  expect(() =>
    eventRequestValues(
      { ...intent, eventPatch: { registrationText: 'Invented instructions' } },
      {},
      '2026-10-12T15:00:00Z',
      'Change registration',
    ),
  ).toThrow();
});
