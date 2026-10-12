import type { DraftActor } from '../../types/scope';
import { DraftInputError } from '../../utils/input';
import { requireAdminSource } from '../organisations/adminAccess';
import type { Pool } from 'pg';

import {
  notificationConfiguration,
  notificationKinds,
  notificationPolicy,
  parseNotifications,
  type NotificationSettings,
} from './notificationSettings';
import { wakeDeliveries } from './deliveryWake';
import { requireReviewRevision, type ReviewRevision } from './deliveryReview';

export class NotificationService {
  constructor(private readonly pool: Pool) {}

  async configure(
    actor: DraftActor,
    eventId: number | null,
    input?: unknown,
    expected?: ReviewRevision,
  ) {
    const settings = input === undefined ? undefined : parseNotifications(input);
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');

      const organisation = await client.query<{ settings_revision: number }>(
        'SELECT settings_revision FROM organisations WHERE id=$1 FOR UPDATE',
        [actor.organisationId],
      );

      await requireAdminSource(client, actor);

      let eventRevision: number | null = null;

      if (eventId !== null) {
        const event = await client.query<{ revision: number }>(
          'SELECT revision FROM events WHERE id=$1 AND organisation_id=$2 FOR UPDATE',
          [eventId, actor.organisationId],
        );

        if (!event.rowCount) {
          throw new DraftInputError('Событие недоступно.');
        }

        eventRevision = event.rows[0].revision;
      }

      requireReviewRevision(expected, organisation.rows[0].settings_revision, eventRevision);

      if (settings !== undefined) {
        for (const kind of notificationKinds) {
          for (const id of settings[kind]?.destinationIds ?? []) {
            const valid = await client.query(
              `SELECT 1 FROM destinations WHERE id=$1 AND organisation_id=$2 AND $3=ANY(purposes) AND ($4 OR is_private)`,
              [
                id,
                actor.organisationId,
                kind === 'announcement' ? 'announcements' : 'notifications',
                kind === 'announcement',
              ],
            );

            if (!valid.rowCount) {
              throw new DraftInputError('Недопустимое назначение уведомлений.');
            }
          }
        }

        // Toggles retain the selected destinations; an empty type object clears its override.
        const config = await notificationConfiguration(
          client,
          actor.organisationId,
          eventId ?? undefined,
        );

        const next: NotificationSettings = {
          ...(eventId === null ? config.defaults : config.overrides),
        };

        for (const kind of notificationKinds) {
          const patch = settings[kind];

          if (patch !== undefined) {
            next[kind] = Object.keys(patch).length ? { ...next[kind], ...patch } : {};
          }
        }

        if (eventId === null) {
          await client.query(
            'UPDATE organisations SET notification_settings=$1, settings_revision=settings_revision+1 WHERE id=$2',
            [next, actor.organisationId],
          );
        } else {
          await client.query(
            'UPDATE events SET notification_settings=$1, revision=revision+1 WHERE id=$2 AND organisation_id=$3',
            [next, eventId, actor.organisationId],
          );
        }

        const pending = await client.query<{
          id: string;
          event_id: number;
          kind: 'announcement' | 'minimum_reached' | 'below_minimum';
          destination_id: number;
        }>(
          `SELECT id,event_id,kind,destination_id FROM event_publications WHERE organisation_id=$1
          AND ($2::INTEGER IS NULL OR event_id=$2) AND kind<>'registration' AND state IN ('pending','failed')`,
          [actor.organisationId, eventId],
        );

        for (const row of pending.rows) {
          const current = await notificationConfiguration(
            client,
            actor.organisationId,
            row.event_id,
          );
          const policy = notificationPolicy(current.defaults, current.overrides, row.kind);

          if (
            !policy.enabled ||
            (policy.destinationIds && !policy.destinationIds.includes(row.destination_id))
          ) {
            await client.query(
              "UPDATE event_publications SET state='cancelled', retry_at=NULL, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND state IN ('pending','failed')",
              [row.id],
            );
          }
        }
      }

      const result = await notificationConfiguration(
        client,
        actor.organisationId,
        eventId ?? undefined,
      );

      await client.query('COMMIT');

      if (settings !== undefined) {
        wakeDeliveries();
      }

      return {
        ...result,
        effective: Object.fromEntries(
          notificationKinds.map((kind) => [
            kind,
            notificationPolicy(result.defaults, result.overrides, kind),
          ]),
        ),
      };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
