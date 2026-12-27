import { aiAttendance } from '../src/features/attendance/commands/aiAttendance';
import { attendanceReviews } from '../src/features/attendance/attendanceReviews';
import { attendance } from '../src/features/attendance/attendance';
import { interpretEvent } from '../src/ai/gemini';
import { context, message, user, botInfo } from './fixtures';
import { AiError } from '../src/ai/eventIntent';

import { attendanceAction } from '../src/features/attendance/attendanceIntent';

it('allows only self actions for participants and uses trusted Telegram names', () => {
  expect(attendanceAction({ kind: 'register' }, false, 'Telegram Name', 'Запиши меня')).toEqual({
    kind: 'register',
    name: 'Telegram Name',
  });
  expect(() =>
    attendanceAction({ kind: 'manual_remove', name: 'Vesper' }, false, 'Name', 'Удали Vesper'),
  ).toThrow();
});

it('requires an explicit bounded name for manual administration and never guesses people', () => {
  expect(
    attendanceAction({ kind: 'manual_add', name: 'Vesper' }, true, 'Admin', 'Добавь Vesper'),
  ).toEqual({ kind: 'manual_add', name: 'Vesper' });
  expect(() =>
    attendanceAction({ kind: 'manual_remove', name: 'Invented' }, true, 'Admin', 'Удали Vesper'),
  ).toThrow();
});

jest.mock('../src/ai/gemini', () => ({ interpretEvent: jest.fn() }));
const config = { apiKey: 'synthetic', model: 'gemini-3.5-flash-lite' };

const event = {
  id: 1,
  revision: 0,
  venue: 'Hall',
  starts_at: null,
  ends_at: null,
  chat_id: '-100123',
  topic_id: 5,
  message_id: 77,
};

function participant(text: string, replyId?: number) {
  const fixture = context({
    update_id: 1,
    message: {
      ...message,
      from: user,
      text,
      entities: [{ type: 'mention', offset: 0, length: 9 }],
      reply_to_message: replyId ? { ...message, message_id: replyId, from: botInfo } : undefined,
    },
  });

  fixture.ctx.adminSession = undefined;
  fixture.ctx.adminActor = undefined;
  fixture.ctx.destination = { ...fixture.ctx.destination!, purposes: ['registrations'] };

  return fixture;
}

