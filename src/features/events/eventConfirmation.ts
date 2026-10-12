import type { PoolClient } from 'pg';
import type { DraftPayload, DraftRow } from './eventDraftTypes';
import type { Destination } from '../organisations/organisationService';
import type { Settings, Venue } from './eventDraftValues';
import {
  unavailable,
  parseSettings,
  parseVenue,
  validateSchedule,
  renderEvent,
  renderAnnouncement,
} from './eventDraftValues';
import { DraftInputError } from '../../utils/input';
import { queuePublications } from '../delivery/publicationService';

type EventDraft = Extract<DraftPayload, { kind: 'event' | 'edit' }>;

async function saveSettings(
  client: PoolClient,
  organisationId: number,
  settings: Partial<Settings>,
): Promise<void> {
  await client.query(
    'UPDATE organisations SET event_defaults = $1, settings_revision = settings_revision + 1 WHERE id = $2',
    [parseSettings(settings), organisationId],
  );
}

async function saveVenue(client: PoolClient, organisationId: number, input: Venue): Promise<void> {
  const venue = parseVenue(input, true);

  await client.query(
    `INSERT INTO venues (organisation_id, name, aliases, address, parking, contact, defaults) VALUES ($1,$2,$3,$4,$5,$6,$7)
          ON CONFLICT (organisation_id, name) DO UPDATE SET aliases=EXCLUDED.aliases, address=EXCLUDED.address, parking=EXCLUDED.parking, contact=EXCLUDED.contact, defaults=EXCLUDED.defaults`,
    [
      organisationId,
      venue.name,
      venue.aliases,
      venue.address,
      venue.parking,
      venue.contact,
      venue.defaults,
    ],
  );

  await client.query(
    'UPDATE organisations SET settings_revision = settings_revision + 1 WHERE id = $1',
    [organisationId],
  );
}

async function checkDestinations(
  client: PoolClient,
  organisationId: number,
  destinations: Destination[],
): Promise<void> {
  for (const saved of destinations) {
    const current = (
      await client.query<Destination>(
        'SELECT * FROM destinations WHERE id = $1 AND organisation_id = $2',
        [saved.id, organisationId],
      )
    ).rows[0];

    if (
      !current ||
      current.chat_id !== saved.chat_id ||
      current.topic_id !== saved.topic_id ||
      current.name !== saved.name ||
      current.is_private !== saved.is_private ||
      JSON.stringify(current.purposes) !== JSON.stringify(saved.purposes)
    ) {
      throw unavailable();
    }
  }
}

async function editEvent(
  client: PoolClient,
  organisationId: number,
  payload: EventDraft,
  draft: Pick<DraftRow, 'target_event_id' | 'event_revision'>,
): Promise<number | null> {
  const { snapshot } = payload.event;

  const event = (
    await client.query<{ revision: number; starts_at: Date | null }>(
      'SELECT revision,starts_at FROM events WHERE id=$1 AND organisation_id=$2 FOR UPDATE',
      [draft.target_event_id, organisationId],
    )
  ).rows[0];

  const count = (
    await client.query<{ count: number }>(
      'SELECT count(*)::INTEGER AS count FROM attendees WHERE event_id=$1',
      [draft.target_event_id],
    )
  ).rows[0].count;

  if (!event || event.revision !== draft.event_revision) {
    throw unavailable();
  }

  validateSchedule(
    snapshot.startsAt,
    snapshot.endsAt,
    !event.starts_at || event.starts_at.getTime() > Date.now(),
  );

  if (snapshot.settings.max < count) {
    throw new DraftInputError('Максимум меньше текущего числа участников. Изменения не сохранены.');
  }

  await client.query(
    `UPDATE events SET snapshot=$1,description=$2,max_attendees=$3,starts_at=$4,ends_at=$5,
            revision=revision+1,roster_dirty=NOT registration_deleted,roster_retry_at=NULL,roster_attempts=0
            WHERE id=$6 AND organisation_id=$7`,
    [
      payload.event,
      payload.event.registrationText ?? renderEvent(snapshot),
      snapshot.settings.max,
      snapshot.startsAt,
      snapshot.endsAt,
      draft.target_event_id,
      organisationId,
    ],
  );

  await client.query(
    "UPDATE event_publications SET body=$1 WHERE event_id=$2 AND organisation_id=$3 AND kind='registration' AND state IN ('pending','failed')",
    [
      payload.event.registrationText ?? renderEvent(snapshot),
      draft.target_event_id,
      organisationId,
    ],
  );

  return draft.target_event_id;
}

async function createEvent(
  client: PoolClient,
  organisationId: number,
  payload: EventDraft,
): Promise<number> {
  const { snapshot, registration, announcements } = payload.event;

  const created = await client.query<{ id: number }>(
    `INSERT INTO events (organisation_id, chat_id, topic_id, description, max_attendees, snapshot, notification_settings, starts_at, ends_at, pin_settings)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [
      organisationId,
      registration.chat_id,
      registration.topic_id,
      payload.event.registrationText ?? renderEvent(snapshot),
      snapshot.settings.max,
      payload.event,
      payload.event.notifications ?? {},
      snapshot.startsAt,
      snapshot.endsAt,
      payload.event.pins ?? {},
    ],
  );

  const eventId = created.rows[0].id;

  await queuePublications(
    client,
    organisationId,
    eventId,
    registration,
    payload.event.registrationText ?? renderEvent(snapshot),
    announcements,
    renderAnnouncement(snapshot),
    snapshot.settings.announcementLink ?? true,
  );

  return eventId;
}

// Runs inside the caller's authorised draft-confirmation transaction.
export async function applyDraft(
  client: PoolClient,
  organisationId: number,
  draft: DraftRow,
): Promise<number | null> {
  const payload = draft.payload;

  if (payload.kind === 'defaults') {
    await saveSettings(client, organisationId, payload.settings);

    return null;
  }

  if (payload.kind === 'venue') {
    await saveVenue(client, organisationId, payload.venue);

    return null;
  }

  const { snapshot, registration, announcements } = payload.event;

  if (payload.kind === 'event') {
    validateSchedule(snapshot.startsAt, snapshot.endsAt, true);
  }

  await checkDestinations(client, organisationId, [registration, ...announcements]);

  if (payload.kind === 'edit') {
    return editEvent(client, organisationId, payload, draft);
  }

  return createEvent(client, organisationId, payload);
}
