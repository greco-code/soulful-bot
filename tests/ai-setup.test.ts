import {
  handleAiSetup,
  setupPerson,
  type SetupContext,
} from '../src/features/organisations/commands/aiSetup';
import { aiConnect } from '../src/features/organisations/commands/aiConnect';
import { confirm } from '../src/features/administration/menu/actions';
import { showForm } from '../src/features/administration/menu/forms';
import { preview, field } from '../src/features/administration/menu/formActions';
import { checkTelegramBinding } from '../src/features/organisations/telegramBinding';
import { organisations } from '../src/features/organisations/organisations';
import { adminSessions } from '../src/features/administration/adminSessions';
import { eventDrafts } from '../src/features/events/eventDrafts';
import { parseEventIntent, type EventIntent } from '../src/ai/eventIntent';
import type { AdminSession } from '../src/features/administration/adminSessionService';
import type { EventDraftService } from '../src/features/events/eventDraftService';
import { context, message, user, botInfo } from './fixtures';

const session: AdminSession = {
  actor_id: '123',
  chat_id: '123',
  organisation_id: 1,
  revision: 1,
  token: 'token',
  form: null,
  form_expires_at: null,
};
const people = [{ user_id: '456', display_name: 'Mary', username: 'mary', admin: false }];

const setup: SetupContext = {
  organisations: [
    { id: 1, name: 'Club A' },
    { id: 2, name: 'Club B' },
  ],
  people,
  appAdmin: true,
};

const saved: Awaited<ReturnType<EventDraftService['configuration']>> = {
  revision: 3,
  defaults: {},
  venues: [],
  destinations: [
    {
      id: 10,
      organisation_id: 1,
      chat_id: '-100123',
      topic_id: 5,
      name: 'Admins',
      purposes: ['admin', 'notifications'],
      is_private: true,
      chat_title: 'Test club',
    },
  ],
};

const base: EventIntent = {
  action: 'add_org_admin',
  venueRef: null,
  eventRef: null,
  date: null,
  endDate: null,
  startTime: null,
  endTime: null,
  missing: null,
};

const member = {
  status: 'administrator' as const,
  user: botInfo,
  can_be_edited: false,
  is_anonymous: false,
  can_manage_chat: true,
  can_delete_messages: true,
  can_manage_video_chats: false,
  can_restrict_members: false,
  can_promote_members: false,
  can_change_info: true,
  can_invite_users: true,
  can_post_stories: false,
  can_edit_stories: false,
  can_delete_stories: false,
  can_manage_topics: true,
};

function fixture(privateChat = true) {
  const value = context({
    update_id: 1,
    message: privateChat
      ? {
          ...message,
          from: user,
          chat: { id: 123, type: 'private', first_name: 'User' },
          text: 'Explicit request',
          is_topic_message: undefined,
          message_thread_id: undefined,
        }
      : {
          ...message,
          text: '@test_bot подключи эту тему private announcements News',
          entities: [{ type: 'mention', offset: 0, length: 9 }],
        },
  });

  if (privateChat) {
    value.ctx.destination = undefined;
  }

  value.ctx.adminSession = { ...session };
  value.ctx.adminActor = {
    actorId: 123,
    organisationId: 1,
    chatId: privateChat ? 123 : -100123,
    topicId: privateChat ? 0 : 5,
    privateChat,
  };
  jest.spyOn(value.ctx.api, 'getChat').mockResolvedValue({
    ...message.chat,
    is_forum: true,
    accent_color_id: 0,
    max_reaction_count: 1,
  });
  jest
    .spyOn(value.ctx.api, 'getChatMember')
    .mockImplementation(async (_chat, id) =>
      id === botInfo.id ? member : { status: 'creator', user, is_anonymous: false },
    );

  return value;
}

beforeEach(() => {
  jest.mocked(adminSessions.change).mockImplementation(async (old, patch) => ({
    ...old,
    organisation_id:
      patch.organisationId === undefined ? old.organisation_id : patch.organisationId,
    revision: old.revision + 1,
    token: 'new-token',
    form: patch.form === undefined ? old.form : patch.form,
  }));
  jest.mocked(organisations.list).mockResolvedValue(setup.organisations);
  jest.mocked(organisations.canManage).mockResolvedValue(true);
  jest.mocked(organisations.isAppAdmin).mockResolvedValue(true);
  jest.mocked(adminSessions.load).mockResolvedValue({ ...session });
  jest.mocked(adminSessions.people).mockResolvedValue(people);
  jest.mocked(eventDrafts.configuration).mockResolvedValue(saved);
});

afterEach(() => jest.restoreAllMocks());

