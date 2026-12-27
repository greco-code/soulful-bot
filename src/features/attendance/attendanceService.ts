import { withTransaction } from '../../db/transaction';
import { positiveId, DraftInputError } from '../../utils/input';
import { queueAttendanceDeliveries } from '../delivery/notificationSettings';
import { wakeDeliveries } from '../delivery/deliveryWake';
import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';

import { requireAttendanceSource, type AttendanceActor } from './attendanceReviewService';
import { isEventEnded } from '../events/eventDiscoveryValues';
import { MAX_GUESTS_PER_ACTION } from '../events/nlEventParser';
import { matchAttendeeByName } from '../events/russianNames';
import { isManualGuestOf } from './rosterGrouping';

export { isManualGuestOf } from './rosterGrouping';

export type AttendanceAction =
  | { kind: 'register' | 'add_guest'; name: string; guests?: number }
  | { kind: 'manual_add'; name: string; guests?: number }
  | { kind: 'manual_add_guests'; name: string; guests: number }
  | { kind: 'manual_remove'; name: string; attendeeId?: number; guests?: number }
  | { kind: 'unregister' }
  | { kind: 'remove_guest'; guests?: number };

export interface UpcomingRegisteredEvent {
  id: number;
  venue: string | null;
  starts_at: Date | null;
  ends_at: Date | null;
  chat_id: string;
  topic_id: number;
  message_id: number;
}

export interface AttendanceRequest {
  organisationId: number;
  eventId: number;
  actorId: number;
  actorName?: string;
  actorUsername?: string;
  requestKey: string;
  source: { chatId: number; topicId: number; messageId: number };
  action: AttendanceAction;
  review?: { id: string; actor: AttendanceActor; messageId: number };
}

export type AttendanceStatus =
  | 'changed'
  | 'already_registered'
  | 'not_registered'
  | 'full'
  | 'no_guest'
  | 'already_present'
  | 'not_present'
  | 'ambiguous';

export interface AttendanceResult {
  status: AttendanceStatus;
  before: number;
  after: number;
  maxAttendees?: number;
  replayed: boolean;
  matchedName?: string;
  alreadyRegisteredHost?: boolean;
}

interface Attendee {
  id: number;
  user_id: string | null;
  guest_of_user_id: string | null;
  name: string;
  aliases?: string[];
}

export interface HistoryEntry {
  id: string;
  name: string;
  user_id: string | null;
  guest_of_user_id: string | null;
  attendee_id: number;
  actor_id: string;
  action: string;
  change_type: 'added' | 'removed';
  occurred_at: Date;
}

export class AttendanceService {
  constructor(private readonly pool: Pool) {}

  private async authorise(
    client: PoolClient,
    org: number,
    actor: number,
    admin: boolean,
  ): Promise<void> {
    // Same lock order as organisation configuration: organisation, destination, event.
    const exists = await client.query('SELECT id FROM organisations WHERE id = $1 FOR SHARE', [
      org,
    ]);

    if (!exists.rowCount) {
      throw new Error('Event unavailable');
    }

    if (admin) {
      const role = await client.query(
        `SELECT 1 WHERE EXISTS (SELECT 1 FROM app_admins WHERE user_id = $1)
        OR EXISTS (SELECT 1 FROM organisation_admins WHERE organisation_id = $2 AND user_id = $1)`,
        [actor, org],
      );

      if (!role.rowCount) {
        throw new Error('Access denied');
      }
    }
  }

  private async lockEvent(
    client: PoolClient,
    request: Omit<AttendanceRequest, 'action' | 'requestKey'>,
    admin: boolean,
  ) {
    await this.authorise(client, request.organisationId, request.actorId, admin);
    const { chatId, topicId, messageId } = request.source;

    const destination = await client.query(
      `SELECT id FROM destinations WHERE organisation_id = $1
      AND chat_id = $2 AND topic_id = $3 AND 'registrations' = ANY(purposes) FOR SHARE`,
      [request.organisationId, chatId, topicId],
    );

    if (!destination.rowCount) {
      throw new Error('Event unavailable');
    }

    const event = await client.query<{
      max_attendees: number;
      revision: number;
      starts_at: Date | null;
      ends_at: Date | null;
    }>(
      `SELECT max_attendees, revision, starts_at, ends_at FROM events WHERE id = $1
      AND organisation_id = $2 AND chat_id = $3 AND topic_id = $4 AND message_id = $5 AND NOT registration_deleted FOR UPDATE`,
      [request.eventId, request.organisationId, chatId, topicId, messageId],
    );

    if (!event.rowCount) {
      throw new Error('Event unavailable');
    }

    if (!admin && isEventEnded(event.rows[0])) {
      throw new DraftInputError('Игра уже прошла, запись закрыта.');
    }

    return event.rows[0];
  }

