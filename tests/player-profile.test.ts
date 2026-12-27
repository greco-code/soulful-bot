import type { Transformer } from 'grammy';
import { profileText, profileCallback } from '../src/features/profiles/commands/playerProfile';
import { playerProfiles } from '../src/features/profiles/playerProfiles';
import { organisations } from '../src/features/organisations/organisations';
import { context, user, message, botInfo } from './fixtures';

import { validateNickname } from '../src/features/profiles/playerProfileService';

it('trims game nicknames and accepts Unicode without treating names as account identifiers', () => {
  expect(validateNickname(' Vesper ')).toBe('Vesper');
  expect(validateNickname('Маленький Медведь')).toBe('Маленький Медведь');
  expect(validateNickname('<Vesper>')).toBe('<Vesper>');
});

it.each(['', '   ', 'a'.repeat(41), 'one\ntwo', 'one\ttwo', '\u0000', 'name\u202E'])(
  'rejects invalid nickname %j',
  (value) => {
    expect(() => validateNickname(value)).toThrow();
  },
);

function privateContext(text: string) {
  return context({
    update_id: 1,
    message: {
      message_id: 10,
      date: 0,
      from: user,
      chat: { id: 123, type: 'private', first_name: 'Test' },
      text,
    },
  });
}

beforeEach(() => {
  jest
    .mocked(playerProfiles.get)
    .mockResolvedValue({ nickname: null, input_message_id: null, input_expires_at: null });
  jest.mocked(organisations.list).mockResolvedValue([]);
  jest.mocked(organisations.isAppAdmin).mockResolvedValue(false);
});

it('gives non-admin Start Player Home without passing through to AI or administration', async () => {
  const { ctx, telegram } = privateContext('/start');
  const next = jest.fn();

  await profileText(ctx, next);
  expect(next).not.toHaveBeenCalled();
  expect(JSON.stringify(telegram.mock.calls)).toContain('Ближайшие игры');
  expect(JSON.stringify(telegram.mock.calls)).toContain('Игровой ник');
  expect(JSON.stringify(telegram.mock.calls)).not.toContain('Панель администратора');
});

it('opens the private profile screen via /profile and clears via callback', async () => {
  const { ctx, telegram } = privateContext('/profile');

  await profileText(ctx, jest.fn());
  expect(playerProfiles.cancel).toHaveBeenCalledWith(123);
  expect(JSON.stringify(telegram.mock.calls)).toContain('Игровой ник');

  const clear = context({
    update_id: 2,
    callback_query: {
      id: 'cb-clear',
      from: user,
      chat_instance: 'test',
      data: 'profile:clear',
      message: {
        message_id: 10,
        date: 0,
        chat: { id: 123, type: 'private', first_name: 'Test' },
        text: 'profile',
      },
    },
  });

  await profileCallback(clear.ctx);
  expect(playerProfiles.save).toHaveBeenCalledWith(123, null);
});

it('preserves administrator form routing and accepts only a reply to its separate profile prompt', async () => {
  const { ctx } = privateContext('18:00');
  const next = jest.fn();

  jest.mocked(organisations.list).mockResolvedValue([{ id: 1, name: 'Club' }]);
  jest.mocked(playerProfiles.get).mockResolvedValue({
    nickname: null,
    input_message_id: '90',
    input_expires_at: new Date(Date.now() + 60000),
  });
  ctx.adminSession = {
    actor_id: '123',
    chat_id: '123',
    organisation_id: 1,
    token: 'token',
    revision: 1,
    form: { kind: 'event', field: 'startTime', values: {} },
    form_expires_at: new Date(Date.now() + 60000),
  };
  await profileText(ctx, next);
  expect(next).toHaveBeenCalled();
  expect(playerProfiles.submit).not.toHaveBeenCalled();
  ctx.message!.text = 'Vesper';
  ctx.message!.reply_to_message = { ...message, message_id: 90, from: botInfo };
  jest.mocked(playerProfiles.submit).mockResolvedValue(true);
  await profileText(ctx, next);
  expect(playerProfiles.submit).toHaveBeenCalledWith(123, 90, 'Vesper');
  expect(ctx.adminSession.form?.field).toBe('startTime');
});

