import { settingsSummary, venueSummary, formattedEvent } from './eventPresentation';
import { parsePins, pinConfiguration, pinKinds } from './pinService';
import type { PinSettings } from './pinService';
import { requireAdminSource } from './adminAccess';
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
  venueHours,
  resolveSettings,
  resolveEventDate,
  validateSchedule,
  torontoInstant,
  renderEvent,
  renderAnnouncement,
} from './eventDraftValues';

export interface DraftActor {
  organisationId: number;
  actorId: number;
  chatId: number;
  topicId: number;
  privateChat?: boolean;
}

export type EventPayload = {
  snapshot: EventSnapshot;
  registration: Destination;
  announcements: Destination[];
  notifications?: NotificationSettings;
  pins?: PinSettings;
  registrationText?: string;
};

type DraftPayload =
  | { kind: 'defaults'; settings: Partial<Settings> }
  | { kind: 'venue'; venue: Venue }
  | { kind: 'event' | 'edit'; event: EventPayload };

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

interface DraftRow {
  id: string;
  payload: DraftPayload;
  settings_revision: number;
  confirmed_at: Date | null;
  event_id: number | null;
  expired: boolean;
  target_event_id: number | null;
  event_revision: number | null;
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

      if (!org.rowCount) {
        throw new DraftInputError('Организация недоступна.');
      }

      await requireAdminSource(client, actor);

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

  async configuration(actor: DraftActor): Promise<{
    revision: number;
    defaults: Partial<Settings>;
    venues: (Venue & { id: number })[];
    destinations: Destination[];
  }> {
    return this.authorised(actor, async (client, revision, defaults) => {
      const venues = (
        await client.query<Venue & { id: number }>(
          'SELECT id,name,aliases,address,parking,contact,defaults FROM venues WHERE organisation_id=$1 ORDER BY name',
          [actor.organisationId],
        )
      ).rows;

      const destinations = (
        await client.query<Destination>(
          'SELECT * FROM destinations WHERE organisation_id=$1 ORDER BY id',
          [actor.organisationId],
        )
      ).rows;

      return {
        revision,
        defaults,
        venues: venues.map((venue) => ({ ...venue, defaults: venueHours(venue.defaults) })),
        destinations,
      };
    });
  }

  async editable(actor: DraftActor, eventId: number): Promise<Record<string, unknown>> {
    return this.authorised(actor, async (client) => {
      const event = (
        await client.query<{
          revision: number;
          snapshot: EventPayload | null;
          description: string;
          max_attendees: number;
        }>(
          'SELECT revision,snapshot,description,max_attendees FROM events WHERE id=$1 AND organisation_id=$2',
          [eventId, actor.organisationId],
        )
      ).rows[0];

      if (!event) {
        throw unavailable();
      }

      const saved = event.snapshot;

      return {
        eventId,
        revision: event.revision,
        ...(saved
          ? {
              venue: saved.snapshot.venue.name,
              date: saved.snapshot.date,
              endDate: saved.snapshot.endDate,
              settings: { ...saved.snapshot.settings, max: event.max_attendees },
              registrationText:
                saved.registrationText ??
                (event.description === renderEvent(saved.snapshot) ? undefined : event.description),
            }
          : { settings: { max: event.max_attendees }, registrationText: event.description }),
      };
    });
  }

  async settings(actor: DraftActor): Promise<string> {
    return this.authorised(actor, async (client, _revision, defaults) => {
      const venues = await client.query<Venue>(
        'SELECT name, aliases, address, parking, contact, defaults FROM venues WHERE organisation_id = $1 ORDER BY name',
        [actor.organisationId],
      );

      return `Настройки организации:\n${settingsSummary(defaults)}\n\nПлощадки:\n${venues.rows.map(venueSummary).join('\n\n') || 'Площадок нет.'}`;
    });
  }

