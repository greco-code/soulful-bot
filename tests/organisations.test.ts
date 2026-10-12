import { logger } from '../src/utils/logger';
import { organisationCommand } from '../src/features/organisations/commands/organisations';
import { organisations } from '../src/features/organisations/organisations';
import { context, message, user, botInfo } from './fixtures';
import { resolveOrganisation } from '../src/features/organisations/organisation';

const botMember = {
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
  can_post_messages: true,
  can_edit_messages: true,
};

function binding(text = '/destination_bind 1 public registrations,announcements Players') {
  const { ctx, telegram } = context({ update_id: 1, message: { ...message, text } });

  const chat = jest.spyOn(ctx.api, 'getChat').mockResolvedValue({
    ...message.chat,
    is_forum: true,
    accent_color_id: 0,
    max_reaction_count: 1,
  });

  const members = jest
    .spyOn(ctx.api, 'getChatMember')
    .mockImplementation(async (_chat, id) =>
      id === botInfo.id ? botMember : { status: 'creator', user, is_anonymous: false },
    );

  return { ctx, telegram, chat, members };
}

beforeEach(() => jest.mocked(organisations.canManage).mockResolvedValue(true));

it('does not retrieve database context for ordinary chat messages', async () => {
  const { ctx } = context({ update_id: 1, message });
  const next = jest.fn(async () => {});

  await resolveOrganisation(ctx, next);
  expect(organisations.resolve).not.toHaveBeenCalled();
  expect(next).toHaveBeenCalled();
});

it('binds only the current chat/topic after checking actor and bot permissions', async () => {
  const { ctx, chat, members } = binding();

  await organisationCommand(ctx);
  expect(chat).toHaveBeenCalledWith(-100123);
  expect(members).toHaveBeenCalledWith(-100123, user.id);
  expect(members).toHaveBeenCalledWith(-100123, botInfo.id);
  expect(organisations.bind).toHaveBeenCalledWith(
    123,
    1,
    -100123,
    5,
    'Players',
    ['registrations', 'announcements'],
    false,
  );
});

it('rejects unauthorised setup before retrieving Telegram chat context', async () => {
  jest.mocked(organisations.canManage).mockResolvedValue(false);
  const { ctx, chat } = binding();

  await organisationCommand(ctx);
  expect(chat).not.toHaveBeenCalled();
  expect(organisations.bind).not.toHaveBeenCalled();
});

it('rejects a public group presented as a private notification destination', async () => {
  const { ctx, chat } = binding('/destination_bind 1 private notifications Alerts');

  chat.mockResolvedValue({
    ...message.chat,
    username: 'public_club',
    accent_color_id: 0,
    max_reaction_count: 1,
  });
  await organisationCommand(ctx);
  expect(organisations.bind).not.toHaveBeenCalled();
});

it('rejects missing bot privileges and non-admin chat members', async () => {
  const { ctx, members } = binding();

  members.mockResolvedValue({ status: 'member', user });
  await organisationCommand(ctx);
  expect(organisations.bind).not.toHaveBeenCalled();
});

it('rejects missing topic permissions', async () => {
  const { ctx, members } = binding();

  members.mockResolvedValue({ ...botMember, can_manage_topics: false });
  await organisationCommand(ctx);
  expect(organisations.bind).not.toHaveBeenCalled();
});

it('does not list organisation admins in a group', async () => {
  const { ctx } = binding('/org_admins 1');

  await organisationCommand(ctx);
  expect(organisations.admins).not.toHaveBeenCalled();
});

it('creates an organisation with an explicit initial admin through a private command', async () => {
  const { ctx } = context({
    update_id: 1,
    message: {
      ...message,
      chat: { id: 123, type: 'private', first_name: 'Test' },
      text: '/org_create 456 Soulful Club',
    },
  });

  jest.mocked(organisations.create).mockResolvedValue(8);
  await organisationCommand(ctx);
  expect(organisations.create).toHaveBeenCalledWith(123, 'Soulful Club', 456);
});

it.each(['invalid', '123junk', '0', '9007199254740992'])(
  'rejects an invalid organisation ID: %s',
  async (id) => {
    const { ctx } = binding(`/destination_bind ${id} public registrations Players`);

    await organisationCommand(ctx);
    expect(organisations.bind).not.toHaveBeenCalled();
  },
);

it('explains missing topic permissions and logs the actionable reason', async () => {
  const { ctx, members } = binding();

  members.mockResolvedValue({ ...botMember, can_manage_topics: false });
  const reply = jest.spyOn(ctx, 'reply');

  await organisationCommand(ctx);
  expect(reply).toHaveBeenCalledWith('Для темы боту нужны права управления темами', {
    message_thread_id: 5,
  });
  expect(logger.warn).toHaveBeenCalledWith(
    'Organisation setup rejected: Bot lacks manage-topic permission',
    expect.objectContaining({ operation: 'organisation_setup' }),
  );
});

it('does not expose database credentials or raw exception details in replies or logs', async () => {
  const { ctx } = binding();

  jest
    .mocked(organisations.bind)
    .mockRejectedValueOnce(new Error('postgresql://secret-password@example.test'));
  const reply = jest.spyOn(ctx, 'reply');

  await organisationCommand(ctx);
  expect(JSON.stringify(reply.mock.calls)).not.toContain('secret-password');
  expect(logger.error).toHaveBeenCalledWith(
    'Organisation setup failed: Database or setup operation failed',
    expect.objectContaining({ error: expect.any(Error) }),
  );
});
