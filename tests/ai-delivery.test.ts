import {
  handleAiDelivery,
  notificationChanges,
} from '../src/features/delivery/commands/aiDelivery';
import { confirm } from '../src/features/administration/menu/actions';
import { NotificationService } from '../src/features/delivery/notificationService';
import { PinService } from '../src/features/delivery/pinService';
import { publications } from '../src/features/delivery/publications';
import { adminSessions } from '../src/features/administration/adminSessions';
import { eventDiscovery } from '../src/features/events/eventDiscovery';
import { organisations } from '../src/features/organisations/organisations';
import { parseEventIntent, type EventIntent } from '../src/ai/eventIntent';
import { context, user } from './fixtures';
import type { AdminSession } from '../src/features/administration/adminSessionService';
import type { EventCard } from '../src/features/events/eventDiscoveryService';
import type { EventDraftService } from '../src/features/events/eventDraftService';

const base: EventIntent = {
  action: 'set_notifications',
  venueRef: null,
  eventRef: null,
  date: null,
  endDate: null,
  startTime: null,
  endTime: null,
  missing: null,
  deliveryScope: 'org',
};

const saved: Awaited<ReturnType<EventDraftService['configuration']>> = {
  revision: 3,
  defaults: {},
  venues: [],
  destinations: [
    {
      id: 10,
      organisation_id: 1,
      chat_id: '-1001',
      topic_id: 0,
      name: 'Admins',
      purposes: ['notifications', 'admin'],
      is_private: true,
    },
    {
      id: 20,
      organisation_id: 1,
      chat_id: '-1002',
      topic_id: 2,
      name: 'News topic',
      purposes: ['announcements', 'notifications'],
      is_private: false,
    },
  ],
};

const event: EventCard = {
  id: 7,
  revision: 2,
  venue: 'Hall',
  starts_at: new Date('2099-10-18T22:00:00Z'),
  ends_at: new Date('2099-10-19T03:00:00Z'),
  description: 'Saved event',
  attendance: 5,
  max_attendees: 25,
  registration_deleted: false,
};

const session: AdminSession = {
  actor_id: '123',
  chat_id: '123',
  organisation_id: 1,
  revision: 1,
  token: 'token',
  form: null,
  form_expires_at: null,
};

function fixture() {
  const value = context({
    update_id: 1,
    message: {
      message_id: 10,
      date: 0,
      from: user,
      chat: { id: 123, type: 'private', first_name: 'User' },
      text: 'Explicit request',
    },
  });

  value.ctx.destination = undefined;
  value.ctx.adminSession = { ...session };
  value.ctx.adminActor = {
    organisationId: 1,
    actorId: 123,
    chatId: 123,
    topicId: 0,
    privateChat: true,
  };

  return value;
}

beforeEach(() => {
  jest
    .spyOn(NotificationService.prototype, 'configure')
    .mockResolvedValue({ defaults: {}, overrides: {}, effective: {} });
  jest.spyOn(PinService.prototype, 'configure').mockResolvedValue({
    defaults: {},
    overrides: {},
    effective: { registration: false, announcement: false },
  });
  jest.mocked(adminSessions.change).mockImplementation(async (old, patch) => ({
    ...old,
    revision: old.revision + 1,
    token: 'new-token',
    form: patch.form === undefined ? old.form : patch.form,
  }));
  jest
    .mocked(publications.status)
    .mockResolvedValue({ eventId: 7, deleted: false, destinations: [] });
  jest
    .mocked(publications.publish)
    .mockResolvedValue({ eventId: 7, deleted: false, destinations: [] });
  jest.mocked(eventDiscovery.event).mockResolvedValue(event);
  jest.mocked(organisations.list).mockResolvedValue([{ id: 1, name: 'Club' }]);
});

afterEach(() => jest.restoreAllMocks());

it('resolves only eligible private notification destinations and rejects invented/foreign references', () => {
  expect(
    notificationChanges(
      {
        ...base,
        notificationPatch: { minimum_reached: { enabled: true, destinationRefs: ['D1'] } },
      },
      saved,
    ),
  ).toEqual({ minimum_reached: { enabled: true, destinationIds: [10] } });

  for (const ref of ['D2', 'D3']) {
    expect(() =>
      notificationChanges(
        {
          ...base,
          notificationPatch: { minimum_reached: { enabled: true, destinationRefs: [ref] } },
        },
        saved,
      ),
    ).toThrow('закрытый');
  }
});

