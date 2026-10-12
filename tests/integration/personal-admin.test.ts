import type { DraftActor } from '../../src/types/scope';
import { Pool } from 'pg';
import { applyMigrations } from '../../src/db/migrations';
import { OrganisationService } from '../../src/features/organisations/organisationService';
import { AdminSessionService } from '../../src/features/administration/adminSessionService';
import { EventDraftService } from '../../src/features/events/eventDraftService';
import { EventDiscoveryService } from '../../src/features/events/eventDiscoveryService';
import { NotificationService } from '../../src/features/delivery/notificationService';
import { PublicationService } from '../../src/features/delivery/publicationService';
import { PinService } from '../../src/features/delivery/pinService';

const port = Number(process.env.TEST_PG_PORT);

if (
  !/^soulful-test-[a-f0-9-]+$/.test(process.env.TEST_PG_CONTAINER || '') ||
  !Number.isInteger(port) ||
  port < 1 ||
  port > 65535
) {
  throw new Error('Run through yarn test:integration');
}

const pool = new Pool({
  host: '127.0.0.1',
  port,
  user: 'soulful_test',
  password: 'disposable-test-only',
  database: 'soulful_test',
  ssl: false,
});
const organisations = new OrganisationService(pool);
const drafts = new EventDraftService(pool);
const sessions = new AdminSessionService(pool);
const discovery = new EventDiscoveryService(pool);
let actor: DraftActor;
let other: number;
let eventId: number;

const settings = {
  startTime: '17:00',
  endTime: '22:00',
  price: 20,
  currency: 'CAD',
  payment: 'Synthetic payment',
  min: 2,
  max: 20,
};

const venue = {
  name: 'Test Hall',
  address: '1 Test',
  parking: 'Original parking',
  contact: '',
  aliases: [],
  defaults: {},
};

beforeEach(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await applyMigrations(pool);
  await organisations.bootstrapAppAdmin(1);
  const org = await organisations.create(1, 'Club A', 10);

  other = await organisations.create(1, 'Club B', 20);
  actor = { organisationId: org, actorId: 10, chatId: 10, topicId: 0, privateChat: true };
  await organisations.bind(10, org, -1001, 5, 'Players', ['registrations'], false);
  await organisations.bind(10, org, -1002, 2, 'News', ['announcements'], false);
  await organisations.bind(10, org, -1003, 0, 'Admins', ['admin', 'notifications'], true);
  await drafts.confirm(actor, (await drafts.prepare(actor, 'defaults', settings)).id);
  await drafts.confirm(actor, (await drafts.prepare(actor, 'venue', venue)).id);
  eventId = (
    await drafts.confirm(
      actor,
      (await drafts.prepare(actor, 'event', { venue: 'Test Hall', date: '2099-10-04' })).id,
    )
  ).eventId!;
});
afterAll(() => pool.end());

it('rejects removal of retained event destinations with a readable reason and no partial deletion', async () => {
  const config = await drafts.configuration(actor);
  const destination = config.destinations.find((d) => d.chat_id === '-1001')!;

  await expect(
    organisations.unbind(10, actor.organisationId, destination.id, config.revision),
  ).rejects.toThrow('используется');
  expect(
    (await organisations.destinations(10, actor.organisationId)).some(
      (d) => d.id === destination.id,
    ),
  ).toBe(true);
  expect((await drafts.configuration(actor)).revision).toBe(config.revision);
});

it('guards reviewed organisation-admin changes against stale roles and preserves the last administrator', async () => {
  const config = await drafts.configuration(actor);
  let session = await sessions.load(10, 10);

  session = await sessions.change(session, { organisationId: actor.organisationId });
  session = await sessions.change(session, {
    newForm: true,
    form: {
      kind: 'defaults',
      field: null,
      values: {},
      reviewed: true,
      ai: { request: 'Add admin 11' },
      setupReview: {
        kind: 'admin',
        userId: 11,
        enabled: true,
        revision: config.revision,
        text: 'Reviewed admin change',
      },
    },
  });
  await sessions.rememberAiMessage(session, 90);
  const restored = await new AdminSessionService(pool).load(10, 10);

  expect(restored.form?.setupReview).toMatchObject({ userId: 11, revision: config.revision });
  await organisations.setAdmin(10, actor.organisationId, 11, true, config.revision);
  await expect(
    organisations.setAdmin(10, actor.organisationId, 12, true, config.revision),
  ).rejects.toThrow('изменились');
  expect(await organisations.admins(10, actor.organisationId)).toEqual(['10', '11']);
  const next = await drafts.configuration(actor);

  await organisations.setAdmin(10, actor.organisationId, 11, false, next.revision);
  await expect(
    organisations.setAdmin(
      10,
      actor.organisationId,
      10,
      false,
      (await drafts.configuration(actor)).revision,
    ),
  ).rejects.toThrow('последнего');
});