it('denies group profile buttons without retrieving or changing a profile', async () => {
  const fixture = context({
    update_id: 1,
    callback_query: { id: 'cb', from: user, chat_instance: 'test', data: 'profile:clear', message },
  });

  await profileCallback(fixture.ctx);
  expect(playerProfiles.get).not.toHaveBeenCalled();
  expect(playerProfiles.save).not.toHaveBeenCalled();
});

it('ignores expired/stale nickname replies and rejects a mismatched private actor', async () => {
  const stale = privateContext('Vesper');

  jest.mocked(playerProfiles.get).mockResolvedValue({
    nickname: null,
    input_message_id: '90',
    input_expires_at: new Date(Date.now() - 1000),
  });
  stale.ctx.message!.reply_to_message = { ...message, message_id: 89, from: botInfo };
  await profileText(stale.ctx, jest.fn());
  expect(playerProfiles.submit).not.toHaveBeenCalled();
  const forged = privateContext('/nickname Other');

  forged.ctx.message!.chat = { id: 999, type: 'private', first_name: 'Other' };
  await profileText(forged.ctx, jest.fn());
  expect(playerProfiles.save).not.toHaveBeenCalled();
});

it('routes non-admin private Start through the full bot without invoking AI', async () => {
  const { Bot } = await import('grammy');
  const { setupBotCommands } = await import('../src/bot');
  const { adminSessions } = await import('../src/features/administration/adminSessions');
  const { aiGenerate } = await import('./setup');

  jest.mocked(adminSessions.load).mockResolvedValue({
    actor_id: '123',
    chat_id: '123',
    organisation_id: null,
    token: 'token',
    revision: 1,
    form: null,
    form_expires_at: null,
  });
  const instance = new Bot('999:test-only', { botInfo });

  const calls = jest.fn(async () => ({
    ok: true as const,
    result: {
      ...message,
      chat: { id: 123, type: 'private' as const, first_name: 'Test' },
      from: botInfo,
    },
  }));

  instance.api.config.use(calls as Transformer);
  setupBotCommands(instance, { apiKey: 'synthetic', model: 'gemini-3.5-flash-lite' });
  await instance.handleUpdate({
    update_id: 1,
    message: {
      message_id: 10,
      date: 0,
      chat: { id: 123, type: 'private', first_name: 'Test' },
      from: user,
      text: '/start',
      entities: [{ type: 'bot_command', offset: 0, length: 6 }],
    },
  });
  expect(JSON.stringify(calls.mock.calls)).toContain('Ближайшие игры');
  expect(aiGenerate).not.toHaveBeenCalled();
});