  async guestCount(eventId: number, actorId: number): Promise<number> {
    const result = await this.pool.query<{ count: number }>(
      'SELECT count(*)::INTEGER AS count FROM attendees WHERE event_id = $1 AND guest_of_user_id = $2',
      [eventId, actorId],
    );

    return result.rows[0]?.count ?? 0;
  }

  async eventState(
    organisationId: number,
    eventId: number,
  ): Promise<{ ended: boolean; cancelled: boolean; deleted: boolean } | null> {
    const row = (
      await this.pool.query<{
        starts_at: Date | null;
        ends_at: Date | null;
        registration_deleted: boolean;
        cancelled: boolean;
      }>(
        `SELECT starts_at, ends_at, registration_deleted,
                COALESCE((snapshot->>'cancelled')::boolean, false) AS cancelled
         FROM events WHERE organisation_id = $1 AND id = $2`,
        [organisationId, eventId],
      )
    ).rows[0];

    if (!row) {
      return null;
    }

    return {
      ended: isEventEnded(row),
      cancelled: row.cancelled,
      deleted: row.registration_deleted,
    };
  }

  async upcomingRegisteredEvents(
    organisationId: number,
    actorId: number,
  ): Promise<UpcomingRegisteredEvent[]> {
    positiveId(String(organisationId));
    positiveId(String(actorId));

    const result = await this.pool.query<UpcomingRegisteredEvent>(
      `SELECT DISTINCT e.id,
              e.snapshot->'snapshot'->'venue'->>'name' AS venue,
              e.starts_at,
              e.ends_at,
              e.chat_id,
              e.topic_id,
              e.message_id
       FROM events e
       JOIN attendees a ON a.event_id = e.id
       WHERE e.organisation_id = $1
         AND a.user_id = $2
         AND e.chat_id IS NOT NULL
         AND e.message_id IS NOT NULL
         AND NOT e.registration_deleted
         AND NOT COALESCE((e.snapshot->>'cancelled')::boolean, false)
         AND (COALESCE(e.ends_at, e.starts_at) IS NULL OR COALESCE(e.ends_at, e.starts_at) > CURRENT_TIMESTAMP)
       ORDER BY e.starts_at ASC NULLS LAST, e.id ASC`,
      [organisationId, actorId],
    );

    return result.rows;
  }

  async change(request: AttendanceRequest): Promise<AttendanceResult> {
    positiveId(String(request.actorId));
    positiveId(String(request.eventId));
    positiveId(String(request.organisationId));

    if (!request.requestKey || request.requestKey.length > 128) {
      throw new Error('Invalid request key');
    }

    const action = request.action;

    if (
      ![
        'register',
        'unregister',
        'add_guest',
        'remove_guest',
        'manual_add',
        'manual_add_guests',
        'manual_remove',
      ].includes(action.kind)
    ) {
      throw new Error('Invalid action');
    }

    const name = 'name' in action ? action.name.trim() : '';

    if (
      'name' in action &&
      (!name || name.length > (action.kind.startsWith('manual_') ? 100 : 256))
    ) {
      throw new Error('Invalid attendee name');
    }

    const guests = 'guests' in action && action.guests !== undefined ? action.guests : undefined;

    if (
      guests !== undefined &&
      (!Number.isInteger(guests) || guests < 1 || guests > MAX_GUESTS_PER_ACTION)
    ) {
      throw new Error('Invalid guest count');
    }

    if (action.kind === 'manual_add_guests' && guests === undefined) {
      throw new Error('Invalid guest count');
    }

    const attendeeId =
      action.kind === 'manual_remove' && action.attendeeId !== undefined
        ? action.attendeeId
        : undefined;

    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify([
          request.actorId,
          action.kind,
          name,
          request.source.chatId,
          request.source.topicId,
          request.source.messageId,
          ...(guests !== undefined ? [guests] : []),
          ...(attendeeId !== undefined ? [attendeeId] : []),
        ]),
      )
      .digest('hex');

