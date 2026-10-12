import type { Transformer } from 'grammy';
import { profileText, profileCallback } from '../src/commands/playerProfile';
import { playerProfiles } from '../src/services/playerProfiles';
import { organisations } from '../src/services/organisations';
import { context, user, message, botInfo } from './fixtures';

import { validateNickname } from '../src/services/playerProfileService';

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

it('gives non-admin Start a profile without passing through to AI or administration', async () => {
  const { ctx, telegram } = privateContext('/start');
  const next = jest.fn();

  await profileText(ctx, next);
  expect(next).not.toHaveBeenCalled();
  expect(JSON.stringify(telegram.mock.calls)).toContain('Мой профиль');
  expect(JSON.stringify(telegram.mock.calls)).not.toContain('Панель администратора');
});

it('sets and clears only the actual private user nickname', async () => {
  const { ctx } = privateContext('/nickname Vesper');

  await profileText(ctx, jest.fn());
  expect(playerProfiles.save).toHaveBeenCalledWith(123, 'Vesper');
  const clear = privateContext('/nickname -');

  await profileText(clear.ctx, jest.fn());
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
  const { setupBotCommands } = await import('../src/commands/handlers');
  const { adminSessions } = await import('../src/services/adminSessions');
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
  expect(JSON.stringify(calls.mock.calls)).toContain('Мой профиль');
  expect(aiGenerate).not.toHaveBeenCalled();
});
