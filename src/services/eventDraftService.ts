import {
  notificationConfiguration,
  notificationPolicy,
  parseNotifications,
  notificationKinds,
  type NotificationSettings,
} from './notificationSettings';
import { wakeDeliveries } from './deliveryWake';
import { queuePublications } from './publicationService';
import { registrationLink } from './publicationValues';
import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { Destination } from './organisationService';
import {
  DraftInputError,
  EventSnapshot,
  Venue,
  Settings,
  object,
  keys,
  text,
  integer,
  parseSettings,
  parseVenue,
  resolveSettings,
  torontoInstant,
  renderEvent,
  renderAnnouncement,
} from './eventDraftValues';

export interface DraftActor {
  organisationId: number;
  actorId: number;
  chatId: number;
  topicId: number;
}

type EventPayload = {
  snapshot: EventSnapshot;
  registration: Destination;
  announcements: Destination[];
  notifications?: NotificationSettings;
};

type DraftPayload =
  | { kind: 'defaults'; settings: Partial<Settings> }
  | { kind: 'venue'; venue: Venue }
  | { kind: 'event'; event: EventPayload };

interface DraftRow {
  id: string;
  payload: DraftPayload;
  settings_revision: number;
  confirmed_at: Date | null;
  event_id: number | null;
  expired: boolean;
}

export interface Preview {
  id: string;
  text: string;
}

const unavailable = () =>
  new DraftInputError('Черновик недоступен, устарел или уже подтверждён. Создайте новый preview.');

const destinationLabel = (d: Destination) => `${d.chat_title ? `${d.chat_title} — ` : ''}${d.name}`;

export class EventDraftService {
  constructor(private readonly pool: Pool) {}

