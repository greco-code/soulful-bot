import { pool } from '../../db/db';
import { BroadcastService } from './broadcastService';

export const broadcasts = new BroadcastService(pool);
