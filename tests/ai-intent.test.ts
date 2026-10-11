import { parseEventIntent } from '../src/ai/eventIntent';
import { readAiConfig } from '../src/config/config';

const action = {
  action: 'create_event',
  venueRef: 'V1',
  eventRef: null,
  date: '2026-10-18',
  endDate: null,
  startTime: null,
  endTime: null,
  missing: null,
};

it('accepts only bounded event interpretation without granting model-controlled identity or configuration', () => {
  expect(parseEventIntent(action)).toEqual(action);

  for (const patch of [
    { organisationId: 2 },
    { actorId: 10 },
    { payment: 'evil' },
    { sql: 'delete' },
    { action: 'shell' },
    { venueRef: 'https://example.com' },
  ]) {
    expect(() => parseEventIntent({ ...action, ...patch })).toThrow('ai_invalid_response');
  }
});

it('keeps AI optional and rejects moving aliases or paid models without printing keys', () => {
  expect(readAiConfig({})).toBeUndefined();
  expect(readAiConfig({ GEMINI_API_KEY: 'synthetic-test-key' })).toEqual({
    apiKey: 'synthetic-test-key',
    model: 'gemini-3.5-flash-lite',
  });
  expect(() =>
    readAiConfig({ GEMINI_API_KEY: 'synthetic-test-key', GEMINI_MODEL: 'gemini-flash-latest' }),
  ).toThrow('pinned free-tier');
  expect(
    readAiConfig({ GEMINI_API_KEY: 'synthetic-test-key', GEMINI_MODEL: 'gemini-3.8-flash' })?.model,
  ).toBe('gemini-3.8-flash');
});
