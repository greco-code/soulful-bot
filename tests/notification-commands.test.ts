import { DraftInputError } from '../src/utils/input';
import { notificationCommand } from '../src/features/delivery/commands/notifications';
import { NotificationService } from '../src/features/delivery/notificationService';

import { callback } from './fixtures';

it('passes only trusted context scope and parsed preferences to the service', async () => {
  const configure = jest
    .spyOn(NotificationService.prototype, 'configure')
    .mockResolvedValue({ defaults: {}, overrides: {}, effective: {} });
  const { ctx } = callback('add:7');

  const message = {
    ...ctx.callbackQuery!.message!,
    text: '/notifications 42 {"minimum_reached":{"enabled":false}}',
  };

  Object.defineProperty(ctx, 'message', { value: message });
  await notificationCommand(ctx);
  expect(configure).toHaveBeenCalledWith(
    { organisationId: 1, actorId: 123, chatId: -100123, topicId: 5 },
    42,
    { minimum_reached: { enabled: false } },
  );
  configure.mockRestore();
});

it('rejects malformed JSON before service access and shows scoped permission errors', async () => {
  const configure = jest
    .spyOn(NotificationService.prototype, 'configure')
    .mockRejectedValue(new DraftInputError('Нет прав'));
  const { ctx } = callback('add:7');

  Object.defineProperty(ctx, 'message', {
    value: { ...ctx.callbackQuery!.message!, text: '/notifications org invalid' },
    configurable: true,
  });

  const reply = jest
    .spyOn(ctx, 'reply')
    .mockResolvedValue({} as Awaited<ReturnType<typeof ctx.reply>>);

  await notificationCommand(ctx);
  expect(configure).not.toHaveBeenCalled();
  Object.defineProperty(ctx, 'message', {
    value: { ...ctx.callbackQuery!.message!, text: '/notifications org' },
  });
  await notificationCommand(ctx);
  expect(reply).toHaveBeenLastCalledWith('Нет прав', { message_thread_id: 5 });
  configure.mockRestore();
});
