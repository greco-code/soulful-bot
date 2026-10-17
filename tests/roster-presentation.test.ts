import { renderRoster } from '../src/features/delivery/rosterPresentation';
import { updateEventDescription } from '../src/features/events/legacyQueries';
import { database } from './setup';

it('rejects oversized legacy description edits before any database mutation', async () => {
  database.query.mockClear();
  await expect(
    updateEventDescription(
      7,
      'x'.repeat(2501),
      { organisationId: 1, actorId: 123, chatId: -100123, topicId: 5 },
      10,
    ),
  ).rejects.toThrow('2500');
  expect(database.query).not.toHaveBeenCalled();
});

it('fits 25 long names beside the full event description without changing totals or guest grouping', () => {
  const rows = Array.from({ length: 25 }, (_, i) => ({
    name: 'A'.repeat(100),
    username: 'user',
    guest: i === 1,
  }));
  const result = renderRoster('x'.repeat(2500), rows);

  expect(result.length).toBeLessThanOrEqual(4096);
  expect(result).toContain('x'.repeat(2500));
  expect(result).toContain('└─');
  expect(result).toContain('<b>Всего участников: 25</b>');
  expect(result.split('\n').filter((line) => /^\d+\.|^   └─/.test(line))).toHaveLength(25);
});

it('preserves normal names, optional usernames and HTML escaping', () => {
  expect(
    renderRoster('Payment <details>', [{ name: '<George>', username: 'george', guest: false }]),
  ).toContain('1. &lt;George&gt; (@george)');
});

it('bounds very large rosters with an accurate remainder and full total', () => {
  const body = renderRoster(
    'Event',
    Array.from({ length: 1000 }, () => ({ name: '😀'.repeat(100), username: '', guest: false })),
  );

  expect(body.length).toBeLessThanOrEqual(4096);
  expect(body).toContain('Ещё участников:');
  expect(body).toContain('<b>Всего участников: 1000</b>');
  expect(body).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
});
