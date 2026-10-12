import { pool } from '../../db/db';
import { EventDiscoveryService } from './eventDiscoveryService';

export const eventDiscovery = new EventDiscoveryService(pool);
