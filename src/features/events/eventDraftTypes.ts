import type { EventSnapshot, Venue, Settings } from './eventDraftValues';
import type { Destination } from '../organisations/organisationService';
import type { NotificationSettings } from '../delivery/notificationSettings';
import type { PinSettings } from '../delivery/pinService';

export type EventPayload = {
  snapshot: EventSnapshot;
  registration: Destination;
  announcements: Destination[];
  notifications?: NotificationSettings;
  pins?: PinSettings;
  registrationText?: string;
  cancelled?: boolean;
  cancelledAt?: string;
  buttons_closed?: boolean;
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

export interface DraftRow {
  id: string;
  payload: DraftPayload;
  settings_revision: number;
  confirmed_at: Date | null;
  event_id: number | null;
  expired: boolean;
  target_event_id: number | null;
  event_revision: number | null;
}
