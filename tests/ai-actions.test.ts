import { eventIntent, parseEventIntent } from '../src/ai/eventIntent';
import { toAdminAction } from '../src/features/administration/adminActions';

const empty = {
  venueRef: null,
  eventRef: null,
  date: null,
  endDate: null,
  startTime: null,
  endTime: null,
  missing: null,
};

it('assigns every supported wire action an internal owner without changing the wire object', () => {
  for (const action of eventIntent.shape.action.options) {
    const wire = Object.freeze(parseEventIntent({ ...empty, action }));
    const internal = toAdminAction(wire);
    const { family, ...unchanged } = internal;

    expect(family).toBeTruthy();
    expect(unchanged).toEqual(wire);
    expect(wire).not.toHaveProperty('family');
  }
});

it('preserves incomplete clarification, event references and exact reviewed text across internal dispatch', () => {
  const wire = parseEventIntent({
    ...empty,
    action: 'clarify',
    eventRef: 'E2',
    eventPatch: { payment: 'Exact payment & text', max: 7 },
    missing: 'change',
  });

  expect(toAdminAction(wire)).toEqual({ ...wire, family: 'clarification' });
  expect(toAdminAction(parseEventIntent({ ...empty, action: 'attendance_query' })).family).toBe(
    'question',
  );
  expect(toAdminAction(parseEventIntent({ ...empty, action: 'create_organisation' })).family).toBe(
    'setup',
  );
});