it('retains a trusted connection target through restart and navigation, and invalidates it on organisation switching', async () => {
  let session = await sessions.load(10, 10);
  const target = { chatId: -1008, topicId: 4, title: 'New group' };

  session = await sessions.change(session, { organisationId: actor.organisationId });
  session = await sessions.change(session, {
    newForm: true,
    form: {
      kind: 'defaults',
      field: null,
      values: {},
      ai: { request: 'Connect this topic', connectTarget: target },
    },
  });
  await sessions.rememberAiMessage(session, 90);
  const restored = await new AdminSessionService(pool).load(10, 10);
  const changed = await sessions.change(restored, {});

  expect(changed.form?.ai?.connectTarget).toEqual(target);
  expect(changed.form?.ai?.messageId).toBeUndefined();
  await organisations.setAdmin(1, other, 10, true);
  const switched = await sessions.change(changed, { organisationId: other });

  expect(switched.form).toBeNull();
});

it('guards binding/removal reviews and prevents another organisation from taking over a chat', async () => {
  const config = await drafts.configuration(actor);

  await organisations.bind(
    10,
    actor.organisationId,
    -1008,
    4,
    'New admins',
    ['admin'],
    true,
    config.revision,
  );
  await expect(
    organisations.bind(
      10,
      actor.organisationId,
      -1008,
      4,
      'Wrong stale name',
      ['admin'],
      true,
      config.revision,
    ),
  ).rejects.toThrow('изменились');

  const destination = (await organisations.destinations(10, actor.organisationId)).find(
    (d) => d.chat_id === '-1008',
  )!;

  await expect(
    organisations.bind(20, other, -1008, 4, 'Takeover', ['admin'], true),
  ).rejects.toThrow('другой организации');
  await expect(
    organisations.unbind(10, actor.organisationId, destination.id, config.revision),
  ).rejects.toThrow('изменились');
  await organisations.unbind(
    10,
    actor.organisationId,
    destination.id,
    (await drafts.configuration(actor)).revision,
  );
  expect(
    (await organisations.destinations(10, actor.organisationId)).some(
      (d) => d.id === destination.id,
    ),
  ).toBe(false);
});

it('restores reviewed notification changes, claims once and rejects concurrent configuration and routing edits', async () => {
  const notification = new NotificationService(pool);
  const config = await drafts.configuration(actor);
  const expected = { settingsRevision: config.revision, eventRevision: 0 };
  let session = await sessions.load(10, 10);

  session = await sessions.change(session, { organisationId: actor.organisationId });
  session = await sessions.change(session, {
    newForm: true,
    form: {
      kind: 'edit',
      field: null,
      values: { eventId },
      reviewed: true,
      ai: { request: 'Enable event alerts' },
      deliveryReview: {
        kind: 'notifications',
        eventId,
        patch: { minimum_reached: { enabled: true } },
        ...expected,
        text: 'Reviewed event alerts',
      },
    },
  });
  await sessions.rememberAiMessage(session, 90);
  const restored = await new AdminSessionService(pool).load(10, 10);

  expect(restored.form?.deliveryReview).toMatchObject({ eventId, eventRevision: 0 });
  await sessions.change(restored, {});
  await expect(sessions.change(restored, {})).rejects.toThrow('Форма изменена');
  await notification.configure(actor, eventId, { minimum_reached: { enabled: true } }, expected);
  await expect(
    notification.configure(actor, eventId, { minimum_reached: { enabled: false } }, expected),
  ).rejects.toThrow('изменились');
  expect((await notification.configure(actor, eventId)).effective.minimum_reached.enabled).toBe(
    true,
  );
  const current = { settingsRevision: config.revision, eventRevision: 1 };

  await organisations.bind(
    10,
    actor.organisationId,
    -1003,
    0,
    'Renamed admins',
    ['admin', 'notifications'],
    true,
  );
  await expect(
    notification.configure(actor, eventId, { minimum_reached: { enabled: false } }, current),
  ).rejects.toThrow('изменились');
  expect((await notification.configure(actor, eventId)).effective.minimum_reached.enabled).toBe(
    true,
  );
});

