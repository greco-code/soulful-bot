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

const notification = z.strictObject({
  enabled: z.boolean().optional(),
  destinationRefs: z
    .array(z.string().regex(/^D[1-9]\d{0,2}$/))
    .max(40)
    .optional(),
});

export const eventIntent = z.strictObject({
  profilePatch: z
    .strictObject({ nickname: z.string().min(1).max(40) })
    .nullable()
    .optional(),
  broadcast: z
    .strictObject({ text: z.string().min(1).max(1500).nullable().optional() })
    .nullable()
    .optional(),
  attendanceQuery: z
    .strictObject({
      kind: z.enum(['summary', 'roster', 'history', 'cancellations']),
      page: z.number().int().min(0).max(100000),
    })
    .nullable()
    .optional(),
  attendance: z
    .strictObject({
      kind: z.enum([
        'register',
        'unregister',
        'add_guest',
        'remove_guest',
        'manual_add',
        'manual_add_guests',
        'manual_remove',
      ]),
      name: z.string().min(1).max(100).optional(),
      guests: z.number().int().min(1).max(50).optional(),
      allUpcoming: z.boolean().optional(),
    })
    .nullable()
    .optional(),
  eventPatch: z
    .strictObject({
      location: z.string().min(1).max(100).optional(),
      address: z.string().min(1).max(200).optional(),
      ...settingsPatch.omit({ startTime: true, endTime: true }).shape,
      registrationText: z.string().max(2500).optional(),
      startInMinutes: z.number().int().min(1).max(10080).optional(),
      durationMinutes: z.number().int().min(1).max(10080).optional(),
      autoRegisterCreator: z.boolean().optional(),
      autoRegisterGuests: z.number().int().min(1).max(50).optional(),
    })
    .nullable()
    .optional(),
  action: z.enum([
    'create_event',
    'attendance',
    'attendance_query',
    'notify_attendees',
    'show_profile',
    'set_nickname',
    'clear_nickname',
    'edit_event',
    'cancel_event',
    'save_venue',
    'delete_venue',
    'update_defaults',
    'show_venues',
    'show_defaults',
    'list_events',
    'show_event',
    'publication_status',
    'publish_event',
    'show_notifications',
    'set_notifications',
    'show_pins',
    'set_pins',
    'list_organisations',
    'select_organisation',
    'create_organisation',
    'list_admins',
    'add_org_admin',
    'remove_org_admin',
    'list_destinations',
    'bind_destination',
    'unbind_destination',
    'greeting',
    'clarify',
    'unsupported',
  ]),
  setup: z
    .strictObject({
      organisationRef: z
        .string()
        .regex(/^O[1-9]\d{0,2}$/)
        .optional(),
      userRef: z
        .string()
        .regex(/^(self|U[1-9]\d{0,2})$/)
        .optional(),
      userId: z
        .string()
        .regex(/^[1-9]\d{0,14}$/)
        .optional(),
      name: z.string().min(1).max(100).optional(),
      destinationRef: z
        .string()
        .regex(/^(current|D[1-9]\d{0,2})$/)
        .optional(),
      purposes: z
        .array(z.enum(['registrations', 'announcements', 'admin', 'notifications']))
        .min(1)
        .max(4)
        .optional(),
      isPrivate: z.boolean().optional(),
    })
    .nullable()
    .optional(),
  deliveryScope: z.enum(['org', 'event']).nullable().optional(),
  notificationPatch: z
    .strictObject({
      announcement: notification.optional(),
      minimum_reached: notification.optional(),
      below_minimum: notification.optional(),
    })
    .nullable()
    .optional(),
  pinPatch: z
    .strictObject({
      registration: z.boolean().nullable().optional(),
      announcement: z.boolean().nullable().optional(),
    })
    .nullable()
    .optional(),
  discovery: z
    .strictObject({
      past: z.boolean(),
      page: z.number().int().min(0).max(100000),
      search: z.string().max(100),
    })
    .nullable()
    .optional(),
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
  participantOnly?: boolean;
  profileOnly?: boolean;
  now?: string;
  actor?: { name: string; nickname: string | null; username: string | null };
  recentTurns?: { user: string; botAction: string; eventRefHint?: string | null }[];
  organisations?: { ref: string; name: string }[];
  people?: { ref: string; name: string; username: string | null; admin: boolean }[];
  currentChat?: { name: string; topic: boolean };
  appAdmin?: boolean;
  destinations?: { ref: string; name: string; purposes: string[]; isPrivate: boolean }[];
  today: string;
  venues: { ref: string; name: string; aliases: string[] }[];
  events: {
    ref: string;
    venue: string | null;
    date?: string | null;
    startTime?: string | null;
    endTime?: string | null;
    startsAt: string | null;
    endsAt: string | null;
    cancelled?: boolean;
    hosts?: string[];
  }[];
  repliedEventRef: string | null;
  contextEventRef?: string | null;
  defaultVenueRef?: string;
}

export class AiError extends Error {
  constructor(
    public readonly code:
      | 'ai_quota'
      | 'ai_rate_limited'
      | 'ai_unavailable'
      | 'ai_invalid_response'
      | 'ai_configuration',
  ) {
    super(code);
  }
}

export function parseEventIntent(value: unknown): EventIntent {
  const parsed = eventIntent.safeParse(value);

  if (!parsed.success) {
    throw new AiError('ai_invalid_response');
  }

  const intent = parsed.data;

  if (
    [
      intent.profilePatch,
      intent.broadcast,
      intent.attendanceQuery,
      intent.attendance,
      intent.eventPatch,
      intent.settingsPatch,
      intent.venuePatch,
      intent.setup,
      intent.notificationPatch,
      intent.pinPatch,
      intent.discovery,
    ].filter((value) => value !== null && value !== undefined).length > 1 ||
    (intent.profilePatch && !['set_nickname', 'clarify'].includes(intent.action)) ||
    (intent.broadcast && !['notify_attendees', 'clarify'].includes(intent.action)) ||
    (intent.settingsPatch && !['update_defaults', 'clarify'].includes(intent.action)) ||
    (intent.venuePatch && !['save_venue', 'clarify'].includes(intent.action)) ||
    (intent.attendanceQuery &&
      (!['attendance_query', 'clarify'].includes(intent.action) ||
        intent.attendance ||
        intent.eventPatch ||
        intent.setup ||
        intent.settingsPatch ||
        intent.venuePatch ||
        intent.date ||
        intent.endDate ||
        intent.startTime ||
        intent.endTime ||
        intent.venueRef)) ||
    (intent.attendance &&
      (!['attendance', 'clarify'].includes(intent.action) ||
        (intent.attendance.allUpcoming && intent.attendance.kind !== 'unregister'))) ||
    (intent.eventPatch && !['create_event', 'edit_event', 'clarify'].includes(intent.action)) ||
    ((intent.eventPatch?.autoRegisterCreator !== undefined ||
      intent.eventPatch?.autoRegisterGuests !== undefined) &&
      !['create_event', 'clarify'].includes(intent.action)) ||
    (intent.action === 'greeting' &&
      Boolean(
        intent.eventRef ||
        intent.venueRef ||
        intent.date ||
        intent.endDate ||
        intent.startTime ||
        intent.endTime ||
        intent.deliveryScope ||
        intent.profilePatch ||
        intent.broadcast ||
        intent.attendanceQuery ||
        intent.attendance ||
        intent.eventPatch ||
        intent.settingsPatch ||
        intent.venuePatch ||
        intent.setup ||
        intent.notificationPatch ||
        intent.pinPatch ||
        intent.discovery,
      )) ||
    (intent.setup &&
      ![
        'list_organisations',
        'select_organisation',
        'create_organisation',
        'list_admins',
        'add_org_admin',
        'remove_org_admin',
        'list_destinations',
        'bind_destination',
        'unbind_destination',
        'clarify',
      ].includes(intent.action)) ||
    (intent.action !== 'set_notifications' && intent.notificationPatch) ||
    (intent.action !== 'set_pins' && intent.pinPatch) ||
    (intent.action !== 'list_events' && intent.discovery) ||
    (intent.deliveryScope &&
      !['set_notifications', 'show_notifications', 'set_pins', 'show_pins', 'clarify'].includes(
        intent.action,
      ))
  ) {
    throw new AiError('ai_invalid_response');
  }

  return intent;
}
