import { Context } from 'grammy';
import type { DraftActor } from '../services/eventDraftService';
import type { AdminSession, EventListPosition } from '../services/adminSessionService';
import type { Destination } from '../services/organisationService';

// Extended context with validated data from middleware
export interface BotContext extends Context {
  freshMenu?: boolean;
  replaceMenu?: boolean;
  replacedMenuIds?: number[];
  resultNotice?: string;
  eventList?: EventListPosition | null;
  destination?: Destination;
  adminActor?: DraftActor;
  adminSession?: AdminSession;
  validatedUserId?: number;
  eventMessageId?: number;
  playerName?: string;
  notificationText?: string;
}