it('guards pin reviews against event edits and revoked roles without modifying settings', async () => {
  const pins = new PinService(pool);
  const config = await drafts.configuration(actor);
  const expected = { settingsRevision: config.revision, eventRevision: 0 };

  await drafts.confirm(
    actor,
    (await drafts.prepare(actor, 'edit', { eventId, revision: 0, settings: { price: 25 } })).id,
  );
  await expect(pins.configure(actor, eventId, { registration: true }, expected)).rejects.toThrow(
    'изменились',
  );
  expect((await pins.configure(actor, eventId)).effective.registration).toBe(false);
  await organisations.setAdmin(1, actor.organisationId, 11, true);
  await organisations.setAdmin(1, actor.organisationId, 10, false);
  await expect(
    pins.configure(actor, eventId, { registration: true }, { ...expected, eventRevision: 1 }),
  ).rejects.toThrow('Нет доступа');
});

it('confirms actor-bound shared settings after restart without changing published event snapshots', async () => {
  const before = (
    await pool.query('SELECT snapshot,description FROM events WHERE id=$1', [eventId])
  ).rows[0];

  const preview = await drafts.prepare(actor, 'defaults', {
    price: 25,
    payment: 'Updated synthetic payment',
  });
  let session = await sessions.load(10, 10);

  session = await sessions.change(session, { organisationId: actor.organisationId });
  session = await sessions.change(session, {
    newForm: true,
    form: {
      kind: 'defaults',
      field: null,
      values: { price: 25 },
      draftId: preview.id,
      ai: { request: 'Set price 25' },
    },
  });
  await sessions.rememberAiMessage(session, 90);
  const restored = await new AdminSessionService(pool).load(10, 10);

  expect(restored.form?.ai?.messageId).toBe(90);
  await expect(drafts.confirm({ ...actor, organisationId: other }, preview.id)).rejects.toThrow();
  const claimed = await sessions.change(restored, {});

  expect(claimed.form?.ai?.messageId).toBeUndefined();
  expect(await drafts.confirm(actor, claimed.form!.draftId!)).toEqual({ eventId: null });
  expect((await drafts.configuration(actor)).defaults).toMatchObject({
    price: 25,
    payment: 'Updated synthetic payment',
    currency: 'CAD',
    max: 20,
  });
  expect(
    (await pool.query('SELECT snapshot,description FROM events WHERE id=$1', [eventId])).rows[0],
  ).toEqual(before);
  await expect(drafts.confirm(actor, preview.id)).rejects.toThrow();
});

it('rejects stale venue context before draft creation and stale settings reviews before confirmation', async () => {
  const config = await drafts.configuration(actor);

  await drafts.confirm(actor, (await drafts.prepare(actor, 'defaults', { price: 25 })).id);
  await expect(
    drafts.prepare(actor, 'venue', { ...venue, defaults: { startTime: '18:00' } }, config.revision),
  ).rejects.toThrow('устарел');
  const preview = await drafts.prepare(actor, 'defaults', { payment: 'New payment' });

  await drafts.confirm(actor, (await drafts.prepare(actor, 'defaults', { price: 30 })).id);
  await expect(drafts.confirm(actor, preview.id)).rejects.toThrow('устарел');
  expect((await drafts.configuration(actor)).defaults).toMatchObject({
    price: 30,
    payment: 'Synthetic payment',
  });
  expect((await drafts.configuration(actor)).venues[0].defaults).toEqual({});
});

it('restores AI reviews after restart, invalidates old replies on navigation and prevents delayed prompt takeover', async () => {
  let session = await sessions.load(10, 10);

  session = await sessions.change(session, { organisationId: actor.organisationId });
  const preview = await drafts.prepare(actor, 'event', { venue: 'Test Hall', date: '2099-10-18' });

  session = await sessions.change(session, {
    newForm: true,
    form: {
      kind: 'event',
      field: null,
      values: {},
      draftId: preview.id,
      ai: { request: 'Open Sunday', referenceTime: '2026-10-12T15:00:00.000Z' },
    },
  });
  await sessions.rememberAiMessage(session, 90);
  const restored = await new AdminSessionService(pool).load(10, 10);

  expect(restored.form?.ai).toEqual({
    request: 'Open Sunday',
    referenceTime: '2026-10-12T15:00:00.000Z',
    messageId: 90,
  });
  expect(restored.form?.draftId).toBe(preview.id);
  await expect(drafts.confirm({ ...actor, actorId: 11 }, preview.id)).rejects.toThrow();
  const navigated = await sessions.change(restored, {});

  expect(navigated.form?.ai?.messageId).toBeUndefined();
  expect(navigated.form?.ai?.referenceTime).toBe('2026-10-12T15:00:00.000Z');
  await sessions.rememberAiMessage(restored, 91);
  expect((await sessions.load(10, 10)).form?.ai?.messageId).toBeUndefined();
  await expect(sessions.change(restored, {})).rejects.toThrow('Форма изменена');
  await pool.query(
    "UPDATE admin_sessions SET form_expires_at=CURRENT_TIMESTAMP-INTERVAL '1 second' WHERE actor_id=10",
  );
  expect((await sessions.load(10, 10)).form).toBeNull();
});

