import type { PoolClient } from 'pg';
import type { DraftActor } from '../../types/scope';
import { DraftInputError, object, keys, text, integer } from '../../utils/input';
import type { EventPayload, PreparedDraft } from './eventDraftTypes';
import type { Destination } from '../organisations/organisationService';
import {
  normalizeLegacyScheduleHeader,
  refreshScheduleHeader,
  settingsSummary,
  venueSummary,
} from './eventPresentation';
import { renderEventDraftPreview } from './eventDraftPreview';
import { parsePins, pinKinds, pinConfiguration, type PinSettings } from '../delivery/pinService';
import {
  notificationConfiguration,
  notificationPolicy,
  parseNotifications,
  notificationKinds,
  type NotificationSettings,
} from '../delivery/notificationSettings';
import { registrationLink } from '../delivery/publicationValues';
import {
  unavailable,
  parseSettings,
  parseVenue,
  venueHours,
  resolveSettings,
  resolveEventDate,
  validateSchedule,
  torontoInstant,
  renderEvent,
  renderAnnouncement,
  type Venue,
  type Settings,
  type EventSnapshot,
} from './eventDraftValues';

interface EditableEvent {
  id: number;
  revision: number;
  snapshot: EventPayload | null;
  chat_id: string;
  topic_id: number;
  notification_settings: NotificationSettings;
  description: string;
  max_attendees: number;
}

function withoutScheduleLines(text: string): string {
  return text
    .split('\n')
    .filter((line) => !line.startsWith('🕐 '))
    .join('\n')
    .trim();
}

function matchesGeneratedRegistration(description: string, saved: EventPayload): boolean {
  const rendered = renderEvent(saved.snapshot);
  const stored = normalizeLegacyScheduleHeader(description);
  const expected = normalizeLegacyScheduleHeader(rendered);

  if (description === rendered || stored === expected) {
    return true;
  }

  return withoutScheduleLines(stored) === withoutScheduleLines(expected);
}

export function currentRegistrationText(
  description: string,
  saved: EventPayload,
): string | undefined {
  if (matchesGeneratedRegistration(description, saved)) {
    return undefined;
  }

  return description;
}

const RESETTABLE_DEFAULTS = new Set(['template', 'announcementTemplate', 'announcementLink']);

export function prepareSettingsDraft(input: unknown, defaults: Partial<Settings>): PreparedDraft {
  const raw = object(input);
  const cleaned: Record<string, unknown> = {};
  const resetKeys: string[] = [];

  for (const [key, value] of Object.entries(raw)) {
    if (value === null && RESETTABLE_DEFAULTS.has(key)) {
      resetKeys.push(key);
    } else {
      cleaned[key] = value;
    }
  }

  const settings = parseSettings(cleaned);
  const merged: Record<string, unknown> = { ...defaults, ...settings };

  for (const key of resetKeys) {
    delete merged[key];
  }

  const payload = {
    kind: 'defaults' as const,
    settings: parseSettings(merged),
  };

  return {
    payload,
    preview: `Новые параметры клуба:\n${settingsSummary(payload.settings)}`,
    targetEventId: null,
    eventRevision: null,
  };
}

export function prepareVenueDraft(input: unknown): PreparedDraft {
  const venue = parseVenue(input);

  return {
    payload: { kind: 'venue', venue },
    preview: `Сохранить/заменить площадку:\n${venueSummary(venue)}`,
    targetEventId: null,
    eventRevision: null,
  };
}

async function resolveVenue(
  client: PoolClient,
  organisationId: number,
  data: Record<string, unknown>,
  existing: EventPayload | null,
  kind: 'event' | 'edit',
): Promise<Venue> {
  // Defaults apply only to new events with no explicit saved or one-off venue.
  if (
    kind === 'event' &&
    data.venue === undefined &&
    data.venueId === undefined &&
    data.oneOffVenue === undefined
  ) {
    const org = await client.query<{ default_venue_id: number | null }>(
      'SELECT default_venue_id FROM organisations WHERE id=$1',
      [organisationId],
    );
    const defaultVenueId = org.rows[0]?.default_venue_id;

    if (defaultVenueId) {
      data = { ...data, venueId: defaultVenueId };
    }
  }

  const selector =
    data.venue === undefined && data.venueId !== undefined
      ? ''
      : data.venue === undefined && existing
        ? existing.snapshot.venue.name.toLocaleLowerCase('en-CA')
        : text(data.venue, 'площадку', 100).toLocaleLowerCase('en-CA');

  const venues = (
    await client.query<Venue & { id: number }>(
      'SELECT id, name, aliases, address, parking, contact, defaults FROM venues WHERE organisation_id = $1',
      [organisationId],
    )
  ).rows;

  const chosenId = data.venueId === undefined ? undefined : integer(data.venueId, 'venueId');

  const matches = venues.filter((venue) =>
    chosenId !== undefined
      ? venue.id === chosenId
      : [venue.name, venue.address, ...venue.aliases].some(
          (value) => value.toLocaleLowerCase('en-CA') === selector,
        ),
  );

  const oneOffVenue = data.oneOffVenue === undefined ? undefined : parseVenue(data.oneOffVenue);

  if (
    oneOffVenue &&
    (chosenId !== undefined || oneOffVenue.name.toLocaleLowerCase('en-CA') !== selector)
  ) {
    throw new DraftInputError(
      'Укажите одно место: сохранённую площадку или место только для этого события.',
    );
  }

  const keepVenue =
    existing &&
    !oneOffVenue &&
    data.venueId === undefined &&
    (data.venue === undefined ||
      selector === existing.snapshot.venue.name.toLocaleLowerCase('en-CA'));

  if (!oneOffVenue && !keepVenue && matches.length !== 1) {
    throw new DraftInputError(
      'Площадка не найдена или название неоднозначно. Укажите уникальное сохранённое имя.',
    );
  }

  const chosenVenue = oneOffVenue ?? (keepVenue && existing ? existing.snapshot.venue : matches[0]);
  const venue = { ...chosenVenue, defaults: venueHours(chosenVenue.defaults) };

  return venue;
}

