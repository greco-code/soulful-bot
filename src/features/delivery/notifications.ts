import { pool } from '../../db/db';
import { NotificationService } from './notificationService';

export const notifications = new NotificationService(pool);