it('resets only the rebound group session and rejects its old token while preserving unrelated sessions', async () => {
  await organisations.bind(10, actor.organisationId, -1005, 0, 'Temporary admins', ['admin'], true);
  let old = await sessions.load(10, -1005);

  old = await sessions.change(old, {
    newForm: true,
    form: { kind: 'event', field: 'date', values: { venue: 'Test Hall' } },
    eventList: { past: true, page: 2, search: 'Hall' },
  });
  await sessions.rememberPanel(old, 100);
  await sessions.rememberPrompt(old, 101);
  const privateSession = await sessions.load(10, 10);

  const binding = (await organisations.destinations(10, actor.organisationId)).find(
    (d) => d.chat_id === '-1005',
  )!;

  await organisations.unbind(10, actor.organisationId, binding.id);
  await organisations.setAdmin(1, other, 10, true);
  await organisations.bind(10, other, -1005, 0, 'New admins', ['admin'], true);
  await expect(sessions.load(10, -1005, old.token)).rejects.toThrow('устарело');
  const fresh = await sessions.load(10, -1005);

  expect(fresh).toMatchObject({
    organisation_id: other,
    form: null,
    event_list: null,
    panel_message_id: null,
    input_message_id: null,
  });
  expect(fresh.token).not.toBe(old.token);
  await expect(sessions.change(old, {})).rejects.toThrow();
  expect((await sessions.load(10, 10)).token).toBe(privateSession.token);
});

it('isolates group forms by admin and topic and restores prompts after restart', async () => {
  await organisations.setAdmin(1, actor.organisationId, 11, true);
  await organisations.bind(10, actor.organisationId, -1003, 7, 'Admin topic', ['admin'], true);
  let first = await sessions.load(10, -1003);

  first = await sessions.change(first, {
    newForm: true,
    form: {
      kind: 'event',
      field: 'date',
      values: { venue: 'Test Hall' },
    },
  });
  await sessions.rememberPrompt(first, 101);
  await sessions.rememberPanel(first, 100);

  const restarted = new AdminSessionService(pool);

  expect(await restarted.load(10, -1003, first.token)).toMatchObject({
    organisation_id: actor.organisationId,
    input_message_id: 101,
    panel_message_id: 100,
    form: { values: { venue: 'Test Hall' } },
  });
  expect((await restarted.load(11, -1003)).form).toBeNull();
  expect((await restarted.load(10, -1003, undefined, 7)).form).toBeNull();
  expect((await restarted.load(10, 10)).form).toBeNull();
  await expect(restarted.load(11, -1003, first.token)).rejects.toThrow('устарело');
  await expect(restarted.load(10, -1003, first.token, 7)).rejects.toThrow('устарело');
  await expect(restarted.load(10, -1003, undefined, 8)).rejects.toThrow('admin');
});

it('rechecks group roles/bindings and forbids group organisation switching', async () => {
  const session = await sessions.load(10, -1003);

  await organisations.setAdmin(1, other, 10, true);
  await expect(sessions.change(session, { organisationId: other })).rejects.toThrow('личном');
  await expect(sessions.load(20, -1003)).rejects.toThrow('Нет доступа');
  await pool.query("UPDATE destinations SET purposes=ARRAY['notifications'] WHERE chat_id=-1003");
  await expect(sessions.load(10, -1003)).rejects.toThrow('admin');
  await expect(sessions.change(session, {})).rejects.toThrow('admin');
});

