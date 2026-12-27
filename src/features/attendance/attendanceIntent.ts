import { DraftInputError } from '../../utils/input';
import type { EventIntent } from '../../ai/eventIntent';
import type { AttendanceAction } from './attendanceService';
import { parseNameAndGuests, parseRemoveGuestsTarget } from '../events/nlEventParser';
import { isNameGroundedInRequest, normalizeRussianNameToNominative } from '../events/russianNames';

export function attendanceAction(
  input: NonNullable<EventIntent['attendance']>,
  admin: boolean,
  actorName: string,
  request: string,
  knownNames: readonly string[] = [],
): AttendanceAction {
  if (
    input.kind === 'manual_add' ||
    input.kind === 'manual_add_guests' ||
    input.kind === 'manual_remove'
  ) {
    if (!admin) {
      throw new DraftInputError('Управлять другими участниками может только администратор.');
    }

    if (!input.name || /[\p{Cc}\p{Cf}]/u.test(input.name)) {
      throw new DraftInputError('Укажите точное имя участника.');
    }

    const parsedRemove =
      input.kind === 'manual_remove' ? parseRemoveGuestsTarget(input.name) : null;

    const parsed =
      input.kind === 'manual_add'
        ? parseNameAndGuests(input.name)
        : (parsedRemove ?? { name: input.name.trim(), guests: undefined });
    const rawName = parsed.name.trim();

    const name = input.kind === 'manual_add' ? normalizeRussianNameToNominative(rawName) : rawName;

    const guests =
      input.guests ?? parsed.guests ?? (input.kind === 'manual_add_guests' ? 1 : undefined);

    const groundedInKnown = knownNames.some(
      (known) => isNameGroundedInRequest(rawName, known) || isNameGroundedInRequest(name, known),
    );

    if (
      !name ||
      (!isNameGroundedInRequest(rawName, request) &&
        !isNameGroundedInRequest(name, request) &&
        !groundedInKnown)
    ) {
      throw new DraftInputError('Укажите точное имя участника.');
    }

    if (guests !== undefined && (!Number.isInteger(guests) || guests < 1 || guests > 10)) {
      throw new DraftInputError('Количество гостей (+N) должно быть от 1 до 10.');
    }

    if (input.kind === 'manual_add') {
      return guests ? { kind: 'manual_add', name, guests } : { kind: 'manual_add', name };
    }

    if (input.kind === 'manual_add_guests') {
      return { kind: 'manual_add_guests', name, guests: guests ?? 1 };
    }

    return guests ? { kind: 'manual_remove', name, guests } : { kind: 'manual_remove', name };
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
