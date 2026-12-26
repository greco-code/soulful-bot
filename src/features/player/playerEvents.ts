import { pool } from '../../db/db';
import { PlayerEventService } from './playerEventService';

export const playerEvents = new PlayerEventService(pool);