    const changed = await withTransaction(this.pool, async (client) => {
      const event = await this.lockEvent(client, request, action.kind.startsWith('manual_'));

      if (request.review) {
        const origin = request.review.actor;

        if (
          origin.actorId !== request.actorId ||
          origin.organisationId !== request.organisationId ||
          (!origin.adminSource &&
            (origin.chatId !== request.source.chatId || origin.topicId !== request.source.topicId))
        ) {
          throw new DraftInputError('Подтверждение недоступно.');
        }

        await requireAttendanceSource(client, origin);
      }

      // Authorisation and source checks also run on replay.
      const previous = await client.query<{ fingerprint: string; result: AttendanceResult }>(
        'SELECT fingerprint, result FROM attendance_operations WHERE event_id = $1 AND request_key = $2',
        [request.eventId, request.requestKey],
      );

      if (previous.rows[0]) {
        if (previous.rows[0].fingerprint !== fingerprint) {
          throw new Error('Request key reused for a different action');
        }

        return { ...previous.rows[0].result, replayed: true };
      }

      let expectedTarget: number | null = null;

      if (request.review) {
        const review = request.review;

        const saved = (
          await client.query<{
            event_id: number;
            event_revision: number;
            action: AttendanceAction;
            target_id: number | null;
            admin_source: boolean;
          }>(
            `SELECT * FROM attendance_reviews WHERE id=$1 AND actor_id=$2 AND chat_id=$3 AND topic_id=$4 AND organisation_id=$5
           AND message_id=$6 AND expires_at>CURRENT_TIMESTAMP FOR UPDATE`,
            [
              review.id,
              request.actorId,
              review.actor.chatId,
              review.actor.topicId,
              request.organisationId,
              review.messageId,
            ],
          )
        ).rows[0];

        if (
          !saved ||
          saved.event_id !== request.eventId ||
          saved.event_revision !== event.revision ||
          saved.action.kind !== action.kind ||
          ('name' in saved.action ? saved.action.name : undefined) !==
            ('name' in action ? action.name : undefined) ||
          ('guests' in saved.action ? saved.action.guests : undefined) !== guests ||
          saved.admin_source !== review.actor.adminSource
        ) {
          throw new DraftInputError('Предпросмотр устарел. Запросите действие ещё раз.');
        }

        expectedTarget = saved.target_id;
        await client.query('DELETE FROM attendance_reviews WHERE id=$1', [review.id]);
      }

      const rawRows = (
        await client.query<{
          id: number;
          user_id: string | null;
          guest_of_user_id: string | null;
          name: string;
          profile_nickname: string | null;
          known_display_name: string | null;
          known_username: string | null;
        }>(
          `SELECT a.id, a.user_id, a.guest_of_user_id, a.name,
                  pp.nickname AS profile_nickname,
                  ku.display_name AS known_display_name,
                  ku.username AS known_username
           FROM attendees a
           LEFT JOIN player_profiles pp ON pp.user_id = a.user_id
           LEFT JOIN known_users ku ON ku.user_id = a.user_id
           WHERE a.event_id = $1
           ORDER BY a.id`,
          [request.eventId],
        )
      ).rows;

      const rows: Attendee[] = rawRows.map((row) => ({
        id: row.id,
        user_id: row.user_id,
        guest_of_user_id: row.guest_of_user_id,
        name: row.name,
        aliases: [
          row.profile_nickname,
          row.known_display_name,
          row.known_username,
          row.known_username ? `@${row.known_username}` : null,
        ].filter((entry): entry is string => Boolean(entry)),
      }));
      const own = rows.find((row) => row.user_id === String(request.actorId));

      const matchByName = (needle: string): Attendee[] => matchAttendeeByName(rows, needle);

      if (expectedTarget !== null) {
        const target =
          action.kind === 'manual_remove'
            ? matchByName(name)
            : action.kind === 'remove_guest'
              ? rows.filter((row) => row.guest_of_user_id === String(request.actorId)).slice(-1)
              : own
                ? [own]
                : [];

        if (target.length !== 1 || target[0].id !== expectedTarget) {
          throw new DraftInputError('Состав изменился. Запросите действие ещё раз.');
        }
      }

      let status: AttendanceStatus = 'changed';
      let removed: Attendee[] = [];
      let added: Attendee[] = [];
      let matchedName: string | undefined;
      let guestHostTarget: Attendee | undefined;
      let alreadyRegisteredHost = false;

      const adding = ['register', 'add_guest', 'manual_add', 'manual_add_guests'].includes(
        action.kind,
      );

      const seatsNeeded =
        action.kind === 'manual_add'
          ? 1 + (guests ?? 0)
          : action.kind === 'register'
            ? own && guests
              ? guests
              : 1 + (guests ?? 0)
            : action.kind === 'manual_add_guests' || action.kind === 'add_guest'
              ? (guests ?? 1)
              : 1;

      if (action.kind === 'register' && own) {
        if (guests !== undefined) {
          if (rows.length + seatsNeeded > event.max_attendees) {
            status = 'full';
          } else {
            alreadyRegisteredHost = true;
          }
        } else {
          status = 'already_registered';
        }
      } else if (['unregister', 'add_guest', 'remove_guest'].includes(action.kind) && !own) {
        status = 'not_registered';
      } else if (
        action.kind === 'manual_add' &&
        (rows.some((row) => row.name === name) ||
          matchByName(name).some((row) => row.user_id !== null && !row.guest_of_user_id))
      ) {
        status = 'already_present';
      } else if (action.kind === 'manual_add_guests') {
        const matches = matchByName(name);

        if (!matches.length) {
          status = 'not_present';
        } else if (matches.length > 1) {
          status = 'ambiguous';
        } else if (rows.length + seatsNeeded > event.max_attendees) {
          status = 'full';
        } else {
          guestHostTarget = matches[0];
          matchedName = guestHostTarget.name;
        }
      } else if (adding && rows.length + seatsNeeded > event.max_attendees) {
        status = 'full';
      } else if (action.kind === 'unregister') {
        removed = rows.filter(
          (row) =>
            row.user_id === String(request.actorId) ||
            row.guest_of_user_id === String(request.actorId),
        );
      } else if (action.kind === 'remove_guest') {
        const ownGuests = rows.filter((row) => row.guest_of_user_id === String(request.actorId));

        if (ownGuests.length) {
          removed = ownGuests.slice(-(guests ?? 1));
        } else {
          status = 'no_guest';
        }
      } else if (action.kind === 'manual_remove') {
        const matches =
          action.attendeeId !== undefined
            ? rows.filter((row) => row.id === action.attendeeId)
            : matchByName(name);

        if (!matches.length) {
          status = 'not_present';
        } else if (matches.length > 1) {
          status = 'ambiguous';
        } else {
          const target = matches[0];

          matchedName = target.name;

          const hostGuests = rows.filter(
            (row) =>
              (target.user_id !== null && row.guest_of_user_id === target.user_id) ||
              (target.user_id === null &&
                target.guest_of_user_id === null &&
                isManualGuestOf(row, target.name)),
          );

          if (guests !== undefined) {
            if (!hostGuests.length) {
              status = 'no_guest';
            } else {
              removed = hostGuests.slice(-guests);
            }
          } else {
            removed = [target, ...hostGuests];
          }
        }
      }

      if (status === 'changed' && adding) {
        const nickname =
          action.kind === 'register'
            ? (
                await client.query<{ nickname: string | null }>(
                  'SELECT nickname FROM player_profiles WHERE user_id=$1',
                  [request.actorId],
                )
              ).rows[0]?.nickname
            : undefined;
        const userId = action.kind === 'register' ? request.actorId : null;
        const guestOf = action.kind === 'add_guest' ? request.actorId : null;

        if (action.kind === 'manual_add_guests' && guestHostTarget) {
          const guestCount = guests ?? 1;

          if (guestHostTarget.user_id !== null) {
            const hostUserId = Number(guestHostTarget.user_id);

            for (let i = 0; i < guestCount; i++) {
              const inserted = (
                await client.query<Attendee>(
                  `INSERT INTO attendees (event_id, user_id, guest_of_user_id, name)
                VALUES ($1, $2, $3, $4) RETURNING id, user_id, guest_of_user_id, name`,
                  [request.eventId, null, hostUserId, `${guestHostTarget.name} (+1)`],
                )
              ).rows;

              added.push(...inserted);
            }
          } else {
            const existingManualGuests = rows.filter((row) =>
              isManualGuestOf(row, guestHostTarget!.name),
            );
            let maxIndex = existingManualGuests.length;

            for (const existing of existingManualGuests) {
              const m = / \(\+1 #([2-9]\d*)\)$/.exec(existing.name);

              if (m) {
                maxIndex = Math.max(maxIndex, Number(m[1]));
              }
            }

            for (let i = 0; i < guestCount; i++) {
              const nextIndex = maxIndex + i + 1;

              const entryName =
                nextIndex === 1 && !existingManualGuests.length
                  ? `${guestHostTarget.name} (+1)`
                  : `${guestHostTarget.name} (+1 #${nextIndex})`;

              const inserted = (
                await client.query<Attendee>(
                  `INSERT INTO attendees (event_id, user_id, guest_of_user_id, name)
                VALUES ($1, $2, $3, $4) RETURNING id, user_id, guest_of_user_id, name`,
                  [request.eventId, null, null, entryName],
                )
              ).rows;

              added.push(...inserted);
            }
          }
        } else if (action.kind === 'manual_add' && guests) {
          const namesToInsert = [
            name,
            ...Array.from({ length: guests }, (_, index) =>
              index === 0 ? `${name} (+1)` : `${name} (+1 #${index + 1})`,
            ),
          ];

          for (const entryName of namesToInsert) {
            const inserted = (
              await client.query<Attendee>(
                `INSERT INTO attendees (event_id, user_id, guest_of_user_id, name)
              VALUES ($1, $2, $3, $4) RETURNING id, user_id, guest_of_user_id, name`,
                [request.eventId, null, null, entryName],
              )
            ).rows;

            added.push(...inserted);
          }
        } else if (action.kind === 'add_guest') {
          const guestCount = guests ?? 1;
          const guestName = `${own!.name} (+1)`;

          for (let i = 0; i < guestCount; i++) {
            const inserted = (
              await client.query<Attendee>(
                `INSERT INTO attendees (event_id, user_id, guest_of_user_id, name)
              VALUES ($1, $2, $3, $4) RETURNING id, user_id, guest_of_user_id, name`,
                [request.eventId, null, request.actorId, guestName],
              )
            ).rows;

            added.push(...inserted);
          }
        } else if (action.kind === 'register') {
          if (alreadyRegisteredHost && own) {
            const guestCount = guests ?? 0;
            const guestName = `${own.name} (+1)`;

            for (let i = 0; i < guestCount; i++) {
              const inserted = (
                await client.query<Attendee>(
                  `INSERT INTO attendees (event_id, user_id, guest_of_user_id, name)
                VALUES ($1, $2, $3, $4) RETURNING id, user_id, guest_of_user_id, name`,
                  [request.eventId, null, request.actorId, guestName],
                )
              ).rows;

              added.push(...inserted);
            }
          } else {
            const displayName = nickname ?? name;

            const insertedSelf = (
              await client.query<Attendee>(
                `INSERT INTO attendees (event_id, user_id, guest_of_user_id, name)
              VALUES ($1, $2, $3, $4) RETURNING id, user_id, guest_of_user_id, name`,
                [request.eventId, request.actorId, null, displayName],
              )
            ).rows;

            added.push(...insertedSelf);

            const guestCount = guests ?? 0;

            for (let i = 0; i < guestCount; i++) {
              const insertedGuest = (
                await client.query<Attendee>(
                  `INSERT INTO attendees (event_id, user_id, guest_of_user_id, name)
                VALUES ($1, $2, $3, $4) RETURNING id, user_id, guest_of_user_id, name`,
                  [request.eventId, null, request.actorId, `${displayName} (+1)`],
                )
              ).rows;

              added.push(...insertedGuest);
            }
          }
        } else {
          const displayName = nickname ?? name;

          added = (
            await client.query<Attendee>(
              `INSERT INTO attendees (event_id, user_id, guest_of_user_id, name)
            VALUES ($1, $2, $3, $4) RETURNING id, user_id, guest_of_user_id, name`,
              [request.eventId, userId, guestOf, displayName],
            )
          ).rows;
        }
      }

      if (removed.length) {
        await client.query(
          'DELETE FROM attendees WHERE event_id = $1 AND id = ANY($2::INTEGER[])',
          [request.eventId, removed.map((row) => row.id)],
        );
      }

      const result: AttendanceResult = {
        status,
        before: rows.length,
        after: rows.length + added.length - removed.length,
        maxAttendees: event.max_attendees,
        replayed: false,
        ...(matchedName ? { matchedName } : {}),
        ...(alreadyRegisteredHost ? { alreadyRegisteredHost: true } : {}),
      };

      const operation = await client.query<{ id: string }>(
        `INSERT INTO attendance_operations
        (organisation_id, event_id, actor_id, request_key, fingerprint, action, result, actor_name, actor_username)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [
          request.organisationId,
          request.eventId,
          request.actorId,
          request.requestKey,
          fingerprint,
          action.kind,
          result,
          request.actorName?.slice(0, 256) || null,
          request.actorUsername?.slice(0, 32) || null,
        ],
      );

      for (const [type, changed] of [
        ['added', added],
        ['removed', removed],
      ] as const) {
        for (const row of changed) {
          await client.query(
            `INSERT INTO attendance_history
          (operation_id, organisation_id, event_id, attendee_id, user_id, guest_of_user_id, name, change_type)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [
              operation.rows[0].id,
              request.organisationId,
              request.eventId,
              row.id,
              row.user_id,
              row.guest_of_user_id,
              row.name,
              type,
            ],
          );
        }
      }

      if (status === 'changed') {
        await queueAttendanceDeliveries(
          client,
          request.organisationId,
          request.eventId,
          operation.rows[0].id,
          result.before,
          result.after,
          [
            ...added.map((row) => `Добавлен: ${row.name}`),
            ...removed.map((row) => `Вышел: ${row.name}`),
          ],
        );
      }

      return result;
    });

    if (changed.status === 'changed') {
      wakeDeliveries();
    }

    return changed;
  }

  async setCapacity(
    request: Omit<AttendanceRequest, 'action' | 'requestKey'>,
    maximum: number,
  ): Promise<void> {
    if (!Number.isInteger(maximum) || maximum < 1 || maximum > 2147483647) {
      throw new Error('Invalid capacity');
    }

    await withTransaction(this.pool, async (client) => {
      await this.lockEvent(client, request, true);

      const count = await client.query<{ count: number }>(
        'SELECT count(*)::INTEGER AS count FROM attendees WHERE event_id = $1',
        [request.eventId],
      );

      if (maximum < count.rows[0].count) {
        throw new Error('Capacity is below attendance');
      }

      await client.query(
        'UPDATE events SET max_attendees = $1, revision=revision+1 WHERE id = $2 AND organisation_id = $3',
        [maximum, request.eventId, request.organisationId],
      );
    });
  }

  async history(
    org: number,
    event: number,
    actor: number,
    destination: { chatId: number; topicId: number },
    cancellationsOnly = false,
    afterId = 0,
  ): Promise<HistoryEntry[]> {
    if (!Number.isSafeInteger(afterId) || afterId < 0) {
      throw new Error('Invalid history cursor');
    }

    return withTransaction(this.pool, async (client) => {
      await this.authorise(client, org, actor, true);

      const privateDestination = await client.query(
        `SELECT id FROM destinations WHERE organisation_id = $1
        AND chat_id = $2 AND topic_id = $3 AND is_private AND 'admin' = ANY(purposes) FOR SHARE`,
        [org, destination.chatId, destination.topicId],
      );

      if (!privateDestination.rowCount) {
        throw new Error('Private admin destination required');
      }

      const exists = await client.query(
        'SELECT id FROM events WHERE id = $1 AND organisation_id = $2',
        [event, org],
      );

      if (!exists.rowCount) {
        throw new Error('Event unavailable');
      }

      return (
        await client.query<HistoryEntry>(
          `SELECT h.*, o.actor_id, o.action FROM attendance_history h
        JOIN attendance_operations o ON o.id = h.operation_id
        WHERE h.organisation_id = $1 AND h.event_id = $2 AND h.id > $3
        AND (NOT $4::BOOLEAN OR h.change_type = 'removed') ORDER BY h.id LIMIT 20`,
          [org, event, afterId, cancellationsOnly],
        )
      ).rows;
    });
  }
}
