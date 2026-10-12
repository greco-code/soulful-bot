import { DraftInputError } from '../src/utils/input';
import { publications } from '../src/features/delivery/publications';
import { draftCommand, draftCallback } from '../src/features/events/commands/drafts';
import { eventDrafts } from '../src/features/events/eventDrafts';

import { context, callback, message, user } from './fixtures';
import { adminSessions } from '../src/features/administration/adminSessions';

function adminContext(text: string) {
  const result = context({ update_id: 1, message: { ...message, text } });

  if (!result.ctx.destination) {
    throw new Error('Missing fixture');
  }

  result.ctx.destination = { ...result.ctx.destination, purposes: ['admin'] };

  return result;
}

it('puts private command previews at the bottom and rejects confirmations from an old panel', async () => {
  const { ctx, telegram } = context({
    update_id: 1,
    message: {
      message_id: 11,
      date: 0,
      chat: { id: 123, type: 'private', first_name: 'Test' },
      from: user,
      text: '/event_preview {"venue":"Test","date":"2099-10-04"}',
    },
  });

  ctx.adminActor = { actorId: 123, chatId: 123, topicId: 0, organisationId: 1, privateChat: true };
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
  jest.mocked(eventDrafts.prepare).mockResolvedValue({ id: 'reviewed', text: 'Preview' });

  await draftCommand(ctx);
  expect(adminSessions.rememberPanel).toHaveBeenCalledWith(ctx.adminSession, 99);
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'editMessageReplyMarkup',
    expect.objectContaining({ message_id: 42 }),
    undefined,
  );
  const old = callback('draft:reviewed');

  old.ctx.adminSession = ctx.adminSession;
  old.ctx.adminActor = ctx.adminActor;

  await draftCallback(old.ctx);
  expect(eventDrafts.confirm).not.toHaveBeenCalled();
  expect(old.telegram).not.toHaveBeenCalledWith(
    expect.anything(),
    'editMessageText',
    expect.anything(),
    undefined,
  );
});

it('passes trusted actor/org/topic and explicit JSON to the service and shows a plain-text confirmation', async () => {
  const { ctx, telegram } = adminContext(
    '/event_preview@SoulfulBot {"venue":"Test","date":"2099-10-04"}',
  );
  const replies = jest.spyOn(ctx, 'reply');

  jest.mocked(eventDrafts.prepare).mockResolvedValue({ id: '123', text: '<Unsafe> & payment' });
  await draftCommand(ctx);
  expect(eventDrafts.prepare).toHaveBeenCalledWith(
    { organisationId: 1, actorId: 123, chatId: -100123, topicId: 5 },
    'event',
    { venue: 'Test', date: '2099-10-04' },
  );
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'sendMessage',
    expect.objectContaining({
      text: '<Unsafe> & payment',
      message_thread_id: 5,
      reply_markup: {
        inline_keyboard: [[{ text: 'Опубликовать', callback_data: 'draft:123' }]],
      },
    }),
    undefined,
  );
  expect(replies.mock.calls[0][1]).not.toHaveProperty('parse_mode');
});
it('rejects unbound/non-admin destinations and malformed JSON without retrieving settings', async () => {
  const { ctx } = context({ update_id: 1, message: { ...message, text: '/event_preview {}' } });

  await draftCommand(ctx);
  expect(eventDrafts.prepare).not.toHaveBeenCalled();
  const admin = adminContext('/event_defaults {bad}');

  await draftCommand(admin.ctx);
  expect(eventDrafts.prepare).not.toHaveBeenCalled();
});
it('confirms only through the service using the callback actor and exact source topic', async () => {
  const { ctx, telegram } = callback('draft:123');

  if (!ctx.destination) {
    throw new Error('Missing fixture');
  }

  ctx.destination = { ...ctx.destination, purposes: ['admin'] };
  jest.mocked(eventDrafts.confirm).mockResolvedValue({ eventId: 42 });
  jest
    .mocked(publications.publish)
    .mockResolvedValue({ eventId: 42, deleted: false, destinations: [] });
  await draftCallback(ctx);
  expect(publications.publish).toHaveBeenCalledWith(
    { organisationId: 1, actorId: 123, chatId: -100123, topicId: 5 },
    42,
    ctx.api,
  );
  expect(eventDrafts.confirm).toHaveBeenCalledWith(
    { organisationId: 1, actorId: 123, chatId: -100123, topicId: 5 },
    '123',
  );
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'editMessageText',
    expect.objectContaining({
      text: expect.stringContaining('Публикация не завершена'),
      chat_id: -100123,
      message_id: 10,
    }),
    undefined,
  );
  expect(telegram).not.toHaveBeenCalledWith(
    expect.anything(),
    'editMessageText',
    expect.anything(),
    expect.anything(),
  );
});
it('shows actionable validation failures but hides database details', async () => {
  const { ctx, telegram } = adminContext('/event_preview {}');

  jest.mocked(eventDrafts.prepare).mockRejectedValueOnce(new DraftInputError('Укажите дату.'));
  await draftCommand(ctx);
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'sendMessage',
    expect.objectContaining({ text: 'Укажите дату.' }),
    undefined,
  );
  jest.mocked(eventDrafts.prepare).mockRejectedValueOnce(new Error('connection string secret'));
  await draftCommand(ctx);
  expect(JSON.stringify(telegram.mock.calls)).not.toContain('connection string secret');
});
it('sends a multi-message preview with a confirmation button only after all text', async () => {
  const { ctx, telegram } = adminContext('/event_defaults {}');
  const replies = jest.spyOn(ctx, 'reply');

  jest.mocked(eventDrafts.prepare).mockResolvedValue({ id: '123', text: 'A'.repeat(7000) });
  await draftCommand(ctx);
  const sends = replies.mock.calls;

  expect(sends).toHaveLength(3);
  expect(sends[0][1]).toMatchObject({ reply_markup: undefined });
  expect(sends[2][1]).toHaveProperty('reply_markup');
});

