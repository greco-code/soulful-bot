import type { DraftActor } from './scope';
import { Context } from 'grammy';

import type {
  AdminSession,
  EventListPosition,
} from '../features/administration/adminSessionService';
import type { Destination } from '../features/organisations/organisationService';

export interface BotContext extends Context {
  freshMenu?: boolean;
  replaceMenu?: boolean;
  replacedMenuIds?: number[];
  resultNotice?: string;
  eventList?: EventListPosition | null;
  destination?: Destination;
  adminActor?: DraftActor;
  adminSession?: AdminSession;
}