it('invalidates old group input prompts when navigation or field state changes', async () => {
  let session = await sessions.load(10, -1003);

  session = await sessions.change(session, {
    newForm: true,
    form: {
      kind: 'event',
      field: 'date',
      values: {},
    },
  });
  await sessions.rememberPrompt(session, 101);
  const next = await sessions.change(await sessions.load(10, -1003), {});

  await sessions.rememberPrompt(session, 102);
  expect((await sessions.load(10, -1003)).input_message_id).toBeNull();
  await sessions.rememberPrompt(next, 103);
  expect((await sessions.load(10, -1003)).input_message_id).toBe(103);
});

it('creates and edits an event from the bound group with the same reviewed service flow', async () => {
  const session = await sessions.load(10, -1003);

  const groupActor: DraftActor = {
    actorId: Number(session.actor_id),
    chatId: Number(session.chat_id),
    topicId: session.topic_id ?? 0,
    organisationId: session.organisation_id!,
  };

  const preview = await drafts.prepare(groupActor, 'event', {
    venue: 'Test Hall',
    date: '2099-10-11',
  });
  const created = await drafts.confirm(groupActor, preview.id);

  expect(
    (await new PublicationService(pool).status(groupActor, created.eventId!)).destinations,
  ).toEqual(expect.arrayContaining([expect.objectContaining({ chat_id: '-1001', topic_id: 5 })]));
  const values = await drafts.editable(groupActor, created.eventId!);

  await drafts.confirm(
    groupActor,
    (
      await drafts.prepare(groupActor, 'edit', {
        ...values,
        settings: { ...(values.settings as Record<string, unknown>), price: 25 },
      })
    ).id,
  );
  expect((await discovery.event(groupActor, created.eventId!)).description).toContain('$25 CAD');
});

it('denies a revoked group admin and retains the private history boundary', async () => {
  await organisations.setAdmin(1, actor.organisationId, 11, true);
  const session = await sessions.load(10, -1003);

  await organisations.setAdmin(1, actor.organisationId, 10, false);
  await expect(sessions.load(10, -1003)).rejects.toThrow('Нет доступа');
  await expect(sessions.change(session, {})).rejects.toThrow('Нет доступа');
  await organisations.bind(11, actor.organisationId, -1004, 0, 'Public admins', ['admin'], false);
  await expect(
    discovery.history(
      { actorId: 11, chatId: -1004, topicId: 0, organisationId: actor.organisationId },
      eventId,
    ),
  ).rejects.toThrow('Нет доступа');
});

it('persists form returns and list position across restart and clears position on organisation switch', async () => {
  let session = await sessions.change(await sessions.load(10, 10), {
    organisationId: actor.organisationId,
  });
  const position = { past: true, page: 2, search: 'Test Hall' };

  session = await sessions.change(session, {
    eventList: position,
    newForm: true,
    form: { kind: 'edit', field: null, values: { eventId }, returnTo: 'event', advanced: true },
  });
  const restarted = new AdminSessionService(pool);
  const loaded = await restarted.load(10, 10);

  expect(loaded.event_list).toEqual(position);
  expect(loaded.form?.returnTo).toBe('event');
  expect(loaded.form?.advanced).toBe(true);
  await organisations.setAdmin(1, other, 10, true);
  const switched = await restarted.change(loaded, { organisationId: other });

  expect(switched.event_list).toBeNull();
  expect(switched.form).toBeNull();
});

it('authorises personal operations without binding the private chat and does not trust org selection or a forged private flag', async () => {
  expect(await discovery.list(actor)).toHaveLength(1);
  expect(await discovery.history(actor, eventId)).toEqual([]);
  await discovery.saveCard(actor, 77, eventId);
  expect(await discovery.lookup(actor, 77)).toBe(eventId);
  expect((await new PublicationService(pool).status(actor, eventId)).destinations).toHaveLength(2);
  await expect(discovery.list({ ...actor, organisationId: other })).rejects.toThrow('Нет доступа');
  await expect(drafts.settings({ ...actor, chatId: -1001 })).rejects.toThrow('admin');
  await expect(drafts.settings({ ...actor, privateChat: undefined })).rejects.toThrow('admin');
  await expect(drafts.settings({ ...actor, chatId: 20 })).rejects.toThrow('admin');
  await expect(discovery.list({ ...actor, topicId: 5 })).rejects.toThrow('admin');
  await organisations.bind(
    10,
    actor.organisationId,
    10,
    0,
    'Legacy personal admin',
    ['admin'],
    true,
  );
  const spoofed = { ...actor, actorId: 1, chatId: 10 };

  await expect(drafts.settings(spoofed)).rejects.toThrow('совпадать');
  await expect(new PublicationService(pool).status(spoofed, eventId)).rejects.toThrow('совпадать');
  expect(await discovery.list({ ...actor, actorId: 1, chatId: 1 })).toHaveLength(1);
});

