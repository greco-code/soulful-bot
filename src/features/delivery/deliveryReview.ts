import { DraftInputError } from '../../utils/input';
import type { NotificationSettings } from './notificationSettings';
import type { PinKind } from './pinService';

export interface ReviewRevision {
  settingsRevision: number;
  eventRevision: number | null;
}

type ReviewScope = ReviewRevision & { eventId: number | null; text: string };

export type DeliveryReview = ReviewScope &
  (
    | { kind: 'notifications'; patch: NotificationSettings }
    | { kind: 'pins'; patch: Partial<Record<PinKind, boolean | null>> }
    | { kind: 'publish'; eventId: number }
    | { kind: 'broadcast'; eventId: number; id: string }
    | { kind: 'cancel'; eventId: number }
    | { kind: 'delete_venue'; eventId: null; venueId: number; venueName: string }
  );

export function requireReviewRevision(
  expected: ReviewRevision | undefined,
  settingsRevision: number,
  eventRevision: number | null,
): void {
  if (
    expected &&
    (expected.settingsRevision !== settingsRevision || expected.eventRevision !== eventRevision)
  ) {
    throw new DraftInputError('Настройки или событие изменились. Запросите новый предпросмотр.');
  }
}
