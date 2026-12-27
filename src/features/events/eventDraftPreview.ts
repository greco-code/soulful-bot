import type { EventSnapshot } from './eventDraftValues';
import { formatTimeRange12h, friendlyDate } from './eventPresentation';
import type { Destination } from '../organisations/organisationService';
import type { PinSettings } from '../delivery/pinService';
import {
  notificationKinds,
  notificationPolicy,
  type NotificationSettings,
} from '../delivery/notificationSettings';

function destinationLabel(dest: Pick<Destination, 'chat_title' | 'name'>): string {
  return dest.chat_title ? `${dest.chat_title} — ${dest.name}` : dest.name;
}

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
  registration?: Destination;
  announcements?: Destination[];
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
    registration,
    announcements,
  } = input;
  const { venue, settings } = snapshot;

  const labels = {
    announcement: 'Анонсы',
    minimum_reached: 'Минимум набран',
    below_minimum: 'Меньше минимума',
  };

  const notificationSummary = notificationKinds
    .map((itemKind) => {
      const policy = notificationPolicy(notifications.defaults, notificationOverrides, itemKind);

      const targets = destinations.filter(
        (d) =>
          d.purposes.includes(itemKind === 'announcement' ? 'announcements' : 'notifications') &&
          (itemKind === 'announcement' || d.is_private) &&
          (!policy.destinationIds || policy.destinationIds.includes(d.id)),
      );

      const targetPart = !policy.enabled
        ? ''
        : targets.length
          ? ` → ${targets.map(destinationLabel).join(', ')}`
          : ' — чат не настроен';

      return `${policy.enabled ? '✅' : '🔕'} ${labels[itemKind]}${targetPart}`;
    })
    .join('\n');

  const context = registrationText
    ? `\n\n📍 ${venue.name}\n🕐 ${friendlyDate(snapshot.date, true, true)}, ${formatTimeRange12h(settings.startTime, settings.endTime)}\n💰 $${settings.price} ${settings.currency}`
    : '';

  const registrationTarget = registration ? `\nКуда: ${destinationLabel(registration)}` : '';

  const announcementSection =
    kind !== 'event'
      ? ''
      : announcements && announcements.length > 0
        ? `\n\n📣 Анонс\nКуда: ${announcements.map(destinationLabel).join(', ')}\n────────────\n${announcementBody}\n────────────`
        : announcements
          ? '\n\n📣 Анонс: отключён (не будет отправлен)'
          : `\n\n📣 Анонс\n────────────\n${announcementBody}\n────────────`;

  return `${kind === 'edit' ? 'Превью изменений' : 'Превью события'}${context}\n\n📝 Пост регистрации${registrationTarget}\n────────────\n${body}\n────────────${announcementSection}\n\n⚙️ Настройки\nУчастников: от ${settings.min} до ${settings.max}\n\nЗакрепления\n${effectivePins.registration ? '📌' : '➖'} Пост регистрации\n${effectivePins.announcement ? '📌' : '➖'} Анонс\n\nУведомления\n${notificationSummary}`;
}
