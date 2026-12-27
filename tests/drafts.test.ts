import {
  resolveSettings,
  torontoInstant,
  renderEvent,
  parseSettings,
  parseVenue,
} from '../src/features/events/eventDraftValues';

const defaults = {
  startTime: '17:00',
  endTime: '22:00',
  price: 20,
  currency: 'CAD',
  payment: 'Synthetic payment instructions',
  min: 12,
  max: 20,
  template: 'Вечер в {{venue}} — {{date}}',
};

const venue = {
  name: 'Test Hall',
  aliases: ['hall'],
  address: '1 Test Street',
  parking: 'Use visitor parking',
  contact: '@test_contact',
  defaults: { price: 25 },
};

it('uses venue defaults only for hours and keeps financial settings organisation-wide with event overrides', () => {
  expect(resolveSettings(defaults, venue.defaults, { price: 0 })).toMatchObject({
    price: 0,
    max: 20,
  });
  expect(
    resolveSettings(defaults, { price: 25, payment: 'Old venue payment', startTime: '18:00' }, {}),
  ).toMatchObject({ price: 20, payment: defaults.payment, startTime: '18:00' });
});
it('requires missing details instead of inventing payment or venue instructions', () => {
  expect(() => resolveSettings({}, {}, {})).toThrow('время начала');
  expect(() => resolveSettings({ ...defaults, payment: undefined }, {}, {})).toThrow(
    'текст оплаты',
  );
  expect(() => parseVenue({ name: 'Hall', aliases: [], address: '1 Test' })).toThrow('паркинг');
});

it('rejects new financial venue defaults but retains the legacy parser for already-reviewed configuration drafts', () => {
  expect(() => parseVenue(venue)).toThrow('только время начала и окончания');
  expect(parseVenue(venue, true).defaults).toEqual({ price: 25 });
  expect(
    parseVenue({ ...venue, defaults: { startTime: '18:00', endTime: '23:00' } }).defaults,
  ).toEqual({ startTime: '18:00', endTime: '23:00' });
});
it.each(['2026-02-30', 'next Sunday', '04/10/2026'])(
  'rejects ambiguous or invalid date %s',
  (date) => {
    expect(() => torontoInstant(date, '17:00')).toThrow();
  },
);
it('converts Toronto wall time correctly in summer and winter without relying on host timezone', () => {
  expect(torontoInstant('2026-10-04', '17:00')).toBe('2026-10-04T21:00:00.000Z');
  expect(torontoInstant('2026-12-04', '17:00')).toBe('2026-12-04T22:00:00.000Z');
});
it('asks for a different time during nonexistent and repeated DST hours', () => {
  expect(() => torontoInstant('2026-03-08', '02:30')).toThrow();
  expect(() => torontoInstant('2026-11-01', '01:30')).toThrow();
});
it('rejects unknown settings, template tokens, invalid currency, fractional capacities and reversed limits', () => {
  for (const input of [
    { shell: 'rm' },
    { currency: 'xx' },
    { max: 1.5 },
    { template: '{{secret}}' },
    { price: -1 },
  ]) {
    expect(() => parseSettings(input)).toThrow();
  }

  expect(() => resolveSettings(defaults, {}, { min: 21 })).toThrow();
});
it('renders all supplied details as plain text, without a seeded roster or interpreting nested template tokens', () => {
  const result = renderEvent({
    venue: { ...venue, name: '<Hall>{{date}}' },
    settings: defaults,
    date: '2026-10-04',
    endDate: '2026-10-04',
    startsAt: '2026-10-04T21:00:00.000Z',
    endsAt: '2026-10-05T02:00:00.000Z',
  });

  expect(result).toContain('<Hall>{{date}}');
  expect(result).toContain('Synthetic payment instructions');
  expect(result).toContain('4 октября 2026, 5:00 PM — 4 октября 2026, 10:00 PM');
  expect(result).not.toContain('America/Toronto');
  expect(result).not.toContain('Предварительный состав');
});
