import { pool } from '../../db/db';
import { AdminSessionService } from './adminSessionService';

export const adminSessions = new AdminSessionService(pool);