it('prepares a readable notification review and mutates only on confirmation with guarded revisions', async () => {
  const { ctx, telegram } = fixture();

  await handleAiDelivery(
    ctx,
    ctx.adminSession!,
    { ...base, notificationPatch: { minimum_reached: { enabled: true, destinationRefs: ['D1'] } } },
    saved,
    [event],
    'Enable organisation minimum alerts to Admins',
  );
  expect(NotificationService.prototype.configure).toHaveBeenCalledWith(
    expect.anything(),
    null,
    undefined,
    { settingsRevision: 3, eventRevision: null },
  );
  expect(JSON.stringify(telegram.mock.calls)).toContain('Admins');
  expect(ctx.adminSession?.form?.deliveryReview?.kind).toBe('notifications');
  expect(publications.publish).not.toHaveBeenCalled();
  await confirm(ctx, ctx.adminSession!);
  expect(NotificationService.prototype.configure).toHaveBeenCalledWith(
    expect.anything(),
    null,
    { minimum_reached: { enabled: true, destinationIds: [10] } },
    expect.objectContaining({ settingsRevision: 3 }),
  );
  expect(ctx.adminSession?.form).toBeNull();
});

it('retains the delivery review when its guarded mutation fails', async () => {
  const { ctx } = fixture();

  await handleAiDelivery(
    ctx,
    ctx.adminSession!,
    { ...base, notificationPatch: { minimum_reached: { enabled: true, destinationRefs: ['D1'] } } },
    saved,
    [event],
    'Enable organisation minimum alerts to Admins',
  );
  const review = ctx.adminSession!.form;

  jest
    .spyOn(NotificationService.prototype, 'configure')
    .mockRejectedValueOnce(new Error('Revision changed'));
  jest.mocked(adminSessions.change).mockClear();

  await expect(confirm(ctx, ctx.adminSession!)).rejects.toThrow('Revision changed');
  expect(ctx.adminSession?.form).toBe(review);
  expect(adminSessions.change).not.toHaveBeenCalled();
});

it('asks about ambiguous scope instead of changing all organisation preferences', async () => {
  const { ctx, telegram } = fixture();

  await handleAiDelivery(
    ctx,
    ctx.adminSession!,
    { ...base, deliveryScope: null, notificationPatch: { announcement: { enabled: false } } },
    saved,
    [event],
    'Turn off announcements',
  );
  expect(NotificationService.prototype.configure).not.toHaveBeenCalled();
  expect(JSON.stringify(telegram.mock.calls)).toContain('всей организации');
  expect(ctx.adminSession?.form?.ai?.request).toBe('Turn off announcements');
});

it('reviews event pin inheritance and preserves the event revision', async () => {
  const { ctx } = fixture();

  await handleAiDelivery(
    ctx,
    ctx.adminSession!,
    {
      ...base,
      action: 'set_pins',
      deliveryScope: 'event',
      eventRef: 'E1',
      pinPatch: { registration: null },
    },
    saved,
    [event],
    'Use organisation signup pins for this event',
  );
  expect(ctx.adminSession?.form?.deliveryReview).toMatchObject({
    kind: 'pins',
    eventId: 7,
    eventRevision: 2,
    patch: { registration: null },
  });
  expect(PinService.prototype.configure).toHaveBeenCalledWith(expect.anything(), 7, undefined, {
    settingsRevision: 3,
    eventRevision: 2,
  });
});

it('checks publication status locally and requires review before retrying', async () => {
  const { ctx, telegram } = fixture();

  await handleAiDelivery(
    ctx,
    ctx.adminSession!,
    { ...base, action: 'publication_status', deliveryScope: null, eventRef: 'E1' },
    saved,
    [event],
    'Check publications',
  );
  expect(publications.publish).not.toHaveBeenCalled();
  await handleAiDelivery(
    ctx,
    ctx.adminSession!,
    { ...base, action: 'publish_event', deliveryScope: null, eventRef: 'E1' },
    saved,
    [event],
    'Retry publication',
  );
  expect(publications.publish).not.toHaveBeenCalled();
  expect(JSON.stringify(telegram.mock.calls)).toContain('не дублируются');
  await confirm(ctx, ctx.adminSession!);
  expect(publications.publish).toHaveBeenCalledWith(
    expect.anything(),
    7,
    ctx.api,
    expect.objectContaining({ eventRevision: 2, settingsRevision: 3 }),
  );
});

