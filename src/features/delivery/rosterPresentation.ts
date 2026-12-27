import { escapeHtml } from '../../utils/escapeHtml';
import { MessageText } from '../../const/index';
import { normalizeLegacyScheduleHeader } from '../events/eventPresentation';

interface RosterName {
  name: string;
  username: string;
  guest: boolean;
}

function shorten(value: string, limit: number): string {
  if (value.length <= limit) {
    return value;
  }

  let result = '';

  for (const character of value) {
    if (result.length + character.length > limit - 1) {
      break;
    }

    result += character;
  }

  return `${result}…`;
}

export function renderRoster(
  description: string,
  rows: RosterName[],
  maxAttendees?: number,
  closed = false,
): string {
  const closedHeader = closed ? '🏁 <b>Игра завершена</b>\n\n' : '';
  const normalizedDescription = normalizeLegacyScheduleHeader(description).trim();
  const header = `${normalizedDescription}\n\n${MessageText.AttendeeList}\n`;

  const total =
    maxAttendees !== undefined
      ? `Всего участников: ${rows.length}/${maxAttendees}`
      : `Всего участников: ${rows.length}`;
  const closedNote = closed ? '\n\n🔒 Запись закрыта' : '';
  const budget = 4000 - closedHeader.length - header.length - total.length - closedNote.length - 2;

  if (budget < 100) {
    throw new Error('Event description leaves insufficient room for the attendee list');
  }

  let index = 0;

  const names = rows.map((row) => ({
    ...row,
    prefix: row.guest ? '   ↳ ' : `${++index}. `,
    name: row.name.replace(/\s+/g, ' '),
  }));

  const full = names.map(
    (row) => `${row.prefix}${row.name}${row.username ? ` (@${row.username})` : ''}`,
  );
  let lines = full;

  if (full.join('\n').length > budget) {
    const count = Math.min(names.length, Math.floor((budget - 50) / 24));
    const visible = names.slice(0, count);
    const remainder = rows.length - count;
    const note = remainder ? `\n… Ещё участников: ${remainder}` : '';
    const prefixLength = visible.reduce((length, row) => length + row.prefix.length, 0);

    const limit = Math.floor(
      (budget - note.length - prefixLength - Math.max(0, count - 1)) / Math.max(1, count),
    );

    lines = visible.map((row) => `${row.prefix}${shorten(row.name, limit)}`);

    if (note) {
      lines.push(note.trimStart());
    }
  }

  const listBody = lines.length ? lines.map(escapeHtml).join('\n') : 'Пока никого нет';

  return `${closedHeader}${escapeHtml(header)}${listBody}\n\n<b>${total}</b>${closedNote}`;
}
