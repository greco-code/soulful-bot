import { Context } from 'grammy';
import type { Destination } from '../services/organisationService';

// Extended context with validated data from middleware
export interface BotContext extends Context {
    destination?: Destination;
    validatedUserId?: number;
    eventMessageId?: number;
    playerName?: string;
    notificationText?: string;
}

