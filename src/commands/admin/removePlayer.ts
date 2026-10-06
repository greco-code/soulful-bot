import { BotContext } from '../../types';
import { changeManualAttendance } from './attendance';

export const removePlayerCommand = (ctx: BotContext) =>
  changeManualAttendance(ctx, 'manual_remove');
