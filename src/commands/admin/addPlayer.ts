import { BotContext } from '../../types';
import { changeManualAttendance } from './attendance';

export const addPlayerCommand = (ctx: BotContext) => changeManualAttendance(ctx, 'manual_add');
