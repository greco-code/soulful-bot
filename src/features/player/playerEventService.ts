import type { Pool } from 'pg';
import { DraftInputError, positiveId } from '../../utils/input';
import type { EventSnapshot } from '../events/eventDraftValues';
import { groupAndOrderRoster } from '../attendance/rosterGrouping';
import { registrationLink } from '../delivery/publicationValues';

export interface PlayerEventSummary {
  id: number;
  organisationId: number;
  organisationName: string;
  startsAt: Date | null;
  endsAt: Date | null;
  venueName: string | null;
  description: string;
  attendance: number;
  maxAttendees: number;
  registered: boolean;
  guestCount: number;
}

export interface PlayerRosterEntry {
  name: string;
  guest: boolean;
}

export interface PlayerEventDetails extends PlayerEventSummary {
  chatId: string;
  topicId: number;
  messageId: string;
  title?: string | null;
  address: string | null;
  parking: string | null;
  contact: string | null;
  price: number | null;
  currency: string | null;
  payment: string | null;
  date: string | null;
  endDate: string | null;
  startTime: string | null;
  endTime: string | null;
  postLink: string | null;
  roster?: PlayerRosterEntry[];
}

export interface PlayerHomeSummary {
  clubTitle: string;
  registeredCount: number;
  nextEvent: PlayerEventSummary | null;
}

interface RawEventRow {
  id: number;
  organisation_id: number;
  organisation_name: string;
  chat_id: string;
  topic_id: number;
  message_id: string;
  starts_at: Date | null;
  ends_at: Date | null;
  description: string;
  max_attendees: number;
  attendance: number;
  registered: boolean;
  guest_count: number;
  snapshot: { snapshot?: EventSnapshot } | null;
}

const visibleOrgsCte = `
  WITH visible_orgs AS (
    SELECT o.id, o.name FROM organisations o
    WHERE (SELECT count(*) FROM organisations) = 1
      OR o.id IN (
        SELECT e.organisation_id FROM attendees a
        JOIN events e ON e.id = a.event_id
        WHERE a.user_id = $1 AND e.organisation_id IS NOT NULL
        UNION
        SELECT organisation_id FROM attendance_operations WHERE actor_id = $1
        UNION
        SELECT organisation_id FROM organisation_admins WHERE user_id = $1
        UNION
        SELECT o2.id FROM organisations o2
        WHERE EXISTS (SELECT 1 FROM app_admins WHERE user_id = $1)
      )
  )
`;

const upcomingEventFilter = `
  e.organisation_id = vo.id
  AND e.message_id IS NOT NULL
  AND e.chat_id IS NOT NULL
  AND NOT e.registration_deleted
  AND NOT COALESCE((e.snapshot->>'cancelled')::boolean, false)
  AND EXISTS (
    SELECT 1 FROM destinations d
    WHERE d.organisation_id = e.organisation_id
      AND d.chat_id = e.chat_id
      AND d.topic_id = e.topic_id
      AND 'registrations' = ANY(d.purposes)
  )
  AND (
    COALESCE(e.ends_at, e.starts_at) IS NULL
    OR COALESCE(e.ends_at, e.starts_at) > CURRENT_TIMESTAMP
  )
`;

const eventSelectColumns = `
  e.id,
  e.organisation_id,
  vo.name AS organisation_name,
  e.chat_id,
  e.topic_id,
  e.message_id,
  e.starts_at,
  e.ends_at,
  e.description,
  e.max_attendees,
  e.snapshot,
  (SELECT count(*)::INTEGER FROM attendees a WHERE a.event_id = e.id) AS attendance,
  EXISTS (SELECT 1 FROM attendees a WHERE a.event_id = e.id AND a.user_id = $1) AS registered,
  (SELECT count(*)::INTEGER FROM attendees a WHERE a.event_id = e.id AND a.guest_of_user_id = $1) AS guest_count
`;

function toSummary(row: RawEventRow): PlayerEventSummary {
  const snapshot = row.snapshot?.snapshot;

  return {
    id: row.id,
    organisationId: row.organisation_id,
    organisationName: row.organisation_name,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    venueName: snapshot?.venue?.name ?? null,
    description: row.description,
    attendance: row.attendance,
    maxAttendees: row.max_attendees,
    registered: row.registered,
    guestCount: row.guest_count,
  };
}

function extractTitle(row: RawEventRow): string | null {
  const firstLine = row.description.split('\n')[0]?.trim() ?? '';

  if (!firstLine || firstLine.startsWith('🕐') || firstLine.startsWith('🗓')) {
    return null;
  }

  return firstLine.length > 140 ? `${firstLine.slice(0, 139)}…` : firstLine;
}