  async prepare(
    actor: DraftActor,
    kind: 'defaults' | 'venue' | 'event' | 'edit',
    input: unknown,
    expectedSettingsRevision?: number,
  ): Promise<Preview> {
    return this.authorised(actor, async (client, revision, defaults) => {
      if (expectedSettingsRevision !== undefined && expectedSettingsRevision !== revision) {
        throw unavailable();
      }

      let payload: DraftPayload;
      let preview: string;
      let targetEventId: number | null = null;
      let eventRevision: number | null = null;

      if (kind === 'defaults') {
        const settings = parseSettings(input);

        payload = { kind, settings: parseSettings({ ...defaults, ...settings }) };
        preview = `Новые настройки организации (полностью):\n${settingsSummary(payload.settings)}`;
      } else if (kind === 'venue') {
        const venue = parseVenue(input);

        payload = { kind, venue };
        preview = `Сохранить/заменить площадку:\n${venueSummary(venue)}`;
      } else {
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

        const selector =
          data.venue === undefined && existing
            ? existing.snapshot.venue.name.toLocaleLowerCase('en-CA')
            : text(data.venue, 'venue', 100).toLocaleLowerCase('en-CA');

        const venues = (
          await client.query<Venue & { id: number }>(
            'SELECT id, name, aliases, address, parking, contact, defaults FROM venues WHERE organisation_id = $1',
            [actor.organisationId],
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

        const oneOffVenue =
          data.oneOffVenue === undefined ? undefined : parseVenue(data.oneOffVenue);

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

        const chosenVenue =
          oneOffVenue ?? (keepVenue && existing ? existing.snapshot.venue : matches[0]);
        const venue = { ...chosenVenue, defaults: venueHours(chosenVenue.defaults) };

        const settings = resolveSettings(
          defaults,
          venue.defaults,
          parseSettings({
            ...(existing?.snapshot.settings ?? {}),
            ...(savedEvent ? { max: savedEvent.max_attendees } : {}),
            ...object(data.settings ?? {}),
          }),
        );
        const date = resolveEventDate(text(data.date ?? existing?.snapshot.date, 'date'));

        const endDate =
          data.endDate === undefined
            ? data.date === undefined
              ? (existing?.snapshot.endDate ?? date)
              : date
            : resolveEventDate(text(data.endDate, 'endDate'), date);
        const startsAt = torontoInstant(date, settings.startTime);
        const endsAt = torontoInstant(endDate, settings.endTime);

        validateSchedule(
          startsAt,
          endsAt,
          !existing || Date.parse(existing.snapshot.startsAt) > Date.now(),
        );

        const destinations = (
          await client.query<Destination>(
            'SELECT * FROM destinations WHERE organisation_id = $1 ORDER BY id',
            [actor.organisationId],
          )
        ).rows;
        const candidates = destinations.filter((d) => d.purposes.includes('registrations'));

        const registration = savedEvent
          ? candidates.find(
              (d) => d.chat_id === savedEvent.chat_id && d.topic_id === savedEvent.topic_id,
            )
          : data.registrationId === undefined
            ? candidates.length === 1
              ? candidates[0]
              : undefined
            : candidates.find((d) => d.id === integer(data.registrationId, 'registrationId'));

        if (!registration) {
          throw new DraftInputError(
            'Укажите registrationId из назначений регистрации вашей организации.',
          );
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

        const snapshot: EventSnapshot = {
          presentationVersion: 3,
          venue,
          settings,
          date,
          endDate,
          startsAt,
          endsAt,
        };

        const registrationText =
          data.registrationText === undefined
            ? (existing?.registrationText ??
              (savedEvent && existing && savedEvent.description !== renderEvent(existing.snapshot)
                ? savedEvent.description
                : undefined))
            : text(data.registrationText, 'registrationText', 2500, true) || undefined;

        payload = {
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

            return `${labels[kind]}: ${policy.enabled ? 'вкл' : 'выкл'}; ${targets.map(destinationLabel).join(', ') || 'назначений нет'}`;
          })
          .join('\n');

        const customDetails = registrationText
          ? `\n\nПараметры события:\n${formattedEvent({ ...snapshot, settings: { ...settings, template: '' } })}`
          : '';

        preview = `${kind === 'edit' ? 'Изменения регистрации' : 'Новое событие'}${customDetails}\n\nТекст регистрации:\n${body}\n\nПлощадка: ${venue.name}\nЧасовой пояс: America/Toronto\nМинимум участников: ${settings.min}. Максимум: ${settings.max}.\n\nЗакрепление регистрации: ${effectivePins.registration ? 'вкл' : 'выкл'}; анонсов: ${effectivePins.announcement ? 'вкл' : 'выкл'}\n\n${notificationSummary}\n\nРегистрация: ${destinationLabel(registration)}${kind === 'event' ? `\n\nАнонс:\n${announcementBody}${settings.announcementLink ? '\n[Ссылка на регистрацию будет добавлена при публикации; доступ к закрытой группе требуется отдельно.]' : ''}\n\nНазначения анонсов:\n${announcements.map(destinationLabel).join('\n') || 'Нет'}` : ''}`;
      }

      preview +=
        '\n\nПроверьте все данные, особенно реквизиты оплаты. Подтверждение действует 1 час.' +
        (kind === 'edit'
          ? '\nПодтверждение обновит регистрацию.'
          : kind === 'event'
            ? '\nПодтверждение сразу публикует регистрацию и выбранные анонсы.'
            : '\nПодтверждение сохранит настройки.');
      const id = randomUUID();

      await client.query(
        `INSERT INTO admin_drafts (id, organisation_id, actor_id, source_chat_id, source_topic_id, settings_revision, kind, payload, target_event_id, event_revision)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          id,
          actor.organisationId,
          actor.actorId,
          actor.chatId,
          actor.topicId,
          revision,
          kind,
          payload,
          targetEventId,
          eventRevision,
        ],
      );

      return { id, text: preview };
    });
  }

  async confirm(
    actor: DraftActor,
    id: string,
  ): Promise<{ eventId: number | null; edited?: boolean }> {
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

      if (
        draft?.confirmed_at &&
        draft.event_id !== null &&
        ['event', 'edit'].includes(draft.payload.kind)
      ) {
        return {
          eventId: draft.event_id,
          ...(draft.payload.kind === 'edit' ? { edited: true } : {}),
        };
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
        const venue = parseVenue(payload.venue, true);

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

        if (payload.kind === 'event') {
          validateSchedule(snapshot.startsAt, snapshot.endsAt, true);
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

        if (payload.kind === 'edit') {
          const event = (
            await client.query<{ revision: number; starts_at: Date | null }>(
              'SELECT revision,starts_at FROM events WHERE id=$1 AND organisation_id=$2 FOR UPDATE',
              [draft.target_event_id, actor.organisationId],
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
            throw new DraftInputError(
              'Максимум меньше текущего числа участников. Изменения не сохранены.',
            );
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
              actor.organisationId,
            ],
          );
          await client.query(
            "UPDATE event_publications SET body=$1 WHERE event_id=$2 AND organisation_id=$3 AND kind='registration' AND state IN ('pending','failed')",
            [
              payload.event.registrationText ?? renderEvent(snapshot),
              draft.target_event_id,
              actor.organisationId,
            ],
          );
          eventId = draft.target_event_id;
        } else {
          const created = await client.query<{ id: number }>(
            `INSERT INTO events (organisation_id, chat_id, topic_id, description, max_attendees, snapshot, notification_settings, starts_at, ends_at, pin_settings)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
            [
              actor.organisationId,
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

          eventId = created.rows[0].id;
          await queuePublications(
            client,
            actor.organisationId,
            eventId,
            registration,
            payload.event.registrationText ?? renderEvent(snapshot),
            announcements,
            renderAnnouncement(snapshot),
            snapshot.settings.announcementLink ?? true,
          );
        }
      }

      await client.query(
        'UPDATE admin_drafts SET confirmed_at = CURRENT_TIMESTAMP, event_id = $2 WHERE id = $1',
        [id, eventId],
      );

      return { eventId, ...(payload.kind === 'edit' ? { edited: true } : {}) };
    });

    if (confirmed.eventId !== null) {
      wakeDeliveries();
    }

    return confirmed;
  }
}
