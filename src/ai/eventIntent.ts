import { z } from 'zod';

const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .nullable();

const time = z
  .string()
  .regex(/^\d{2}:\d{2}$/)
  .nullable();

export const eventIntent = z.strictObject({
  action: z.enum(['create_event', 'edit_event', 'clarify', 'unsupported']),
  venueRef: z
    .string()
    .regex(/^V[1-9]\d{0,2}$/)
    .nullable(),
  eventRef: z
    .string()
    .regex(/^E[1-9]\d{0,2}$/)
    .nullable(),
  date,
  endDate: date,
  startTime: time,
  endTime: time,
  missing: z.enum(['venue', 'date', 'event', 'change']).nullable(),
});

export type EventIntent = z.infer<typeof eventIntent>;

export interface EventChoices {
  today: string;
  venues: { ref: string; name: string; aliases: string[] }[];
  events: { ref: string; venue: string | null; startsAt: string | null; endsAt: string | null }[];
  repliedEventRef: string | null;
}

export class AiError extends Error {
  constructor(
    public readonly code:
      'ai_quota' | 'ai_unavailable' | 'ai_invalid_response' | 'ai_configuration',
  ) {
    super(code);
  }
}

export function parseEventIntent(value: unknown): EventIntent {
  const parsed = eventIntent.safeParse(value);

  if (!parsed.success) {
    throw new AiError('ai_invalid_response');
  }

  return parsed.data;
}
