import { MessageText } from '../../../const/index';
import type { AttendanceAction, AttendanceResult } from '../attendanceService';

export function attendanceMessage(
  result: AttendanceResult,
  action: AttendanceAction['kind'],
): string {
  switch (result.status) {
    case 'already_registered':
      return MessageText.AlreadyRegistered;
    case 'not_registered':
      return action === 'add_guest' ? MessageText.NotRegisteredForGuest : MessageText.NotRegistered;
    case 'full':
      return result.maxAttendees !== undefined
        ? `Места закончились (${result.before}/${result.maxAttendees}).`
        : MessageText.EventFull;
    case 'no_guest':
      return MessageText.NoGuestToRemove;
    case 'already_present':
      return MessageText.PlayerAlreadyInList;
    case 'not_present':
      return MessageText.PlayerNotInList;
    case 'ambiguous':
      return 'Несколько участников с таким именем. Удаление отменено: нужно уточнить участника.';
    case 'changed':
      if (action === 'unregister') {
        const guestsRemoved = result.before - result.after - 1;

        if (guestsRemoved > 0) {
          return `Запись и ваши гости (+${guestsRemoved}) отменены.`;
        }
      }

      return {
        register: MessageText.RSVPConfirmed,
        unregister: MessageText.RSVCanceled,
        add_guest: MessageText.GuestAdded,
        remove_guest: MessageText.GuestRemoved,
        manual_add: MessageText.PlayerAdded,
        manual_add_guests: MessageText.GuestAdded,
        manual_remove: MessageText.PlayerRemoved,
      }[action];
  }
}
