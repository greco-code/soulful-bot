import type { EventSnapshot } from './eventDraftValues';
import type { Destination } from '../organisations/organisationService';
import type { PinSettings } from '../delivery/pinService';
import {
  notificationKinds,
  notificationPolicy,
  type NotificationSettings,
} from '../delivery/notificationSettings';

export function renderEventDraftPreview(input: {
  kind: 'event' | 'edit';
  snapshot: EventSnapshot;
  registrationText: string | undefined;
  body: string;
  announcementBody: string;
  effectivePins: PinSettings;
  notifications: { defaults: NotificationSettings };
  notificationOverrides: NotificationSettings;
  destinations: Destination[];
}): string {
  const {
    kind,
    snapshot,
    registrationText,
    body,
    announcementBody,
    effectivePins,
    notifications,
    notificationOverrides,
    destinations,
  } = input;
  const { venue, settings } = snapshot;

  const labels = {
    announcement: 'Анонсы',
    minimum_reached: 'Минимум набран',
    below_minimum: 'Ниже минимума',
  };

  const notificationSummary = notificationKinds
    .map((kind) => {
      const policy = notificationPolicy(notifications.defaults, notificationOverrides, kind);

      const targets = destinations.filter(
        (d) =>
          d.purposes.includes(kind === 'announcement' ? 'announcements' : 'notifications') &&
          (kind === 'announcement' || d.is_private) &&
          (!policy.destinationIds || policy.destinationIds.includes(d.id)),
      );

      return `${policy.enabled ? '✅' : '🔕'} ${labels[kind]}${policy.enabled && !targets.length ? ' — чат не настроен' : ''}`;
    })
    .join('\n');

  const context = registrationText
    ? `\n\n📍 ${venue.name}\n🕐 ${snapshot.date}, ${settings.startTime}–${settings.endTime}\n💰 $${settings.price} ${settings.currency}`
    : '';

  return `${kind === 'edit' ? 'Превью изменений' : 'Превью события'}${context}\n\n📝 Пост регистрации\n────────────\n${body}\n────────────${kind === 'event' ? `\n\n📣 Анонс\n────────────\n${announcementBody}\n────────────` : ''}\n\n⚙️ Настройки\nУчастников: от ${settings.min} до ${settings.max}\n\nЗакрепления\n${effectivePins.registration ? '📌' : '➖'} Пост регистрации\n${effectivePins.announcement ? '📌' : '➖'} Анонс\n\nУведомления\n${notificationSummary}`;
}