it('persists selected org and one form through fresh service instances, expires forms and rejects stale token/source/version', async () => {
  let session = await sessions.load(10, 10);

  session = await sessions.change(session, { organisationId: actor.organisationId });
  session = await sessions.change(session, {
    form: { kind: 'event', field: 'date', values: { venue: 'Test Hall' } },
    newForm: true,
  });
  const restarted = await new AdminSessionService(pool).load(10, 10, session.token);

  expect(restarted.form?.values.venue).toBe('Test Hall');
  expect(restarted.organisation_id).toBe(actor.organisationId);
  await expect(sessions.load(20, 20, session.token)).rejects.toThrow('устарело');
  await expect(sessions.load(10, 20)).rejects.toThrow('личном');
  await expect(sessions.change(session, { organisationId: other, form: null })).rejects.toThrow(
    'Нет доступа',
  );

  const moved = await sessions.change(session, {
    form: { kind: 'defaults', field: null, values: {} },
    newForm: true,
  });

  await expect(sessions.load(10, 10, session.token)).rejects.toThrow('устарело');
  await expect(sessions.change(session, {})).rejects.toThrow('изменена');
  await pool.query(
    "UPDATE admin_sessions SET form_expires_at=CURRENT_TIMESTAMP-INTERVAL '1 second' WHERE actor_id=10",
  );
  expect((await sessions.load(10, 10)).form).toBeNull();
  expect(moved.form?.kind).toBe('defaults');
});

it('rechecks revoked roles on drafts, forms, history and publication even with a stored selection', async () => {
  let session = await sessions.load(10, 10);

  session = await sessions.change(session, { organisationId: actor.organisationId });

  const preview = await drafts.prepare(actor, 'edit', {
    eventId,
    revision: 0,
    settings: { price: 25 },
  });

  await organisations.setAdmin(1, actor.organisationId, 11, true);
  await organisations.setAdmin(1, actor.organisationId, 10, false);
  await expect(sessions.change(session, {})).rejects.toThrow('Нет доступа');
  await expect(drafts.confirm(actor, preview.id)).rejects.toThrow('Нет доступа');
  await expect(discovery.history(actor, eventId)).rejects.toThrow('Нет доступа');
  await expect(new PublicationService(pool).status(actor, eventId)).rejects.toThrow('недоступно');
});

it('applies reviewed edits atomically, preserves venue snapshot on unrelated changes and never rewrites old announcements', async () => {
  await drafts.confirm(
    actor,
    (await drafts.prepare(actor, 'venue', { ...venue, parking: 'Changed venue later' })).id,
  );

  const announcement = (
    await pool.query(
      "SELECT body FROM event_publications WHERE event_id=$1 AND kind='announcement'",
      [eventId],
    )
  ).rows[0].body;

  const preview = await drafts.prepare(actor, 'edit', {
    eventId,
    revision: 0,
    date: '2099-10-11',
    settings: { price: 30, payment: 'New synthetic payment', min: 3, max: 15 },
  });

  await drafts.confirm(actor, preview.id);
  const row = (await pool.query('SELECT * FROM events WHERE id=$1', [eventId])).rows[0];

  expect(row.revision).toBe(1);
  expect(row.max_attendees).toBe(15);
  expect(row.snapshot.snapshot.settings.price).toBe(30);
  expect(row.snapshot.snapshot.venue.parking).toBe('Original parking');
  expect(row.description).toContain('New synthetic payment');
  expect(row.starts_at.toISOString()).toBe(row.snapshot.snapshot.startsAt);
  expect(row.roster_dirty).toBe(true);
  expect(
    (
      await pool.query(
        "SELECT body FROM event_publications WHERE event_id=$1 AND kind='announcement'",
        [eventId],
      )
    ).rows[0].body,
  ).toBe(announcement);
  expect(
    (
      await pool.query(
        "SELECT body FROM event_publications WHERE event_id=$1 AND kind='registration'",
        [eventId],
      )
    ).rows[0].body,
  ).toBe(row.description);
  expect((await drafts.confirm(actor, preview.id)).edited).toBe(true);
  expect(
    (await pool.query('SELECT revision FROM events WHERE id=$1', [eventId])).rows[0].revision,
  ).toBe(1);
});

