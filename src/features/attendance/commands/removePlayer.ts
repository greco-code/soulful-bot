import { BotContext } from '../../../types/index';
import { changeManualAttendance } from './admin/attendance';

export const removePlayerCommand = (ctx: BotContext) =>
  changeManualAttendance(ctx, 'manual_remove');
