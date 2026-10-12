import { parseEventIntent } from '../src/ai/eventIntent';

const base = {
  action: 'edit_event',
  eventRef: 'E1',
  venueRef: null,
  date: null,
  endDate: null,
  startTime: null,
  endTime: null,
  missing: null,
};

it.each([
  { ...base, sql: 'DROP TABLE events' },
  { ...base, action: 'execute_shell', command: 'rm -rf /' },
  { ...base, eventPatch: { max: -1 } },
  { ...base, eventPatch: { payment: 'new' }, settingsPatch: { payment: 'different' } },
  { ...base, action: 'show_defaults', settingsPatch: { price: 0 } },
  { ...base, action: 'create_event', venuePatch: { name: 'Injected venue' } },
  {
    ...base,
    action: 'clarify',
    setup: { userId: '123' },
    attendance: { kind: 'manual_remove', name: 'Vesper' },
  },
  { ...base, eventRef: 'another-organisation-event-123' },
  { ...base, eventPatch: { registrationText: 'x'.repeat(2501) } },
  { ...base, setup: { appAdmin: true } },
])('rejects hostile or conflicting action arguments %# before dispatch', (value) => {
  expect(() => parseEventIntent(value)).toThrow('ai_invalid_response');
});

it('allows only the explicit per-event patch rather than converting it to an organisation mutation', () => {
  expect(
    parseEventIntent({ ...base, eventPatch: { max: 25, payment: 'explicit@example.test' } }),
  ).toMatchObject({
    action: 'edit_event',
    eventPatch: { max: 25, payment: 'explicit@example.test' },
  });
});
