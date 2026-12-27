import { DraftInputError } from '../../utils/input';
import type { EventIntent } from '../../ai/eventIntent';
import type { AttendanceAction } from './attendanceService';
import { parseNameAndGuests } from '../events/nlEventParser';

export function attendanceAction(
  input: NonNullable<EventIntent['attendance']>,
  admin: boolean,
  actorName: string,
  request: string,
): AttendanceAction {
  if (input.kind === 'manual_add' || input.kind === 'manual_remove') {
    if (!admin || !input.name || /[\p{Cc}\p{Cf}]/u.test(input.name)) {
      throw new DraftInputError(
        'Укажите точное имя участника. Управлять другими участниками может только администратор.',
      );
    }

    const parsed =
      input.kind === 'manual_add' ? parseNameAndGuests(input.name) : { name: input.name.trim() };
    const name = parsed.name.trim();
    const guests = input.kind === 'manual_add' ? (input.guests ?? parsed.guests) : undefined;

    if (!name || !request.toLocaleLowerCase('ru-RU').includes(name.toLocaleLowerCase('ru-RU'))) {
      throw new DraftInputError(
        'Укажите точное имя участника. Управлять другими участниками может только администратор.',
      );
    }

    if (guests !== undefined && (!Number.isInteger(guests) || guests < 1 || guests > 10)) {
      throw new DraftInputError('Количество гостей (+N) должно быть от 1 до 10.');
    }

    if (input.kind === 'manual_add') {
      return guests ? { kind: 'manual_add', name, guests } : { kind: 'manual_add', name };
    }

    return { kind: 'manual_remove', name };
  }

  if (input.name) {
    throw new DraftInputError(
      'Эта операция относится только к вашей записи, без имени другого участника.',
    );
  }

  return input.kind === 'register' || input.kind === 'add_guest'
    ? { kind: input.kind, name: actorName }
    : { kind: input.kind };
}