it('rejects concurrent stale edit confirmations and capacity below current attendance without partial writes', async () => {
  const first = await drafts.prepare(actor, 'edit', {
    eventId,
    revision: 0,
    settings: { price: 25 },
  });

  const second = await drafts.prepare(actor, 'edit', {
    eventId,
    revision: 0,
    settings: { price: 30 },
  });

  const outcomes = await Promise.allSettled([
    drafts.confirm(actor, first.id),
    drafts.confirm(actor, second.id),
  ]);

  expect(outcomes.filter((row) => row.status === 'fulfilled')).toHaveLength(1);

  const revision = (await pool.query('SELECT revision FROM events WHERE id=$1', [eventId])).rows[0]
    .revision;

  const capacity = await drafts.prepare(actor, 'edit', {
    eventId,
    revision,
    settings: { max: 2, min: 1 },
  });

  await pool.query("INSERT INTO attendees (event_id,name) VALUES ($1,'A'),($1,'B'),($1,'C')", [
    eventId,
  ]);
  await expect(drafts.confirm(actor, capacity.id)).rejects.toThrow('меньше');
  expect(
    (await pool.query('SELECT max_attendees,revision FROM events WHERE id=$1', [eventId])).rows[0],
  ).toEqual({ max_attendees: 20, revision });
  await expect(
    drafts.prepare(actor, 'edit', { eventId, revision, settings: { max: 2, min: 1 } }),
  ).rejects.toThrow('меньше');
});

it('changes minimum without generating historical alerts, applies notification toggles immediately and checks selected destinations', async () => {
  const notification = new NotificationService(pool);

  await notification.configure(actor, eventId, { minimum_reached: { enabled: true } });

  const revision = (await pool.query('SELECT revision FROM events WHERE id=$1', [eventId])).rows[0]
    .revision;

  await drafts.confirm(
    actor,
    (await drafts.prepare(actor, 'edit', { eventId, revision, settings: { min: 1 } })).id,
  );
  expect(
    (await pool.query("SELECT count(*) FROM event_publications WHERE kind='minimum_reached'"))
      .rows[0].count,
  ).toBe('0');
  await notification.configure(actor, eventId, { minimum_reached: { enabled: false } });
  expect((await notification.configure(actor, eventId)).effective.minimum_reached.enabled).toBe(
    false,
  );
  await expect(
    notification.configure(actor, eventId, { minimum_reached: { destinationIds: [999] } }),
  ).rejects.toThrow('Недопустимое');
});

it('edits all structured fields and custom text, handles deleted posts and scopes known people to their organisations', async () => {
  await drafts.confirm(
    actor,
    (
      await drafts.prepare(actor, 'venue', {
        ...venue,
        name: 'Other Hall',
        address: '90 Test',
        parking: 'New parking',
      })
    ).id,
  );
  await pool.query('UPDATE events SET registration_deleted=TRUE WHERE id=$1', [eventId]);
  await drafts.confirm(
    actor,
    (
      await drafts.prepare(actor, 'edit', {
        eventId,
        revision: 0,
        venue: 'Other Hall',
        date: '2099-10-11',
        endDate: '2099-10-12',
        settings: {
          startTime: '18:00',
          endTime: '02:00',
          price: 50,
          currency: 'CAD',
          payment: 'Updated payment',
          min: 4,
          max: 30,
        },
        registrationText: 'Custom signup text',
      })
    ).id,
  );
  const row = (await pool.query('SELECT * FROM events WHERE id=$1', [eventId])).rows[0];

  expect(row.description).toBe('Custom signup text');
  expect(row.snapshot.snapshot.venue.parking).toBe('New parking');
  expect(row.snapshot.snapshot.settings).toMatchObject({
    startTime: '18:00',
    endTime: '02:00',
    min: 4,
    max: 30,
    price: 50,
  });
  expect(row.roster_dirty).toBe(false);
  expect(row.registration_deleted).toBe(true);
  await sessions.remember(10, 'Admin A', 'admin_a');
  await sessions.remember(20, 'Admin B', 'admin_b');
  expect((await sessions.people(actor)).map((user) => user.display_name)).toEqual(['Admin A']);
});

it('preserves legacy command edits when preparing full structured edits', async () => {
  await pool.query(
    'UPDATE events SET max_attendees=35,description=$2,revision=revision+1 WHERE id=$1',
    [eventId, 'Manually revised text'],
  );
  const editable = await drafts.editable(actor, eventId);

  expect(editable.settings).toMatchObject({ max: 35 });
  expect(editable.registrationText).toBe('Manually revised text');
  await drafts.confirm(
    actor,
    (await drafts.prepare(actor, 'edit', { eventId, revision: 1, settings: { price: 30 } })).id,
  );

  const row = (
    await pool.query('SELECT description,max_attendees,snapshot FROM events WHERE id=$1', [eventId])
  ).rows[0];

  expect(row.description).toBe('Manually revised text');
  expect(row.max_attendees).toBe(35);
  expect(row.snapshot.snapshot.settings.max).toBe(35);
});

