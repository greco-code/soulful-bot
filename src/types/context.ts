import type { DraftActor } from './scope';
import { Context } from 'grammy';

import type {
  AdminSession,
  EventListPosition,
} from '../features/administration/adminSessionService';
import type { Destination } from '../features/organisations/organisationService';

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
