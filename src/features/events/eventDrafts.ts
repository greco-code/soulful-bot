import { pool } from '../../db/db';
import { EventDraftService } from './eventDraftService';

export const eventDrafts = new EventDraftService(pool);