it('deduplicates organisation creation across retries and rejects reuse for a different request', async () => {
  const key = '11111111-1111-4111-8111-111111111111';

  const ids = await Promise.all([
    organisations.create(1, 'New club', 30, key),
    organisations.create(1, 'New club', 30, key),
  ]);

  expect(ids[0]).toBe(ids[1]);
  await expect(organisations.create(1, 'Other club', 30, key)).rejects.toThrow('уже использована');
  await expect(organisations.create(10, 'New club', 30, key)).rejects.toThrow('Нет доступа');
  expect(
    (await pool.query('SELECT count(*) FROM organisations WHERE creation_key=$1', [key])).rows[0]
      .count,
  ).toBe('1');
});

it('clears forms on organisation changes in the service and rejects writes after fixed form expiry', async () => {
  await organisations.setAdmin(1, other, 10, true);
  let session = await sessions.load(10, 10);

  session = await sessions.change(session, { organisationId: actor.organisationId });
  session = await sessions.change(session, {
    form: { kind: 'event', field: 'date', values: { payment: 'Club A private input' } },
    newForm: true,
  });
  const changed = await sessions.change(session, { organisationId: other });

  expect(changed.form).toBeNull();

  const active = await sessions.change(changed, {
    form: { kind: 'event', field: 'date', values: {} },
    newForm: true,
  });

  await pool.query(
    "UPDATE admin_sessions SET form_expires_at=CURRENT_TIMESTAMP-INTERVAL '1 second' WHERE actor_id=10",
  );
  await expect(
    sessions.change(active, {
      form: { kind: 'event', field: null, values: { date: '2099-10-04' } },
    }),
  ).rejects.toThrow('Форма изменена');
});

it('resolves a button-selected venue by its scoped ID even when aliases are ambiguous', async () => {
  await drafts.confirm(
    actor,
    (
      await drafts.prepare(actor, 'venue', {
        ...venue,
        name: 'Other Hall',
        aliases: ['Test Hall'],
        parking: 'Other parking',
      })
    ).id,
  );
  await expect(
    drafts.prepare(actor, 'event', { venue: 'Test Hall', date: '2099-10-11' }),
  ).rejects.toThrow('неоднозначно');

  const selected = (await drafts.configuration(actor)).venues.find(
    (row) => row.name === 'Test Hall',
  );

  const result = await drafts.confirm(
    actor,
    (
      await drafts.prepare(actor, 'event', {
        venue: 'Test Hall',
        venueId: selected!.id,
        date: '2099-10-11',
      })
    ).id,
  );

  expect(
    (await pool.query('SELECT snapshot FROM events WHERE id=$1', [result.eventId])).rows[0].snapshot
      .snapshot.venue.parking,
  ).toBe('Original parking');
});

it('persists one private panel across reload and ignores delayed writes from an older revision', async () => {
  const first = await sessions.load(actor.actorId, actor.actorId);

  await sessions.rememberPanel(first, 42);
  const loaded = await sessions.load(actor.actorId, actor.actorId);

  expect(loaded.panel_message_id).toBe(42);
  const newer = await sessions.change(loaded, {});

  await sessions.rememberPanel(newer, 43);
  await sessions.rememberPanel(first, 44);
  expect((await sessions.load(actor.actorId, actor.actorId)).panel_message_id).toBe(43);
});

it('refreshes reused card mappings and refuses to take another actor card', async () => {
  const groupActor = { ...actor, chatId: -1003, privateChat: false };

  await discovery.saveCard(groupActor, 42, eventId);
  await discovery.saveCard(groupActor, 42, null, null, 'Test');
  expect(await discovery.mapping(groupActor, 42, true)).toMatchObject({
    event_id: null,
    search: 'Test',
  });
  await pool.query('UPDATE event_cards SET actor_id=456 WHERE message_id=42');
  await discovery.saveCard(groupActor, 42, eventId);
  expect(
    (await pool.query('SELECT actor_id,event_id FROM event_cards WHERE message_id=42')).rows[0],
  ).toEqual({ actor_id: '456', event_id: null });
});
