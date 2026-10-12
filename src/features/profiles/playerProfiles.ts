import { pool } from '../../db/db';
import { PlayerProfileService } from './playerProfileService';

export const playerProfiles = new PlayerProfileService(pool);
