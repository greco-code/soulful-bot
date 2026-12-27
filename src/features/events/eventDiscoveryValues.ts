import type { EventCard, HistoryOperation } from './eventDiscoveryService';

export function eventCutoff(event: {
  starts_at?: Date | null;
  ends_at?: Date | null;
}): Date | null {
  return event.ends_at ?? event.starts_at ?? null;
}

export function isEventEnded(
  event: { starts_at?: Date | null; ends_at?: Date | null },
  now = Date.now(),
): boolean {
  const cutoff = eventCutoff(event);

  return cutoff !== null && cutoff.getTime() <= now;
}

export function eventLabel(
  event: Pick<EventCard, 'starts_at' | 'ends_at' | 'venue' | 'description' | 'cancelled'>,
  multiline = false,
): string {
  const ended = !event.cancelled && isEventEnded(event);

  const prefix = event.cancelled
    ? multiline
      ? '🚫 Отменена\n'
      : '🚫 [Отменена] '
    : ended
      ? multiline
        ? '🏁 Завершена\n'
        : '🏁 [Завершена] '
      : '';

  if (!event.starts_at || !event.ends_at) {
    return `${prefix}Дата не указана — ${event.description.split('\n')[0].slice(0, 80)}`;
  }

  const date = event.starts_at.toLocaleDateString('ru-RU', {
    timeZone: 'America/Toronto',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

  const time = (value: Date) =>
    value.toLocaleTimeString('ru-RU', {
      timeZone: 'America/Toronto',
      hour: '2-digit',
      minute: '2-digit',
    });

  const sameDay =
    event.starts_at.toLocaleDateString('en-CA', { timeZone: 'America/Toronto' }) ===
    event.ends_at.toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });

  const end = sameDay
    ? time(event.ends_at)
    : `${event.ends_at.toLocaleDateString('ru-RU', { timeZone: 'America/Toronto', day: 'numeric', month: 'long' })}, ${time(event.ends_at)}`;

  return multiline
    ? `${prefix}🗓 ${date}\n📍 ${event.venue || 'Площадка не указана'}\n🕐 ${time(event.starts_at)}–${end}`
    : `${prefix}${date} — ${event.venue || 'Площадка не указана'} — ${time(event.starts_at)}–${end}`;
}

export function historyText(rows: HistoryOperation[]): string {
  const labels: Record<string, string> = {
    register: '🟢 Запись',
    unregister: '🔴 Отмена записи',
    add_guest: '🟢 Добавление гостя',
    remove_guest: '🔴 Удаление гостя',
    manual_add: '🟢 Добавлено администратором',
    manual_remove: '🔴 Удалено администратором',
  };

  return (
    rows
      .map((row) => {
        const actor = [
          row.actor_name || 'Участник',
          row.actor_username ? `(@${row.actor_username})` : '',
        ]
          .filter(Boolean)
          .join(' ');
        const date = row.created_at.toLocaleString('ru-RU', { timeZone: 'America/Toronto' });

        return `${labels[row.action] || 'Изменение'}\n${date}\nИнициатор: ${actor}\n${row.names.map((name) => `  • ${name}`).join('\n')}`;
      })
      .join('\n\n') || 'Записей нет.'
  );
}