function prepareSnapshot(input: {
  defaults: Partial<Settings>;
  venue: Venue;
  data: Record<string, unknown>;
  existing: EventPayload | null;
  savedEvent: EditableEvent | undefined;
}): EventSnapshot {
  const { defaults, venue, data, existing, savedEvent } = input;

  const settings = resolveSettings(
    defaults,
    venue.defaults,
    parseSettings({
      ...(existing?.snapshot.settings ?? {}),
      ...(savedEvent ? { max: savedEvent.max_attendees } : {}),
      ...object(data.settings ?? {}),
    }),
  );
  const date = resolveEventDate(text(data.date ?? existing?.snapshot.date, 'дату начала'));

  const endDate =
    data.endDate === undefined
      ? data.date === undefined
        ? (existing?.snapshot.endDate ?? date)
        : date
      : resolveEventDate(text(data.endDate, 'дату окончания'), date);
  const startsAt = torontoInstant(date, settings.startTime);
  const endsAt = torontoInstant(endDate, settings.endTime);

  validateSchedule(
    startsAt,
    endsAt,
    !existing || Date.parse(existing.snapshot.startsAt) > Date.now(),
  );

  return {
    presentationVersion: 3,
    venue,
    settings,
    date,
    endDate,
    startsAt,
    endsAt,
  };
}

async function resolveDestinations(
  client: PoolClient,
  input: {
    actor: DraftActor;
    kind: 'event' | 'edit';
    data: Record<string, unknown>;
    savedEvent: EditableEvent | undefined;
  },
) {
  const { actor, kind, data, savedEvent } = input;

  const destinations = (
    await client.query<Destination>(
      'SELECT * FROM destinations WHERE organisation_id = $1 ORDER BY id',
      [actor.organisationId],
    )
  ).rows;
  const candidates = destinations.filter((d) => d.purposes.includes('registrations'));

  const registration = savedEvent
    ? candidates.find((d) => d.chat_id === savedEvent.chat_id && d.topic_id === savedEvent.topic_id)
    : data.registrationId === undefined
      ? candidates.length === 1
        ? candidates[0]
        : undefined
      : candidates.find((d) => d.id === integer(data.registrationId, 'registrationId'));

  if (!registration) {
    throw new DraftInputError('Выберите чат регистрации для этой игры.');
  }

  if (kind === 'edit' && data.pins !== undefined) {
    throw new DraftInputError('Закрепление изменяйте отдельными переключателями.');
  }

  const pins: PinSettings = {};
  const pinInput = parsePins(data.pins ?? {});

  for (const pinKind of pinKinds) {
    if (typeof pinInput[pinKind] === 'boolean') {
      pins[pinKind] = pinInput[pinKind];
    }
  }

  if (kind === 'edit' && data.notifications !== undefined) {
    throw new DraftInputError('Уведомления изменяйте отдельными переключателями.');
  }

  const notificationOverrides = parseNotifications(
    data.notifications ?? savedEvent?.notification_settings ?? {},
  );

  for (const kind of notificationKinds) {
    for (const id of notificationOverrides[kind]?.destinationIds ?? []) {
      if (
        !destinations.some(
          (d) =>
            d.id === id &&
            d.purposes.includes(kind === 'announcement' ? 'announcements' : 'notifications') &&
            (kind === 'announcement' || d.is_private),
        )
      ) {
        throw new DraftInputError('Недопустимое назначение уведомлений.');
      }
    }
  }

  let announcements = destinations.filter((d) => d.purposes.includes('announcements'));

  if (data.announcementIds !== undefined) {
    if (!Array.isArray(data.announcementIds)) {
      throw new DraftInputError('announcementIds: список ID.');
    }

    const ids = [...new Set(data.announcementIds.map((id) => integer(id, 'announcementId')))];

    if (ids.some((id) => !announcements.some((d) => d.id === id))) {
      throw new DraftInputError('Назначение анонса недоступно.');
    }

    notificationOverrides.announcement = {
      ...notificationOverrides.announcement,
      destinationIds: ids,
    };
    announcements = announcements.filter((d) => ids.includes(d.id));
  }

  const notifications = await notificationConfiguration(client, actor.organisationId);

  const announcementPolicy = notificationPolicy(
    notifications.defaults,
    notificationOverrides,
    'announcement',
  );

  announcements = announcements.filter(
    (destination) =>
      announcementPolicy.enabled &&
      (!announcementPolicy.destinationIds ||
        announcementPolicy.destinationIds.includes(destination.id)),
  );

  return { destinations, registration, pins, notificationOverrides, announcements, notifications };
}

