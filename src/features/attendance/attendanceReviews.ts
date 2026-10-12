import { pool } from '../../db/db';
import { AttendanceReviewService } from './attendanceReviewService';

export const attendanceReviews = new AttendanceReviewService(pool);
