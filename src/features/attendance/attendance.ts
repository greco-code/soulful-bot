import { pool } from '../../db/db';
import { AttendanceService } from './attendanceService';

export const attendance = new AttendanceService(pool);