it('resumes connection clarification without turning it into an editable shared-settings form', async () => {
  const { ctx, telegram } = fixture();

  ctx.adminSession!.form = {
    kind: 'defaults',
    field: null,
    values: {},
    ai: {
      request: 'Connect this topic',
      connectTarget: { chatId: -100123, topicId: 5, title: 'Test club' },
    },
  };
  await showForm(ctx, ctx.adminSession!);
  expect(JSON.stringify(telegram.mock.calls)).toContain('Подключение чата/темы');
  await expect(field(ctx, ctx.adminSession!, 'price')).rejects.toThrow('Форма недоступна');
  await preview(ctx, ctx.adminSession!);
  expect(eventDrafts.prepare).not.toHaveBeenCalled();
});

it('resolves only scoped references/self/explicit IDs and rejects invented IDs or unknown users', () => {
  expect(setupPerson({ ...base, setup: { userRef: 'U1' } }, setup, 123, 'Add Mary')).toEqual({
    id: 456,
    name: 'Mary (@mary)',
  });
  expect(setupPerson({ ...base, setup: { userRef: 'self' } }, setup, 123, 'Add me')).toEqual({
    id: 123,
    name: 'Вы',
  });
  expect(
    setupPerson({ ...base, setup: { userId: '789' } }, setup, 123, 'Add Telegram ID 789'),
  ).toEqual({ id: 789, name: 'Telegram ID 789' });
  expect(() => setupPerson({ ...base, setup: { userId: '789' } }, setup, 123, 'Add Mary')).toThrow(
    'явно',
  );
  expect(() => setupPerson({ ...base, setup: { userRef: 'U2' } }, setup, 123, 'Add Bob')).toThrow(
    'не найден',
  );
});

it('reviews named admin changes and calls the revision-guarded service only on confirmation', async () => {
  const { ctx, telegram } = fixture();

  await handleAiSetup(
    ctx,
    ctx.adminSession!,
    { ...base, setup: { userRef: 'U1' } },
    saved,
    setup,
    'Add Mary as admin',
  );
  expect(organisations.setAdmin).not.toHaveBeenCalled();
  expect(JSON.stringify(telegram.mock.calls)).toContain('Mary (@mary)');
  await confirm(ctx, ctx.adminSession!);
  expect(organisations.setAdmin).toHaveBeenCalledWith(123, 1, 456, true, 3);
  expect(ctx.adminSession?.form).toBeNull();
  expect(jest.mocked(adminSessions.change).mock.invocationCallOrder.at(-1)).toBeLessThan(
    jest.mocked(organisations.setAdmin).mock.invocationCallOrder[0],
  );
});

it('consumes a setup review before a mutation that can revoke its own menu access', async () => {
  const { ctx } = fixture();

  await handleAiSetup(
    ctx,
    ctx.adminSession!,
    { ...base, action: 'remove_org_admin', setup: { userRef: 'self' } },
    saved,
    setup,
    'Remove me as admin',
  );
  jest.mocked(organisations.setAdmin).mockRejectedValueOnce(new Error('Revision changed'));

  await expect(confirm(ctx, ctx.adminSession!)).rejects.toThrow('Revision changed');
  expect(ctx.adminSession?.form).toBeNull();
  expect(jest.mocked(adminSessions.change).mock.invocationCallOrder.at(-1)).toBeLessThan(
    jest.mocked(organisations.setAdmin).mock.invocationCallOrder[0],
  );
});

it('lists/selects permitted organisations privately without needing an existing selection', async () => {
  const { ctx } = fixture();

  ctx.adminSession!.organisation_id = null;
  await handleAiSetup(
    ctx,
    ctx.adminSession!,
    { ...base, action: 'select_organisation', setup: { organisationRef: 'O2' } },
    undefined,
    setup,
    'Select Club B',
  );
  expect(ctx.adminSession?.organisation_id).toBe(2);
  const group = fixture(false);

  await expect(
    handleAiSetup(
      group.ctx,
      group.ctx.adminSession!,
      { ...base, action: 'select_organisation', setup: { organisationRef: 'O1' } },
      saved,
      setup,
      'Select Club A',
    ),
  ).rejects.toThrow('личном');
});

it('requires app-admin and a private reviewed request to create organisations', async () => {
  const { ctx } = fixture();

  await expect(
    handleAiSetup(
      ctx,
      ctx.adminSession!,
      { ...base, action: 'create_organisation', setup: { name: 'New Club', userRef: 'self' } },
      saved,
      { ...setup, appAdmin: false },
      'Create New Club with me as admin',
    ),
  ).rejects.toThrow('приложения');
  await handleAiSetup(
    ctx,
    ctx.adminSession!,
    { ...base, action: 'create_organisation', setup: { name: 'New Club', userRef: 'self' } },
    saved,
    setup,
    'Create New Club with me as admin',
  );
  expect(organisations.create).not.toHaveBeenCalled();
  expect(ctx.adminSession?.form).toMatchObject({
    kind: 'org_create',
    reviewed: true,
    values: { name: 'New Club', adminId: 123 },
  });
});