function toDetails(row: RawEventRow, roster: PlayerRosterEntry[] = []): PlayerEventDetails {
  const snapshot = row.snapshot?.snapshot;
  const venue = snapshot?.venue;
  const settings = snapshot?.settings;

  return {
    ...toSummary(row),
    chatId: row.chat_id,
    topicId: row.topic_id,
    messageId: row.message_id,
    title: extractTitle(row),
    address: venue?.address ?? null,
    parking: venue?.parking || null,
    contact: venue?.contact || null,
    price: settings?.price ?? null,
    currency: settings?.currency ?? null,
    payment: settings?.payment || null,
    date: snapshot?.date ?? null,
    endDate: snapshot?.endDate ?? null,
    startTime: settings?.startTime ?? null,
    endTime: settings?.endTime ?? null,
    postLink: registrationLink(row.chat_id, row.topic_id, Number(row.message_id)),
    roster,
  };
}

export class PlayerEventService {
  constructor(private readonly pool: Pool) {}

  async homeSummary(userId: number): Promise<PlayerHomeSummary> {
    positiveId(String(userId));

    const orgsResult = await this.pool.query<{ id: number; name: string }>(
      `${visibleOrgsCte} SELECT id, name FROM visible_orgs ORDER BY id`,
      [userId],
    );

    const clubTitle = orgsResult.rows.length === 1 ? orgsResult.rows[0].name : 'Soulful Bot';

    const countResult = await this.pool.query<{ count: number }>(
      `${visibleOrgsCte}
      SELECT count(*)::INTEGER AS count
      FROM events e
      JOIN visible_orgs vo ON ${upcomingEventFilter}
      WHERE EXISTS (SELECT 1 FROM attendees a WHERE a.event_id = e.id AND a.user_id = $1)`,
      [userId],
    );

    const nextResult = await this.pool.query<RawEventRow>(
      `${visibleOrgsCte}
      SELECT ${eventSelectColumns}
      FROM events e
      JOIN visible_orgs vo ON ${upcomingEventFilter}
      ORDER BY e.starts_at ASC NULLS LAST, e.id ASC
      LIMIT 1`,
      [userId],
    );

    return {
      clubTitle,
      registeredCount: countResult.rows[0]?.count ?? 0,
      nextEvent: nextResult.rows[0] ? toSummary(nextResult.rows[0]) : null,
    };
  }

  async upcoming(
    userId: number,
    page = 0,
    pageSize = 6,
  ): Promise<{ items: PlayerEventSummary[]; hasNext: boolean }> {
    positiveId(String(userId));

    if (!Number.isSafeInteger(page) || page < 0 || page > 10000) {
      throw new DraftInputError('Некорректная страница.');
    }

    const result = await this.pool.query<RawEventRow>(
      `${visibleOrgsCte}
      SELECT ${eventSelectColumns}
      FROM events e
      JOIN visible_orgs vo ON ${upcomingEventFilter}
      ORDER BY e.starts_at ASC NULLS LAST, e.id ASC
      LIMIT $2 OFFSET $3`,
      [userId, pageSize + 1, page * pageSize],
    );

    return {
      items: result.rows.slice(0, pageSize).map(toSummary),
      hasNext: result.rows.length > pageSize,
    };
  }

  async myRegistrations(
    userId: number,
    page = 0,
    pageSize = 6,
  ): Promise<{ items: PlayerEventSummary[]; hasNext: boolean }> {
    positiveId(String(userId));

    if (!Number.isSafeInteger(page) || page < 0 || page > 10000) {
      throw new DraftInputError('Некорректная страница.');
    }

    const result = await this.pool.query<RawEventRow>(
      `${visibleOrgsCte}
      SELECT ${eventSelectColumns}
      FROM events e
      JOIN visible_orgs vo ON ${upcomingEventFilter}
      WHERE EXISTS (SELECT 1 FROM attendees a WHERE a.event_id = e.id AND a.user_id = $1)
      ORDER BY e.starts_at ASC NULLS LAST, e.id ASC
      LIMIT $2 OFFSET $3`,
      [userId, pageSize + 1, page * pageSize],
    );

    return {
      items: result.rows.slice(0, pageSize).map(toSummary),
      hasNext: result.rows.length > pageSize,
    };
  }

  async event(userId: number, eventId: number): Promise<PlayerEventDetails | null> {
    positiveId(String(userId));
    positiveId(String(eventId));

    const result = await this.pool.query<RawEventRow>(
      `${visibleOrgsCte}
      SELECT ${eventSelectColumns}
      FROM events e
      JOIN visible_orgs vo ON ${upcomingEventFilter}
      WHERE e.id = $2`,
      [userId, eventId],
    );

    const row = result.rows[0];

    if (!row) {
      return null;
    }

    const rawRoster = (
      await this.pool.query<{
        id: number;
        name: string;
        user_id: string | null;
        guest_of_user_id: string | null;
      }>(
        `SELECT id, name, user_id, guest_of_user_id
         FROM attendees
         WHERE event_id = $1
         ORDER BY id`,
        [eventId],
      )
    ).rows;

    const roster: PlayerRosterEntry[] = groupAndOrderRoster(rawRoster).map((entry) => ({
      name: entry.name,
      guest: entry.guest,
    }));

    return toDetails(row, roster);
  }
}
