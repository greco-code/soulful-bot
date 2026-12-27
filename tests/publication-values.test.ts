import { GrammyError } from 'grammy';
import {
  registrationLink,
  classifySendError,
  isMissingMessage,
  registrationKeyboard,
} from '../src/features/delivery/publicationValues';
import {
  parseSettings,
  resolveSettings,
  renderAnnouncement,
} from '../src/features/events/eventDraftValues';

it('builds signup links for root posts and topics without exposing invite links', () => {
  expect(registrationLink('-10012345', 0, 77)).toBe('https://t.me/c/12345/77');
  expect(registrationLink('-10012345', 5, 77)).toBe('https://t.me/c/12345/5/77');
  expect(registrationLink('12345', 0, 77)).toBeNull();
  expect(registrationLink('-12345', 0, 77)).toBeNull();
});
it('retains legacy attendance callback payloads on the first published message', () => {
  expect(
    registrationKeyboard(7)
      .inline_keyboard.flat()
      .map((button) => ('callback_data' in button ? button.callback_data : '')),
  ).toEqual(['add:7', 'remove:7', 'addGuest:7', 'removeGuest:7']);
});

function error(code: number, description: string, retry_after?: number) {
  return new GrammyError(
    'test',
    { ok: false, error_code: code, description, parameters: { retry_after } },
    'sendMessage',
    {},
  );
}

it('distinguishes definite rejections, rate limits and uncertain outcomes', () => {
  expect(classifySendError(error(403, 'Forbidden'))).toMatchObject({
    state: 'failed',
    code: 'telegram_403',
  });
  expect(classifySendError(error(429, 'Too Many Requests', 10))).toMatchObject({
    state: 'failed',
    retryAfter: 10,
  });
  expect(classifySendError(error(500, 'Server error')).state).toBe('uncertain');
  expect(classifySendError(new Error('timeout')).state).toBe('uncertain');
});
it('only treats a known Telegram missing-message error as deletion', () => {
  expect(isMissingMessage(error(400, 'Bad Request: message to edit not found'))).toBe(true);
  expect(isMissingMessage(error(403, 'Forbidden'))).toBe(false);
  expect(isMissingMessage(new Error('message to edit not found'))).toBe(false);
});
it('validates announcement templates separately and respects a disabled optional link', () => {
  expect(
    parseSettings({
      announcementTemplate: 'Открыта запись {{date}}: {{venue}}',
      announcementLink: false,
    }),
  ).toEqual({
    announcementTemplate: 'Открыта запись {{date}}: {{venue}}',
    announcementLink: false,
  });
  expect(() => parseSettings({ announcementTemplate: '{{payment}}' })).toThrow();
  expect(() => parseSettings({ announcementLink: 'yes' })).toThrow();

  const settings = resolveSettings(
    {
      startTime: '17:00',
      endTime: '22:00',
      price: 20,
      currency: 'CAD',
      payment: 'Test',
      min: 2,
      max: 20,
    },
    {},
    { announcementTemplate: '<{{venue}}> on {{date}}', announcementLink: false },
  );

  expect(
    renderAnnouncement({
      venue: {
        name: 'A & B',
        address: 'Test',
        aliases: [],
        parking: '',
        contact: '',
        defaults: {},
      },
      settings,
      date: '2099-10-04',
      endDate: '2099-10-04',
      startsAt: '',
      endsAt: '',
    }),
  ).toBe('<A & B> on 4 октября 2099');
});
