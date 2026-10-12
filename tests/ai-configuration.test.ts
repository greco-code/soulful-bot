import { configurationChange } from '../src/features/events/configuration';
import { parseEventIntent } from '../src/ai/eventIntent';
import type { EventIntent } from '../src/ai/eventIntent';

const base: EventIntent = {
  action: 'save_venue',
  venueRef: 'V1',
  eventRef: null,
  date: null,
  endDate: null,
  startTime: null,
  endTime: null,
  missing: null,
};

const saved = {
  revision: 3,
  defaults: { payment: 'Local private text' },
  destinations: [],
  venues: [
    {
      id: 1,
      name: 'Hall',
      aliases: ['Club room'],
      address: '1 Saved Road',
      parking: 'Visitor spaces',
      contact: '@saved',
      defaults: { startTime: '17:00', endTime: '22:00' },
    },
  ],
};

it('creates an explicitly named/addressed venue without fabricating optional instructions', () => {
  const proposal = configurationChange(
    {
      ...base,
      venueRef: null,
      venuePatch: { name: 'New Hall', address: '2 New Road', startTime: '18:00' },
    },
    saved,
    'Add New Hall at 2 New Road, start at 6 pm',
  );

  expect(proposal).toEqual({
    kind: 'venue',
    values: {
      name: 'New Hall',
      address: '2 New Road',
      parking: '',
      contact: '',
      aliases: [],
      defaults: { startTime: '18:00' },
    },
  });
});

it('preserves exact requested template/payment text and leaves unchanged settings absent', () => {
  const template = 'Записываемся!\n\n{{venue}} · {{date}}';
  const values = { template, payment: 'payments@example.test' };

  expect(
    configurationChange(
      { ...base, action: 'update_defaults', venueRef: null, settingsPatch: values },
      saved,
      `Set payment to payments@example.test and template:\n${template}`,
    ).values,
  ).toEqual(values);
});

it('allows explicit clearing and venue-hour inheritance without discarding unrelated details', () => {
  const proposal = configurationChange(
    { ...base, venuePatch: { parking: '', inheritHours: ['startTime'] } },
    saved,
    'Clear parking and use organisation start time',
  );

  expect(proposal.values).toMatchObject({
    address: '1 Saved Road',
    parking: '',
    contact: '@saved',
    defaults: { endTime: '22:00' },
  });
  expect(proposal.values.defaults).not.toHaveProperty('startTime');
  expect(() =>
    configurationChange({ ...base, venuePatch: { parking: '' } }, saved, 'Set time to 6 pm'),
  ).toThrow('явно');
});

it('rejects mixed actions, venue renaming/collision and contradictory hours', () => {
  const intents: EventIntent[] = [
    { ...base, date: '2099-10-18', venuePatch: { startTime: '18:00' } },
    { ...base, settingsPatch: { price: 25 } },
    { ...base, venuePatch: { name: 'Renamed Hall' } },
    { ...base, venueRef: null, venuePatch: { name: 'Club room', address: '2 New Road' } },
    { ...base, venuePatch: { startTime: '18:00', inheritHours: ['startTime'] } },
  ];

  for (const intent of intents) {
    expect(() => configurationChange(intent, saved, 'Renamed Hall Club room 2 New Road')).toThrow();
  }
});

it('rejects nested routing, identity, SQL, payment-at-venue fields and invalid hours', () => {
  for (const patch of [
    { settingsPatch: { organisationId: 2 } },
    { settingsPatch: { sql: 'DROP TABLE events' } },
    { venuePatch: { payment: 'Wrong scope' } },
    { venuePatch: { startTime: '25:00' } },
  ]) {
    expect(() => parseEventIntent({ ...base, ...patch })).toThrow('ai_invalid_response');
  }
});