it('applies explicit private AI set_nickname and clear_nickname immediately and refreshes upcoming posts', async () => {
  const { handleProfileAi } = await import('../src/features/profiles/commands/aiProfile');
  const { aiGenerate } = await import('./setup');
  const { ctx, telegram } = privateContext('Мой ник Vesper');
  const profile = { nickname: null, input_message_id: null, input_expires_at: null };

  aiGenerate.mockResolvedValueOnce({
    text: JSON.stringify({
      action: 'set_nickname',
      profilePatch: { nickname: 'Vesper' },
      eventRef: null,
      venueRef: null,
      date: null,
      endDate: null,
      startTime: null,
      endTime: null,
      missing: null,
    }),
  });
  jest.mocked(playerProfiles.affectedUpcomingPosts).mockResolvedValue([]);

  expect(
    await handleProfileAi(
      ctx,
      { apiKey: 'synthetic', model: 'gemini-3.5-flash-lite' },
      profile,
      'Мой ник Vesper',
    ),
  ).toBe('handled');
  expect(playerProfiles.save).toHaveBeenCalledWith(123, 'Vesper', 'Test Player');
  expect(playerProfiles.prepareAiReview).not.toHaveBeenCalled();
  expect(JSON.stringify(telegram.mock.calls)).toContain('Vesper');
  expect(JSON.stringify(telegram.mock.calls)).not.toContain('Сохранить изменения?');
  expect(JSON.stringify(aiGenerate.mock.calls)).not.toContain('user_id');

  // Explicit clear_nickname also applies immediately without confirmation buttons.
  const clearCtx = privateContext('Удали мой ник');

  aiGenerate.mockResolvedValueOnce({
    text: JSON.stringify({
      action: 'clear_nickname',
      profilePatch: null,
      eventRef: null,
      venueRef: null,
      date: null,
      endDate: null,
      startTime: null,
      endTime: null,
      missing: null,
    }),
  });

  expect(
    await handleProfileAi(
      clearCtx.ctx,
      { apiKey: 'synthetic', model: 'gemini-3.5-flash-lite' },
      { ...profile, nickname: 'Vesper' },
      'Удали мой ник',
    ),
  ).toBe('handled');
  expect(playerProfiles.save).toHaveBeenCalledWith(123, null, 'Test Player');
  expect(JSON.stringify(clearCtx.telegram.mock.calls)).toContain('удалён');
  expect(JSON.stringify(clearCtx.telegram.mock.calls)).not.toContain('Сохранить изменения?');
});

it('keeps confirmation review when private AI nickname intent is ambiguous (clarify)', async () => {
  const { handleProfileAi } = await import('../src/features/profiles/commands/aiProfile');
  const { aiGenerate } = await import('./setup');
  const { ctx } = privateContext('Мой ник Vesper');
  const profile = { nickname: null, input_message_id: null, input_expires_at: null };

  aiGenerate.mockResolvedValue({
    text: JSON.stringify({
      action: 'clarify',
      profilePatch: { nickname: 'Vesper' },
      eventRef: null,
      venueRef: null,
      date: null,
      endDate: null,
      startTime: null,
      endTime: null,
      missing: null,
    }),
  });
  jest.mocked(playerProfiles.prepareAiReview).mockResolvedValue({
    id: '00000000-0000-4000-8000-000000000001',
    nickname: 'Vesper',
    previous: null,
    ready: true,
    request: 'Мой ник Vesper',
    messageId: null,
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  });

  expect(
    await handleProfileAi(
      ctx,
      { apiKey: 'synthetic', model: 'gemini-3.5-flash-lite' },
      profile,
      'Мой ник Vesper',
    ),
  ).toBe('handled');
  expect(playerProfiles.prepareAiReview).toHaveBeenCalledWith(123, 'Vesper', 'Мой ник Vesper');
  expect(playerProfiles.save).not.toHaveBeenCalled();
  expect(playerProfiles.resolveAiReview).not.toHaveBeenCalled();
});

it('rejects model-supplied admin actions or invented nicknames in private profile mode', async () => {
  const { handleProfileAi } = await import('../src/features/profiles/commands/aiProfile');
  const { aiGenerate } = await import('./setup');
  const { ctx } = privateContext('Мой ник Vesper');
  const profile = { nickname: null, input_message_id: null, input_expires_at: null };

  const base = {
    eventRef: null,
    venueRef: null,
    date: null,
    endDate: null,
    startTime: null,
    endTime: null,
    missing: null,
  };

  aiGenerate.mockResolvedValueOnce({
    text: JSON.stringify({ ...base, action: 'add_org_admin', setup: { userId: '123' } }),
  });
  expect(
    await handleProfileAi(
      ctx,
      { apiKey: 'synthetic', model: 'gemini-3.5-flash-lite' },
      profile,
      'Мой ник Vesper',
    ),
  ).toBe('handled');
  expect(playerProfiles.prepareAiReview).not.toHaveBeenCalled();
  aiGenerate.mockResolvedValueOnce({
    text: JSON.stringify({
      ...base,
      action: 'set_nickname',
      profilePatch: { nickname: 'Invented' },
    }),
  });
  await expect(
    handleProfileAi(
      ctx,
      { apiKey: 'synthetic', model: 'gemini-3.5-flash-lite' },
      profile,
      'Мой ник Vesper',
    ),
  ).rejects.toThrow('точный');
  expect(playerProfiles.save).not.toHaveBeenCalled();
});

