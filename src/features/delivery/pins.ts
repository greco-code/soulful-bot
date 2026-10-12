import { pool } from '../../db/db';
import { PinService } from './pinService';

export const pins = new PinService(pool);
