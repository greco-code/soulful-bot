import { GrammyError, InlineKeyboard } from 'grammy';
import { menuMessage } from '../src/utils/menuMessage';
import { callback, context, user } from './fixtures';
import { adminSessions } from '../src/features/administration/adminSessions';
import { eventDiscovery } from '../src/features/events/eventDiscovery';

function apiError(description: string, code = 400) {
  return new GrammyError(
    description,
    { ok: false, error_code: code, description },
    'editMessageText',
    {},
  );
}

it('edits the callback message and replaces its keyboard without sending a new message', async () => {
  const { ctx, telegram } = callback('ev:card:7');

  await expect(
    menuMessage(ctx, 'Event', new InlineKeyboard().text('Back', 'ev:list:0:0')),
  ).resolves.toEqual([10]);
  expect(telegram).toHaveBeenCalledTimes(1);
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'editMessageText',
    expect.anything(),
    undefined,
  );
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'editMessageText',
    expect.objectContaining({ chat_id: -100123, message_id: 10, text: 'Event' }),
    undefined,
  );
});

it('sends the panel below typed input and retires the persisted old panel after restart', async () => {
  const { ctx, telegram } = context({
    update_id: 1,
    message: {
      message_id: 5,
      date: 0,
      chat: { id: 123, type: 'private', first_name: 'Test' },
      from: user,
      text: 'New value',
    },
  });

  ctx.adminSession = {
    actor_id: '123',
    chat_id: '123',
    organisation_id: 1,
    token: 'token',
    revision: 1,
    form: null,
    form_expires_at: null,
    panel_message_id: 42,
  };

  await menuMessage(ctx, 'Form');
  expect(telegram).toHaveBeenCalledTimes(2);
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'sendMessage',
    expect.anything(),
    undefined,
  );
  expect(adminSessions.rememberPanel).toHaveBeenCalledWith(ctx.adminSession, 99);
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'editMessageReplyMarkup',
    expect.objectContaining({ message_id: 42, reply_markup: { inline_keyboard: [] } }),
    undefined,
  );
});

it('keeps the old panel intact if sending the fresh panel fails', async () => {
  const { ctx } = callback('ev:card:7');

  ctx.freshMenu = true;
  jest.spyOn(ctx.api, 'sendMessage').mockRejectedValue(new Error('Network failure'));
  const retire = jest.spyOn(ctx.api, 'editMessageReplyMarkup');

  await expect(menuMessage(ctx, 'Result')).rejects.toThrow('Network failure');
  expect(retire).not.toHaveBeenCalled();
  expect(eventDiscovery.retireCard).not.toHaveBeenCalled();
});

it('keeps the fresh panel usable if Telegram cannot remove the old keyboard', async () => {
  const { ctx } = callback('ev:card:7');

  ctx.freshMenu = true;
  ctx.adminActor = { organisationId: 1, actorId: 123, chatId: -100123, topicId: 5 };
  jest.spyOn(ctx.api, 'editMessageReplyMarkup').mockRejectedValue(apiError('Forbidden', 403));

  await expect(menuMessage(ctx, 'Result')).resolves.toEqual([99]);
  expect(eventDiscovery.retireCard).toHaveBeenCalledWith(ctx.adminActor, 10);
});

it('places the active keyboard at the bottom of a fresh long response', async () => {
  const { ctx, telegram } = callback('ev:card:7');

  ctx.freshMenu = true;

  await menuMessage(ctx, 'a'.repeat(4000), new InlineKeyboard().text('Back', 'back'));
  expect(telegram).toHaveBeenNthCalledWith(
    1,
    expect.anything(),
    'sendMessage',
    expect.not.objectContaining({ reply_markup: expect.anything() }),
    undefined,
  );
  expect(telegram).toHaveBeenNthCalledWith(
    2,
    expect.anything(),
    'sendMessage',
    expect.objectContaining({ reply_markup: expect.anything() }),
    undefined,
  );
});

it('treats unchanged text/keyboard as success and removes old controls when no keyboard is supplied', async () => {
  const { ctx, telegram } = callback('ev:card:7');

  jest
    .spyOn(ctx.api, 'editMessageText')
    .mockRejectedValue(apiError('Bad Request: message is not modified'));

  await expect(menuMessage(ctx, 'Same')).resolves.toEqual([10]);
  expect(telegram).not.toHaveBeenCalled();
  expect(ctx.api.editMessageText).toHaveBeenCalledWith(-100123, 10, 'Same', {
    link_preview_options: { is_disabled: true },
    reply_markup: expect.objectContaining({ inline_keyboard: [] }),
  });
});

it.each(['message to edit not found', "message can't be edited"])(
  'replaces a definitively unavailable panel: %s',
  async (reason) => {
    const { ctx, telegram } = callback('ev:card:7');

    jest.spyOn(ctx.api, 'editMessageText').mockRejectedValue(apiError(reason));

    await expect(menuMessage(ctx, 'Replacement')).resolves.toEqual([99]);
    expect(telegram).toHaveBeenCalledTimes(1);
    expect(telegram).toHaveBeenCalledWith(
      expect.anything(),
      'sendMessage',
      expect.anything(),
      undefined,
    );
  },
);

it.each([
  new Error('Network failure'),
  apiError('Too Many Requests', 429),
  apiError('Forbidden', 403),
])('does not resend after ambiguous or permission errors', async (error) => {
  const { ctx, telegram } = callback('ev:card:7');

  jest.spyOn(ctx.api, 'editMessageText').mockRejectedValue(error);

  await expect(menuMessage(ctx, 'Panel')).rejects.toBe(error);
  expect(telegram).not.toHaveBeenCalled();
});

it('splits long output into plain overflow and a single edited navigation panel', async () => {
  const { ctx, telegram } = callback('ev:card:7');

  await menuMessage(ctx, 'a'.repeat(4000), new InlineKeyboard().text('Back', 'back'));
  expect(telegram).toHaveBeenCalledTimes(2);
  expect(telegram).toHaveBeenNthCalledWith(
    1,
    expect.anything(),
    'editMessageText',
    expect.objectContaining({ reply_markup: expect.anything() }),
    undefined,
  );
  expect(telegram).toHaveBeenNthCalledWith(
    2,
    expect.anything(),
    'sendMessage',
    expect.not.objectContaining({ reply_markup: expect.anything() }),
    undefined,
  );
});

it('replaces a typed confirmation preview and removes earlier preview chunks without sending duplicates', async () => {
  const { ctx, telegram } = context({
    update_id: 1,
    message: {
      message_id: 50,
      date: 0,
      from: user,
      chat: { id: 123, type: 'private', first_name: 'Test' },
      text: 'да',
    },
  });

  ctx.adminSession = {
    actor_id: '123',
    chat_id: '123',
    organisation_id: 1,
    token: 'token',
    revision: 1,
    form: null,
    form_expires_at: null,
    panel_message_id: 42,
  };
  ctx.replaceMenu = true;
  ctx.replacedMenuIds = [41, 42];

  expect(
    await menuMessage(ctx, '✅ Опубликовано', new InlineKeyboard().text('Состав', 'ev:roster:7:0')),
  ).toEqual([42]);
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'editMessageText',
    expect.objectContaining({ chat_id: 123, message_id: 42, text: '✅ Опубликовано' }),
    undefined,
  );
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'deleteMessage',
    { chat_id: 123, message_id: 41 },
    undefined,
  );
  expect(telegram).not.toHaveBeenCalledWith(
    expect.anything(),
    'sendMessage',
    expect.anything(),
    undefined,
  );
});