it('checks binding permissions at review and again at confirmation using trusted destination metadata', async () => {
  const { ctx } = fixture();

  await handleAiSetup(
    ctx,
    ctx.adminSession!,
    {
      ...base,
      action: 'bind_destination',
      setup: { destinationRef: 'D1', purposes: ['admin', 'notifications'] },
    },
    saved,
    setup,
    'Use Admins for admin and notifications',
  );
  expect(organisations.bind).not.toHaveBeenCalled();
  expect(ctx.api.getChatMember).toHaveBeenCalledTimes(2);
  await confirm(ctx, ctx.adminSession!);
  expect(ctx.api.getChatMember).toHaveBeenCalledTimes(4);
  expect(organisations.bind).toHaveBeenCalledWith(
    123,
    1,
    -100123,
    5,
    'Admins',
    ['admin', 'notifications'],
    true,
    3,
  );
});

it('rejects public notification bindings, unknown destination references and model-supplied raw IDs', async () => {
  const { ctx } = fixture();

  await expect(
    handleAiSetup(
      ctx,
      ctx.adminSession!,
      {
        ...base,
        action: 'bind_destination',
        setup: { destinationRef: 'D1', isPrivate: false, purposes: ['notifications'] },
      },
      saved,
      setup,
      'Use Admins',
    ),
  ).rejects.toThrow('закрытого');
  await expect(
    handleAiSetup(
      ctx,
      ctx.adminSession!,
      { ...base, action: 'bind_destination', setup: { destinationRef: 'D2' } },
      saved,
      setup,
      'Use unknown',
    ),
  ).rejects.toThrow('недоступно');
  expect(() => parseEventIntent({ ...base, setup: { chatId: '-1009', topicId: 4 } })).toThrow();
  expect(() => parseEventIntent({ ...base, action: 'grant_app_admin' })).toThrow();
});

it('hands a new topic to the same actor private session without binding or exposing organisation data in the group', async () => {
  const { ctx, telegram } = fixture(false);

  ctx.adminSession = undefined;
  ctx.destination = undefined;
  await aiConnect({ apiKey: 'synthetic', model: 'gemini-3.8-flash' })(ctx, jest.fn());
  expect(organisations.bind).not.toHaveBeenCalled();
  expect(adminSessions.change).toHaveBeenCalledWith(
    expect.objectContaining({ chat_id: '123' }),
    expect.objectContaining({
      form: expect.objectContaining({
        ai: expect.objectContaining({
          connectTarget: { chatId: -100123, topicId: 5, title: 'Test club' },
        }),
      }),
    }),
  );
  expect(JSON.stringify(telegram.mock.calls)).toContain('Продолжите подключение в личном');
});

it('blocks connection handoff before Telegram reads for revoked organisation access', async () => {
  const { ctx } = fixture(false);

  ctx.adminSession = undefined;
  ctx.destination = undefined;
  jest.mocked(organisations.canManage).mockResolvedValue(false);
  await aiConnect({ apiKey: 'synthetic', model: 'gemini-3.8-flash' })(ctx, jest.fn());
  expect(ctx.api.getChat).not.toHaveBeenCalled();
  expect(adminSessions.change).not.toHaveBeenCalled();
});

it('rejects changed Telegram privacy and lost bot topic rights', async () => {
  const { ctx } = fixture();

  jest.spyOn(ctx.api, 'getChat').mockResolvedValue({
    ...message.chat,
    is_forum: true,
    username: 'public_group',
    accent_color_id: 0,
    max_reaction_count: 1,
  });
  await expect(
    checkTelegramBinding(
      ctx.api,
      123,
      999,
      { chatId: -100123, topicId: 5, title: 'Test club' },
      true,
    ),
  ).rejects.toThrow('Приватность');
  jest.spyOn(ctx.api, 'getChat').mockResolvedValue({
    ...message.chat,
    is_forum: true,
    accent_color_id: 0,
    max_reaction_count: 1,
  });
  jest.spyOn(ctx.api, 'getChatMember').mockResolvedValue({ ...member, can_manage_topics: false });
  await expect(
    checkTelegramBinding(
      ctx.api,
      123,
      999,
      { chatId: -100123, topicId: 5, title: 'Test club' },
      true,
    ),
  ).rejects.toThrow('темы');
});