it('routes scoped past/date searches locally without feeding results back to Gemini', async () => {
  jest.mocked(eventDiscovery.list).mockResolvedValue([]);
  const { ctx } = fixture();

  await handleAiDelivery(
    ctx,
    ctx.adminSession!,
    {
      ...base,
      action: 'list_events',
      deliveryScope: null,
      discovery: { past: true, page: 1, search: '2099-10-18' },
    },
    saved,
    [event],
    'Find past events',
  );
  expect(eventDiscovery.list).toHaveBeenCalledWith(
    expect.objectContaining({ organisationId: 1 }),
    true,
    1,
    '2099-10-18',
  );
});

it('rejects mixed scopes, unknown events and raw destination IDs or executable commands', async () => {
  const { ctx } = fixture();

  await expect(
    handleAiDelivery(
      ctx,
      ctx.adminSession!,
      { ...base, eventRef: 'E1', notificationPatch: { announcement: { enabled: false } } },
      saved,
      [event],
      'Request',
    ),
  ).rejects.toThrow();
  await expect(
    handleAiDelivery(
      ctx,
      ctx.adminSession!,
      { ...base, action: 'publish_event', deliveryScope: null, eventRef: 'E2' },
      saved,
      [event],
      'Request',
    ),
  ).rejects.toThrow('не найдено');
  expect(() =>
    parseEventIntent({ ...base, notificationPatch: { announcement: { destinationIds: [20] } } }),
  ).toThrow();
  expect(() =>
    parseEventIntent({
      ...base,
      action: 'publication_status',
      notificationPatch: { announcement: { enabled: false } },
    }),
  ).toThrow();
  expect(() =>
    parseEventIntent({ ...base, action: 'set_pins', pinPatch: { command: 'delete messages' } }),
  ).toThrow();
});

it('prepares an exact attendee broadcast in a private source without sending before confirmation', async () => {
  const { broadcasts } = await import('../src/features/delivery/broadcasts');
  const { ctx } = fixture();

  jest.mocked(organisations.canManage).mockResolvedValue(true);
  jest.spyOn(ctx.api, 'getChat').mockResolvedValue({
    id: 123,
    type: 'private',
    first_name: 'User',
    accent_color_id: 0,
    max_reaction_count: 0,
  });
  jest
    .mocked(broadcasts.prepare)
    .mockResolvedValue({ id: 'broadcast-review', destination: 'Players topic', count: 2 });

  await handleAiDelivery(
    ctx,
    session,
    {
      ...base,
      action: 'notify_attendees',
      deliveryScope: null,
      eventRef: 'E1',
      broadcast: { text: 'See you at 6' },
    },
    saved,
    [event],
    'Notify players: See you at 6',
  );

  expect(broadcasts.prepare).toHaveBeenCalledWith(expect.anything(), 7, 'See you at 6');
  expect(broadcasts.send).not.toHaveBeenCalled();
  expect(ctx.adminSession?.form?.deliveryReview).toMatchObject({
    kind: 'broadcast',
    id: 'broadcast-review',
    eventId: 7,
  });
});

it('does not prepare a broadcast when AI invents the announcement text', async () => {
  const { broadcasts } = await import('../src/features/delivery/broadcasts');
  const { ctx } = fixture();

  jest.mocked(organisations.canManage).mockResolvedValue(true);
  jest.spyOn(ctx.api, 'getChat').mockResolvedValue({
    id: 123,
    type: 'private',
    first_name: 'User',
    accent_color_id: 0,
    max_reaction_count: 0,
  });
  await handleAiDelivery(
    ctx,
    session,
    {
      ...base,
      action: 'notify_attendees',
      deliveryScope: null,
      eventRef: 'E1',
      broadcast: { text: 'Invented text' },
    },
    saved,
    [event],
    'Notify players',
  );

  expect(broadcasts.prepare).not.toHaveBeenCalled();
  expect(broadcasts.send).not.toHaveBeenCalled();
  expect(ctx.adminSession?.form?.ai?.request).toBe('Notify players');
});
