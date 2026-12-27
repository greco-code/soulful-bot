import { organisations } from '../src/features/organisations/organisations';
import { resolveOrganisation } from '../src/features/organisations/organisation';
import { bindCommand } from '../src/features/organisations/commands/bindWizard';
import { adminSessions } from '../src/features/administration/adminSessions';
import { context, message, user, botInfo } from './fixtures';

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

function bindContext(text = '/bind') {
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

beforeEach(() => {
  jest.mocked(organisations.canManage).mockResolvedValue(true);
  jest.mocked(organisations.list).mockResolvedValue([{ id: 1, name: 'Soulful' }]);
  jest.mocked(adminSessions.load).mockResolvedValue({
    actor_id: '123',
    chat_id: '123',
    organisation_id: 1,
    token: 'dm-tok',
    revision: 1,
    form: null,
    form_expires_at: null,
  });
  jest.mocked(adminSessions.change).mockImplementation(async (session, patch) => ({
    ...session,
    organisation_id: patch.organisationId ?? session.organisation_id,
    form: patch.form === undefined ? session.form : patch.form,
  }));
});

it('does not retrieve database context for ordinary chat messages', async () => {
  const { ctx } = context({ update_id: 1, message });
  const next = jest.fn(async () => {});

  await resolveOrganisation(ctx, next);
  expect(organisations.resolve).not.toHaveBeenCalled();
  expect(next).toHaveBeenCalled();
});

it('validates chat privacy and actor/bot permissions in /bind before opening private wizard', async () => {
  const { ctx, chat, members, telegram } = bindContext();

  await bindCommand(ctx);
  expect(chat).toHaveBeenCalledWith(-100123);
  expect(members).toHaveBeenCalledWith(-100123, user.id);
  expect(members).toHaveBeenCalledWith(-100123, botInfo.id);
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'sendMessage',
    expect.objectContaining({
      chat_id: 123,
      text: expect.stringContaining('Подключение чата'),
    }),
    undefined,
  );
});

it('rejects non-admin /bind before retrieving Telegram chat context', async () => {
  jest.mocked(organisations.list).mockResolvedValue([]);
  const { ctx, chat } = bindContext();

  await bindCommand(ctx);
  expect(chat).not.toHaveBeenCalled();
  expect(organisations.bind).not.toHaveBeenCalled();
});

it('rejects missing bot privileges or non-admin chat members during /bind', async () => {
  const { ctx, members, telegram } = bindContext();

  members.mockResolvedValue({ status: 'member', user });
  await bindCommand(ctx);
  expect(adminSessions.change).not.toHaveBeenCalled();
  expect(JSON.stringify(telegram.mock.calls)).toContain('администратор');
});