beforeEach(() => {
  jest.mocked(attendanceReviews.get).mockResolvedValue(undefined);
  jest.mocked(attendanceReviews.events).mockResolvedValue([event]);
  jest.mocked(attendanceReviews.prepare).mockResolvedValue({
    id: 'review',
    request: 'Original',
    event_id: 1,
    event_revision: 0,
    message_id: null,
    target_id: null,
    action: { kind: 'register', name: 'Test' },
  });
  jest.mocked(interpretEvent).mockResolvedValue({
    action: 'attendance',
    attendance: { kind: 'register' },
    eventRef: 'E1',
    venueRef: null,
    date: null,
    endDate: null,
    startTime: null,
    endTime: null,
    missing: null,
  });
});
it('sends only scoped public event choices to AI and executes unambiguous self-registration immediately', async () => {
  const { ctx, telegram } = participant('@test_bot запиши меня', 77);

  await aiAttendance(config)(ctx, jest.fn());
  expect(interpretEvent).toHaveBeenCalledWith(
    config,
    expect.any(String),
    expect.objectContaining({ participantOnly: true, repliedEventRef: 'E1', venues: [] }),
  );
  expect(attendance.change).toHaveBeenCalledWith(
    expect.objectContaining({
      eventId: 1,
      actorId: 123,
      action: { kind: 'register', name: 'Test Player' },
    }),
  );
  expect(JSON.stringify(telegram.mock.calls)).not.toContain('Test · ');
});
it('rejects provider attempts to give participants administrator actions', async () => {
  jest.mocked(interpretEvent).mockResolvedValue({
    action: 'attendance',
    attendance: { kind: 'manual_remove', name: 'Vesper' },
    eventRef: 'E1',
    venueRef: null,
    date: null,
    endDate: null,
    startTime: null,
    endTime: null,
    missing: null,
  });
  await aiAttendance(config)(participant('@test_bot удали Vesper', 77).ctx, jest.fn());
  expect(attendanceReviews.prepare).not.toHaveBeenCalled();
  expect(attendance.change).not.toHaveBeenCalled();
});
it('confirms only the current actor/source reply without contacting AI, even if AI is disabled', async () => {
  jest.mocked(attendanceReviews.get).mockResolvedValue({
    id: 'review',
    request: 'Original',
    event_id: 1,
    event_revision: 0,
    message_id: '90',
    target_id: null,
    action: { kind: 'register', name: 'Test' },
  });
  jest
    .mocked(attendance.change)
    .mockResolvedValue({ status: 'changed', before: 0, after: 1, replayed: false });
  await aiAttendance(undefined)(participant('да', 90).ctx, jest.fn());
  expect(attendance.change).toHaveBeenCalledWith(
    expect.objectContaining({
      eventId: 1,
      requestKey: 'ai-attendance:review',
      review: expect.objectContaining({ messageId: 90 }),
    }),
  );
  expect(interpretEvent).not.toHaveBeenCalled();
});
it('rejects stale confirmation and keeps provider failures from changing attendance', async () => {
  jest.mocked(attendanceReviews.get).mockResolvedValue({
    id: 'review',
    request: 'Original',
    event_id: 1,
    event_revision: 0,
    message_id: '90',
    target_id: null,
    action: { kind: 'register', name: 'Test' },
  });
  await aiAttendance(config)(participant('да', 89).ctx, jest.fn());
  expect(attendance.change).not.toHaveBeenCalled();
  jest.mocked(interpretEvent).mockRejectedValue(new AiError('ai_quota'));
  await aiAttendance(config)(participant('@test_bot запиши меня', 77).ctx, jest.fn());
  expect(attendance.change).not.toHaveBeenCalled();
});

it('persists clarification context with inline event choices when multiple upcoming events exist and does not execute', async () => {
  jest
    .mocked(attendanceReviews.events)
    .mockResolvedValue([event, { ...event, id: 2, venue: 'Hall B', message_id: 78 }]);
  jest.mocked(interpretEvent).mockResolvedValue({
    action: 'attendance',
    attendance: { kind: 'register' },
    eventRef: null,
    venueRef: null,
    date: null,
    endDate: null,
    startTime: null,
    endTime: null,
    missing: null,
  });
  const { ctx, telegram } = participant('@test_bot запиши меня');

  await aiAttendance(config)(ctx, jest.fn());
  expect(attendanceReviews.prepare).toHaveBeenCalledWith(
    expect.anything(),
    expect.stringContaining('register'),
    undefined,
    undefined,
    undefined,
  );
  expect(attendance.change).not.toHaveBeenCalled();
  expect(JSON.stringify(telegram.mock.calls)).toContain('aiatt:e:review:1');
  expect(JSON.stringify(telegram.mock.calls)).toContain('aiatt:e:review:2');
});

it('does not trap administrator menu-form input in an older attendance question', async () => {
  const { ctx } = participant('18:00');
  const next = jest.fn();

  ctx.message!.chat = { id: 123, type: 'private', first_name: 'Test' };
  ctx.adminActor = { organisationId: 1, actorId: 123, chatId: 123, topicId: 0, privateChat: true };
  ctx.adminSession = {
    actor_id: '123',
    chat_id: '123',
    organisation_id: 1,
    token: 'token',
    revision: 1,
    form: { kind: 'event', field: 'startTime', values: {} },
    form_expires_at: new Date(),
  };
  jest.mocked(attendanceReviews.get).mockResolvedValue({
    id: 'review',
    request: 'Original',
    event_id: null,
    event_revision: null,
    message_id: '90',
    target_id: null,
    action: null,
  });
  await aiAttendance(config)(ctx, next);
  expect(attendanceReviews.cancel).toHaveBeenCalled();
  expect(next).toHaveBeenCalled();
  expect(interpretEvent).not.toHaveBeenCalled();
});
