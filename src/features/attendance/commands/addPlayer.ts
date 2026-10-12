import { BotContext } from '../../../types/index';
import { changeManualAttendance } from './admin/attendance';

export const addPlayerCommand = (ctx: BotContext) => changeManualAttendance(ctx, 'manual_add');
