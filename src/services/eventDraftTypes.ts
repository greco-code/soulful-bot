import type { EventSnapshot, Venue, Settings } from './eventDraftValues';
import type { Destination } from './organisationService';
import type { NotificationSettings } from './notificationSettings';
import type { PinSettings } from './pinService';

export type EventPayload = {
  snapshot: EventSnapshot;
  registration: Destination;
  announcements: Destination[];
  notifications?: NotificationSettings;
  pins?: PinSettings;
  registrationText?: string;
};

export type DraftPayload =
  | { kind: 'defaults'; settings: Partial<Settings> }
  | { kind: 'venue'; venue: Venue }
  | { kind: 'event' | 'edit'; event: EventPayload };

export interface Preview {
  id: string;
  text: string;
}

export interface PreparedDraft {
  payload: DraftPayload;
  preview: string;
  targetEventId: number | null;
  eventRevision: number | null;
}