it('confirms only the current private nickname review locally without an AI call', async () => {
  const { handleProfileAi } = await import('../src/features/profiles/commands/aiProfile');
  const { aiGenerate } = await import('./setup');
  const { ctx } = privateContext('да');

  ctx.message!.reply_to_message = { ...message, from: botInfo, message_id: 90 };
  jest.mocked(playerProfiles.resolveAiReview).mockResolvedValue(true);

  const profile = {
    nickname: null,
    input_message_id: null,
    input_expires_at: null,
    ai_review: {
      id: 'review',
      nickname: 'Vesper',
      previous: null,
      ready: true,
      request: 'Мой ник Vesper',
      messageId: 90,
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    },
  };

  expect(await handleProfileAi(ctx, undefined, profile, 'да')).toBe('show');
  expect(playerProfiles.resolveAiReview).toHaveBeenCalledWith(123, 'review', 90, true);
  expect(aiGenerate).not.toHaveBeenCalled();
});

it('keeps profile commands available on AI quota failure without saving a proposal', async () => {
  const { handleProfileAi } = await import('../src/features/profiles/commands/aiProfile');
  const { aiGenerate } = await import('./setup');
  const { ctx, telegram } = privateContext('Мой ник Vesper');

  aiGenerate.mockRejectedValue({ status: 429, message: 'Provider quota' });
  await handleProfileAi(
    ctx,
    { apiKey: 'synthetic', model: 'gemini-3.5-flash-lite' },
    { nickname: null, input_message_id: null, input_expires_at: null },
    'Мой ник Vesper',
  );

  expect(playerProfiles.prepareAiReview).not.toHaveBeenCalled();
  expect(playerProfiles.save).not.toHaveBeenCalled();
  expect(JSON.stringify(telegram.mock.calls)).toContain('/profile');
});

it('does not interpret or confirm profiles from a group or forged private actor', async () => {
  const { handleProfileAi } = await import('../src/features/profiles/commands/aiProfile');
  const { aiGenerate } = await import('./setup');
  const group = context({ update_id: 1, message: { ...message, text: 'Мой ник Vesper' } });

  expect(
    await handleProfileAi(
      group.ctx,
      { apiKey: 'synthetic', model: 'gemini-3.5-flash-lite' },
      { nickname: null, input_message_id: null, input_expires_at: null },
      'Мой ник Vesper',
    ),
  ).toBe(false);
  expect(aiGenerate).not.toHaveBeenCalled();
  expect(playerProfiles.resolveAiReview).not.toHaveBeenCalled();
});

it('requires text confirmation to reply to the current profile review without calling AI again', async () => {
  const { handleProfileAi } = await import('../src/features/profiles/commands/aiProfile');
  const { aiGenerate } = await import('./setup');
  const { ctx } = privateContext('да');

  const profile = {
    nickname: null,
    input_message_id: null,
    input_expires_at: null,
    ai_review: {
      id: 'review',
      nickname: 'Vesper',
      previous: null,
      ready: true,
      request: 'Мой ник Vesper',
      messageId: 90,
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    },
  };

  await expect(
    handleProfileAi(
      ctx,
      { apiKey: 'synthetic', model: 'gemini-3.5-flash-lite' },
      profile,
      'да',
      true,
    ),
  ).rejects.toThrow('предпросмотр');
  expect(aiGenerate).not.toHaveBeenCalled();
  expect(playerProfiles.resolveAiReview).not.toHaveBeenCalled();
});