export async function prepareEventDraft(
  client: PoolClient,
  context: {
    actor: DraftActor;
    kind: 'event' | 'edit';
    input: unknown;
    defaults: Partial<Settings>;
  },
): Promise<PreparedDraft> {
  const { actor, kind, input, defaults } = context;
  let targetEventId: number | null = null;
  let eventRevision: number | null = null;

  const data = object(input);
  let existing: EventPayload | null = null;
  let savedEvent: EditableEvent | undefined;

  if (kind === 'edit') {
    targetEventId = integer(data.eventId, 'eventId');
    savedEvent = (
      await client.query<EditableEvent>(
        'SELECT * FROM events WHERE id=$1 AND organisation_id=$2 FOR UPDATE',
        [targetEventId, actor.organisationId],
      )
    ).rows[0];

    if (!savedEvent || data.revision !== savedEvent.revision) {
      throw unavailable();
    }

    existing = savedEvent.snapshot;
    eventRevision = savedEvent.revision;
  }

  keys(data, [
    'venue',
    'venueId',
    'oneOffVenue',
    'date',
    'endDate',
    'registrationId',
    'announcementIds',
    'settings',
    'notifications',
    'pins',
    'eventId',
    'revision',
    'registrationText',
  ]);

  const venue = await resolveVenue(client, actor.organisationId, data, existing, kind);
  const snapshot = prepareSnapshot({ defaults, venue, data, existing, savedEvent });
  const { settings } = snapshot;

  const { destinations, registration, pins, notificationOverrides, announcements, notifications } =
    await resolveDestinations(client, { actor, kind, data, savedEvent });

  let registrationText =
    data.registrationText === undefined
      ? savedEvent && existing
        ? currentRegistrationText(savedEvent.description, existing)
        : undefined
      : text(data.registrationText, 'полный текст регистрации', 2500, true) || undefined;

  if (kind === 'edit' && existing && registrationText) {
    if (matchesGeneratedRegistration(registrationText, existing)) {
      registrationText = undefined;
    } else {
      registrationText = refreshScheduleHeader(registrationText, snapshot);
    }
  }

  const payload = {
    kind,
    event: {
      snapshot,
      registration,
      announcements,
      notifications: notificationOverrides,
      pins,
      registrationText,
    },
  };
  const body = registrationText ?? renderEvent(snapshot);

  const pinDefaults = await pinConfiguration(
    client,
    actor.organisationId,
    targetEventId ?? undefined,
  );
  const effectivePins = { ...pinDefaults.effective, ...pins };

  if (targetEventId !== null) {
    const count = (
      await client.query<{ count: number }>(
        'SELECT count(*)::INTEGER AS count FROM attendees WHERE event_id=$1',
        [targetEventId],
      )
    ).rows[0].count;

    if (snapshot.settings.max < count) {
      throw new DraftInputError('Максимум меньше текущего числа участников.');
    }
  }

  const announcementBody = renderAnnouncement(snapshot);

  if (
    announcements.length &&
    settings.announcementLink &&
    !registrationLink(registration.chat_id, registration.topic_id, 1)
  ) {
    throw new DraftInputError(
      'Ссылка в анонсе доступна только для супергруппы. Отключите «Ссылка в анонсе» или выберите супергруппу.',
    );
  }

  if (announcementBody.length > 3000) {
    throw new DraftInputError(
      'Текст анонса слишком длинный после подстановки значений (до 3000 символов).',
    );
  }

  if (body.length > 2500) {
    throw new DraftInputError(
      'Текст события слишком длинный. Сократите шаблон/инструкции (до 2500 символов).',
    );
  }

  const preview = renderEventDraftPreview({
    kind,
    snapshot,
    registrationText,
    body,
    announcementBody,
    effectivePins,
    notifications,
    notificationOverrides,
    destinations,
    registration,
    announcements,
  });

  return { payload, preview, targetEventId, eventRevision };
}
