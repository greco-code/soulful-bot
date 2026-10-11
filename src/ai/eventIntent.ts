import { z } from 'zod';

const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .nullable();

const time = z
  .string()
  .regex(/^\d{2}:\d{2}$/)
  .nullable();

const hours = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

const settingsPatch = z.strictObject({
  startTime: hours.optional(),
  endTime: hours.optional(),
  price: z.number().min(0).max(100000).optional(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional(),
  payment: z.string().min(1).max(500).optional(),
  min: z.number().int().positive().optional(),
  max: z.number().int().positive().optional(),
  template: z.string().max(500).optional(),
  announcementTemplate: z.string().min(1).max(1500).optional(),
  announcementLink: z.boolean().optional(),
});

const venuePatch = z.strictObject({
  name: z.string().min(1).max(100).optional(),
  address: z.string().min(1).max(200).optional(),
  parking: z.string().max(500).optional(),
  contact: z.string().max(100).optional(),
  aliases: z.array(z.string().min(1).max(100)).max(20).optional(),
  inheritHours: z
    .array(z.enum(['startTime', 'endTime']))
    .max(2)
    .optional(),
  startTime: hours.optional(),
  endTime: hours.optional(),
});

export const eventIntent = z.strictObject({
  action: z.enum([
    'create_event',
    'edit_event',
    'save_venue',
    'update_defaults',
    'show_venues',
    'show_defaults',
    'clarify',
    'unsupported',
  ]),
  settingsPatch: settingsPatch.nullable().optional(),
  venuePatch: venuePatch.nullable().optional(),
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
