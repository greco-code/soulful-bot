import { queueAttendanceDeliveries } from './notificationSettings';
import { wakeDeliveries } from './deliveryWake';
import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { positiveId } from './organisationService';

export type AttendanceAction =
  | { kind: 'register' | 'add_guest' | 'manual_add' | 'manual_remove'; name: string }
  | { kind: 'unregister' | 'remove_guest' };

export interface AttendanceRequest {
  organisationId: number;
  eventId: number;
  actorId: number;
  actorName?: string;
  actorUsername?: string;
  requestKey: string;
  source: { chatId: number; topicId: number; messageId: number };
  action: AttendanceAction;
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
  replayed: boolean;
}

interface Attendee {
  id: number;
  user_id: string | null;
  guest_of_user_id: string | null;
  name: string;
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

  private async transaction<T>(action: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');
      const value = await action(client);

      await client.query('COMMIT');

      return value;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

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

    const event = await client.query<{ max_attendees: number }>(
      `SELECT max_attendees FROM events WHERE id = $1
      AND organisation_id = $2 AND chat_id = $3 AND topic_id = $4 AND message_id = $5 AND NOT registration_deleted FOR UPDATE`,
      [request.eventId, request.organisationId, chatId, topicId, messageId],
    );

    if (!event.rowCount) {
      throw new Error('Event unavailable');
    }

    return event.rows[0];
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

    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify([
          request.actorId,
          action.kind,
          name,
          request.source.chatId,
          request.source.topicId,
          request.source.messageId,
        ]),
      )
      .digest('hex');

    const changed = await this.transaction(async (client) => {
      const event = await this.lockEvent(client, request, action.kind.startsWith('manual_'));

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

      const { rows } = await client.query<Attendee>(
        'SELECT id, user_id, guest_of_user_id, name FROM attendees WHERE event_id = $1 ORDER BY id',
        [request.eventId],
      );
      const own = rows.find((row) => row.user_id === String(request.actorId));
      let status: AttendanceStatus = 'changed';
      let removed: Attendee[] = [];
      let added: Attendee[] = [];
      const adding = ['register', 'add_guest', 'manual_add'].includes(action.kind);

      if (action.kind === 'register' && own) {
        status = 'already_registered';
      } else if (['unregister', 'add_guest', 'remove_guest'].includes(action.kind) && !own) {
        status = 'not_registered';
      } else if (action.kind === 'manual_add' && rows.some((row) => row.name === name)) {
        status = 'already_present';
      } else if (adding && rows.length >= event.max_attendees) {
        status = 'full';
      } else if (action.kind === 'unregister') {
        removed = rows.filter(
          (row) =>
            row.user_id === String(request.actorId) ||
            row.guest_of_user_id === String(request.actorId),
        );
      } else if (action.kind === 'remove_guest') {
        const guest = rows.filter((row) => row.guest_of_user_id === String(request.actorId)).pop();

        if (guest) {
          removed = [guest];
        } else {
          status = 'no_guest';
        }
      } else if (action.kind === 'manual_remove') {
        const matches = rows.filter((row) => row.name === name);

        if (!matches.length) {
          status = 'not_present';
        } else if (matches.length > 1) {
          status = 'ambiguous';
        } else {
          const target = matches[0];

          removed = rows.filter(
            (row) =>
              row.id === target.id ||
              (target.user_id !== null && row.guest_of_user_id === target.user_id),
          );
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
        const displayName = action.kind === 'add_guest' ? `${own!.name}'s +1` : (nickname ?? name);

        added = (
          await client.query<Attendee>(
            `INSERT INTO attendees (event_id, user_id, guest_of_user_id, name)
          VALUES ($1, $2, $3, $4) RETURNING id, user_id, guest_of_user_id, name`,
            [request.eventId, userId, guestOf, displayName],
          )
        ).rows;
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
        replayed: false,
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

    await this.transaction(async (client) => {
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

    return this.transaction(async (client) => {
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
