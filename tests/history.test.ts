import { historyText } from '../src/features/events/eventDiscoveryValues';

it('renders historical names and groups guests without internal actor IDs', () => {
  const result = historyText([
    {
      id: '1',
      action: 'unregister',
      actor_name: 'George',
      actor_username: 'george',
      created_at: new Date('2026-10-08T20:00Z'),
      names: ['George', "George's +1", "George's +1"],
    },
  ]);

  expect(result).toContain('George (@george)');
  expect(result).toContain('🔴 Отмена записи');
  expect(result.match(/Отмена записи/g)).toHaveLength(1);
  expect(result.match(/George's \+1/g)).toHaveLength(2);
  expect(
    historyText([
      {
        id: '2',
        action: 'manual_remove',
        actor_name: null,
        actor_username: null,
        created_at: new Date(),
        names: ['<b>Player</b>'],
      },
    ]),
  ).toContain('Инициатор: Участник');
});

it.each([
  ['register', '🟢 Запись'],
  ['add_guest', '🟢 Добавление гостя'],
  ['manual_add', '🟢 Добавлено администратором'],
  ['remove_guest', '🔴 Удаление гостя'],
  ['manual_remove', '🔴 Удалено администратором'],
  ['unknown', 'Изменение'],
])('uses the correct attendance direction for %s', (action, label) => {
  expect(
    historyText([
      {
        id: '1',
        action,
        actor_name: 'George',
        actor_username: null,
        created_at: new Date('2026-10-11T16:00Z'),
        names: ['Player'],
      },
    ]),
  ).toContain(label);
});
