import { DraftInputError, integer, keys, object } from '../../utils/input';
import { eventLabel } from '../events/eventDiscoveryValues';
import type { EventCard } from '../events/eventDiscoveryService';
import type { PoolClient } from 'pg';

export const notificationKinds = ['announcement', 'minimum_reached', 'below_minimum'] as const;

export type NotificationKind = (typeof notificationKinds)[number];

export type NotificationSettings = Partial<
  Record<NotificationKind, { enabled?: boolean; destinationIds?: number[] }>
>;

export function parseNotifications(input: unknown): NotificationSettings {
  const data = object(input);

  keys(data, [...notificationKinds]);
  const result: NotificationSettings = {};

  for (const kind of notificationKinds) {
    if (data[kind] === undefined) {
      continue;
    }

    const value = object(data[kind]);

    keys(value, ['enabled', 'destinationIds']);
    const setting: { enabled?: boolean; destinationIds?: number[] } = {};

    if (value.enabled !== undefined) {
      if (typeof value.enabled !== 'boolean') {
        throw new DraftInputError('enabled: true или false.');
      }

      setting.enabled = value.enabled;
    }

    if (value.destinationIds !== undefined) {
      if (!Array.isArray(value.destinationIds)) {
        throw new DraftInputError('destinationIds: список ID.');
      }

      setting.destinationIds = [
        ...new Set(value.destinationIds.map((id) => integer(id, 'destinationId'))),
      ];
    }

    result[kind] = setting;
  }

  return result;
}

export function notificationPolicy(
  defaults: NotificationSettings,
  overrides: NotificationSettings,
  kind: NotificationKind,
) {
  return { enabled: kind === 'announcement', ...defaults[kind], ...overrides[kind] };
}

export async function notificationConfiguration(client: PoolClient, org: number, eventId?: number) {
  const defaults = (
    await client.query<{ notification_settings: NotificationSettings }>(
      'SELECT notification_settings FROM organisations WHERE id=$1',
      [org],
    )
  ).rows[0].notification_settings;

  const overrides =
    eventId === undefined
      ? {}
      : (
          await client.query<{ notification_settings: NotificationSettings }>(
            'SELECT notification_settings FROM events WHERE id=$1 AND organisation_id=$2',
            [eventId, org],
          )
        ).rows[0].notification_settings;

  return { defaults, overrides };
}

export async function queueAttendanceDeliveries(
  client: PoolClient,
  org: number,
  eventId: number,
  operationId: string,
  before: number,
  after: number,
  changes: string[],
): Promise<void> {
  await client.query(
    'UPDATE events SET roster_dirty=TRUE, roster_retry_at=NULL, roster_attempts=0 WHERE id=$1 AND organisation_id=$2',
    [eventId, org],
  );

  const event = (
    await client.query<
      Pick<EventCard, 'starts_at' | 'ends_at' | 'venue' | 'description'> & {
        minimum: number | null;
      }
    >(
      "SELECT starts_at, ends_at, description, snapshot->'snapshot'->'venue'->>'name' AS venue, (snapshot->'snapshot'->'settings'->>'min')::INTEGER AS minimum FROM events WHERE id=$1 AND organisation_id=$2",
      [eventId, org],
    )
  ).rows[0];
  const min = event.minimum;

  const kind =
    min && before < min && after >= min
      ? 'minimum_reached'
      : min && before >= min && after < min
        ? 'below_minimum'
        : null;

  if (!kind) {
    return;
  }

  const config = await notificationConfiguration(client, org, eventId);
  const policy = notificationPolicy(config.defaults, config.overrides, kind);

  if (!policy.enabled) {
    return;
  }

  const body = `${kind === 'minimum_reached' ? '🟢 Минимум участников набран' : '🔴 Участников меньше минимума'}\n\n${eventLabel(event, true)}\n\n👥 Участников: ${after} / минимум ${min}\n${changes.join('\n')}\n\nID события: ${eventId}`;

  await client.query(
    `INSERT INTO event_publications (organisation_id,event_id,destination_id,destination_name,chat_id,topic_id,kind,body,operation_id)
    SELECT $1,$2,id,concat(CASE WHEN chat_title IS NOT NULL THEN chat_title || ' — ' END,name),chat_id,topic_id,$3,$4,$5 FROM destinations
    WHERE organisation_id=$1 AND is_private AND 'notifications'=ANY(purposes)
    AND ($6::INTEGER[] IS NULL OR id=ANY($6))`,
    [org, eventId, kind, body.slice(0, 3900), operationId, policy.destinationIds ?? null],
  );
}

export const notificationLabels = {
  announcement: 'Анонсы',
  minimum_reached: 'Минимум набран',
  below_minimum: 'Меньше минимума',
};
