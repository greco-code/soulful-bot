import type { EventIntent } from './eventIntent';
import type { AttendanceAction } from '../services/attendanceService';
import { DraftInputError } from '../services/eventDraftValues';

export function attendanceAction(
  input: NonNullable<EventIntent['attendance']>,
  admin: boolean,
  actorName: string,
  request: string,
): AttendanceAction {
  if (input.kind === 'manual_add' || input.kind === 'manual_remove') {
    if (
      !admin ||
      !input.name ||
      !request.toLocaleLowerCase().includes(input.name.toLocaleLowerCase()) ||
      /[\p{Cc}\p{Cf}]/u.test(input.name)
    ) {
      throw new DraftInputError(
        'Укажите точное имя участника. Управлять другими участниками может только администратор.',
      );
    }

    return { kind: input.kind, name: input.name.trim() };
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