  private async authorised<T>(
    actor: DraftActor,
    work: (client: PoolClient, revision: number, defaults: Partial<Settings>) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');

      // Same organisation lock used by role/binding changes. Confirmation cannot race revocation.
      const org = await client.query<{
        settings_revision: number;
        event_defaults: Partial<Settings>;
      }>('SELECT settings_revision, event_defaults FROM organisations WHERE id = $1 FOR UPDATE', [
        actor.organisationId,
      ]);

      const app = await client.query('SELECT 1 FROM app_admins WHERE user_id = $1 FOR SHARE', [
        actor.actorId,
      ]);

      const member = await client.query(
        'SELECT 1 FROM organisation_admins WHERE organisation_id = $1 AND user_id = $2',
        [actor.organisationId, actor.actorId],
      );

      const source = await client.query(
        `SELECT 1 FROM destinations WHERE organisation_id = $1 AND chat_id = $2 AND topic_id = $3 AND 'admin' = ANY(purposes)`,
        [actor.organisationId, actor.chatId, actor.topicId],
      );

      if (!org.rowCount || (!app.rowCount && !member.rowCount) || !source.rowCount) {
        throw new DraftInputError(
          'Нужны права администратора и назначение admin для этого чата/темы.',
        );
      }

      const result = await work(client, org.rows[0].settings_revision, org.rows[0].event_defaults);

      await client.query('COMMIT');

      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async settings(actor: DraftActor): Promise<string> {
    return this.authorised(actor, async (client, _revision, defaults) => {
      const venues = await client.query<Venue>(
        'SELECT name, aliases, address, parking, contact, defaults FROM venues WHERE organisation_id = $1 ORDER BY name',
        [actor.organisationId],
      );

      return JSON.stringify({ defaults, venues: venues.rows }, null, 2);
    });
  }

  async prepare(
    actor: DraftActor,
    kind: 'defaults' | 'venue' | 'event',
    input: unknown,
  ): Promise<Preview> {
    return this.authorised(actor, async (client, revision, defaults) => {
      let payload: DraftPayload;
      let preview: string;

      if (kind === 'defaults') {
        const settings = parseSettings(input);

        payload = { kind, settings: parseSettings({ ...defaults, ...settings }) };
        preview = `Новые настройки организации (полностью):\n${JSON.stringify(payload.settings, null, 2)}`;
      } else if (kind === 'venue') {
        const venue = parseVenue(input);

        payload = { kind, venue };
        preview = `Сохранить/заменить площадку:\n${JSON.stringify(venue, null, 2)}`;
      } else {
        const data = object(input);

        keys(data, [
          'venue',
          'date',
          'endDate',
          'registrationId',
          'announcementIds',
          'settings',
          'notifications',
        ]);
        const selector = text(data.venue, 'venue', 100).toLocaleLowerCase('en-CA');

        const venues = (
          await client.query<Venue>(
            'SELECT name, aliases, address, parking, contact, defaults FROM venues WHERE organisation_id = $1',
            [actor.organisationId],
          )
        ).rows;

        const matches = venues.filter((venue) =>
          [venue.name, venue.address, ...venue.aliases].some(
            (value) => value.toLocaleLowerCase('en-CA') === selector,
          ),
        );

        if (matches.length !== 1) {
          throw new DraftInputError(
            'Площадка не найдена или название неоднозначно. Укажите уникальное сохранённое имя.',
          );
        }

        const venue = matches[0];

        const settings = resolveSettings(
          defaults,
          venue.defaults,
          parseSettings(data.settings ?? {}),
        );
        const date = text(data.date, 'date');
        const endDate = data.endDate === undefined ? date : text(data.endDate, 'endDate');
        const startsAt = torontoInstant(date, settings.startTime);
        const endsAt = torontoInstant(endDate, settings.endTime);

        if (Date.parse(startsAt) <= Date.now() || Date.parse(endsAt) <= Date.parse(startsAt)) {
          throw new DraftInputError(
            'Начало должно быть в будущем, конец — после начала. Для ночного события укажите endDate.',
          );
        }

        const destinations = (
          await client.query<Destination>(
            'SELECT * FROM destinations WHERE organisation_id = $1 ORDER BY id',
            [actor.organisationId],
          )
        ).rows;
        const candidates = destinations.filter((d) => d.purposes.includes('registrations'));

        const registration =
          data.registrationId === undefined
            ? candidates.length === 1
              ? candidates[0]
              : undefined
            : candidates.find((d) => d.id === integer(data.registrationId, 'registrationId'));

        if (!registration) {
          throw new DraftInputError(
            'Укажите registrationId из назначений регистрации вашей организации.',
          );
        }

        const notificationOverrides = parseNotifications(data.notifications ?? {});

        for (const kind of notificationKinds) {
          for (const id of notificationOverrides[kind]?.destinationIds ?? []) {
            if (
              !destinations.some(
                (d) =>
                  d.id === id &&
                  d.purposes.includes(
                    kind === 'announcement' ? 'announcements' : 'notifications',
                  ) &&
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

        const snapshot = { venue, settings, date, endDate, startsAt, endsAt };

        payload = {
          kind,
          event: { snapshot, registration, announcements, notifications: notificationOverrides },
        };
        const body = renderEvent(snapshot);
        const announcementBody = renderAnnouncement(snapshot);

        if (
          announcements.length &&
          settings.announcementLink &&
          !registrationLink(registration.chat_id, registration.topic_id, 1)
        ) {
          throw new DraftInputError(
            'Ссылка доступна только для супергруппы. Укажите announcementLink: false или выберите супергруппу.',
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

        preview = `Уведомления: ${JSON.stringify(Object.fromEntries(notificationKinds.map((kind) => [kind, notificationPolicy(notifications.defaults, notificationOverrides, kind)])))}\n\nСобытие:\n${body}\n\nРегистрация: ${destinationLabel(registration)}\n\nАнонс: ${announcementBody}${settings.announcementLink ? '\n[Ссылка на регистрацию будет добавлена при публикации; доступ к закрытой группе требуется отдельно.]' : ''}\n\nНазначения анонсов:\n${announcements.map(destinationLabel).join('\n') || 'Нет'}`;
      }

      preview +=
        '\n\nПроверьте все данные, особенно реквизиты оплаты. Подтверждение действует 1 час. Подтверждение события сразу публикует регистрацию и выбранные анонсы.';
      const id = randomUUID();

      await client.query(
        `INSERT INTO admin_drafts (id, organisation_id, actor_id, source_chat_id, source_topic_id, settings_revision, kind, payload)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          id,
          actor.organisationId,
          actor.actorId,
          actor.chatId,
          actor.topicId,
          revision,
          kind,
          payload,
        ],
      );

      return { id, text: preview };
    });
  }

  async confirm(actor: DraftActor, id: string): Promise<{ eventId: number | null }> {
    if (!/^[a-f0-9-]{36}$/.test(id)) {
      throw unavailable();
    }

    const confirmed = await this.authorised(actor, async (client, revision) => {
      const result = await client.query<DraftRow>(
        `SELECT *, expires_at <= CURRENT_TIMESTAMP AS expired FROM admin_drafts
        WHERE id = $1 AND organisation_id = $2 AND actor_id = $3 AND source_chat_id = $4 AND source_topic_id = $5 FOR UPDATE`,
        [id, actor.organisationId, actor.actorId, actor.chatId, actor.topicId],
      );
      const draft = result.rows[0];

      if (draft?.confirmed_at && draft.event_id !== null && draft.payload.kind === 'event') {
        return { eventId: draft.event_id };
      }

      if (!draft || draft.expired || draft.confirmed_at || draft.settings_revision !== revision) {
        throw unavailable();
      }

      const payload = draft.payload;
      let eventId: number | null = null;

      if (payload.kind === 'defaults') {
        await client.query(
          'UPDATE organisations SET event_defaults = $1, settings_revision = settings_revision + 1 WHERE id = $2',
          [parseSettings(payload.settings), actor.organisationId],
        );
      } else if (payload.kind === 'venue') {
        const venue = parseVenue(payload.venue);

        await client.query(
          `INSERT INTO venues (organisation_id, name, aliases, address, parking, contact, defaults) VALUES ($1,$2,$3,$4,$5,$6,$7)
          ON CONFLICT (organisation_id, name) DO UPDATE SET aliases=EXCLUDED.aliases, address=EXCLUDED.address, parking=EXCLUDED.parking, contact=EXCLUDED.contact, defaults=EXCLUDED.defaults`,
          [
            actor.organisationId,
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
          [actor.organisationId],
        );
      } else {
        const { snapshot, registration, announcements } = payload.event;

        if (Date.parse(snapshot.startsAt) <= Date.now()) {
          throw unavailable();
        }

        for (const saved of [registration, ...announcements]) {
          const current = (
            await client.query<Destination>(
              'SELECT * FROM destinations WHERE id = $1 AND organisation_id = $2',
              [saved.id, actor.organisationId],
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

        const created = await client.query<{ id: number }>(
          `INSERT INTO events (organisation_id, chat_id, topic_id, description, max_attendees, snapshot, notification_settings, starts_at, ends_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
          [
            actor.organisationId,
            registration.chat_id,
            registration.topic_id,
            renderEvent(snapshot),
            snapshot.settings.max,
            payload.event,
            payload.event.notifications ?? {},
            snapshot.startsAt,
            snapshot.endsAt,
          ],
        );

        eventId = created.rows[0].id;
        await queuePublications(
          client,
          actor.organisationId,
          eventId,
          registration,
          renderEvent(snapshot),
          announcements,
          renderAnnouncement(snapshot),
          snapshot.settings.announcementLink ?? true,
        );
      }

      await client.query(
        'UPDATE admin_drafts SET confirmed_at = CURRENT_TIMESTAMP, event_id = $2 WHERE id = $1',
        [id, eventId],
      );

      return { eventId };
    });

    if (confirmed.eventId !== null) {
      wakeDeliveries();
    }

    return confirmed;
  }
}