it('reports publication status without retrying or publishing from a status command', async () => {
  const { ctx, telegram } = adminContext('/publication_status 42');

  jest
    .mocked(publications.status)
    .mockResolvedValue({ eventId: 42, deleted: true, destinations: [] });
  await draftCommand(ctx);
  expect(publications.status).toHaveBeenCalledWith(
    { organisationId: 1, actorId: 123, chatId: -100123, topicId: 5 },
    42,
  );
  expect(publications.publish).not.toHaveBeenCalled();
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'sendMessage',
    expect.objectContaining({ text: expect.stringContaining('Пост регистрации удалён') }),
    undefined,
  );
});
it('routes an explicit retry through the scoped publication service', async () => {
  const { ctx } = adminContext('/publish_event 42');

  jest
    .mocked(publications.publish)
    .mockResolvedValue({ eventId: 42, deleted: false, destinations: [] });
  await draftCommand(ctx);
  expect(publications.publish).toHaveBeenCalledWith(
    { organisationId: 1, actorId: 123, chatId: -100123, topicId: 5 },
    42,
    ctx.api,
  );
  expect(eventDrafts.prepare).not.toHaveBeenCalled();
});
it('does not publish after settings confirmation or failed event confirmation', async () => {
  const { ctx } = callback('draft:123');

  if (!ctx.destination) {
    throw new Error('Missing fixture');
  }

  ctx.destination = { ...ctx.destination, purposes: ['admin'] };
  jest.mocked(eventDrafts.confirm).mockResolvedValueOnce({ eventId: null });
  await draftCallback(ctx);
  jest.mocked(eventDrafts.confirm).mockRejectedValueOnce(new DraftInputError('Нет доступа'));
  await draftCallback(ctx);
  expect(publications.publish).not.toHaveBeenCalled();
});

it('reports denied publication without claiming the event was saved or exists', async () => {
  const { ctx, telegram } = adminContext('/publish_event 42');

  jest
    .mocked(publications.publish)
    .mockRejectedValueOnce(new DraftInputError('Событие недоступно.'));
  await draftCommand(ctx);
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'sendMessage',
    expect.objectContaining({ text: 'Событие недоступно.' }),
    undefined,
  );
});

it('loads the current revision for command edits instead of requiring admins to know internal versions', async () => {
  const { ctx, telegram } = adminContext('/event_edit {"eventId":7,"settings":{"price":30}}');

  jest.mocked(eventDrafts.editable).mockResolvedValue({ eventId: 7, revision: 4 });
  jest
    .mocked(eventDrafts.prepare)
    .mockResolvedValue({ id: 'reviewed-edit', text: 'Edited event preview' });
  await draftCommand(ctx);
  expect(eventDrafts.prepare).toHaveBeenCalledWith(expect.anything(), 'edit', {
    eventId: 7,
    revision: 4,
    settings: { price: 30 },
  });
  expect(JSON.stringify(telegram.mock.calls)).toContain('Подтвердить изменения');
});
