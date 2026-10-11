import type { Api } from 'grammy';
import type { BindingTarget } from './setupReview';
import { DraftInputError } from './eventDraftValues';

export async function checkTelegramBinding(
  api: Pick<Api, 'getChat' | 'getChatMember'>,
  actorId: number,
  botId: number,
  target: BindingTarget,
  isPrivate?: boolean,
): Promise<void> {
  const chat = await api.getChat(target.chatId);

  if (chat.id !== target.chatId || chat.type === 'channel') {
    throw new DraftInputError('Назначайте группы, темы или личный чат с ботом.');
  }

  const publicChat =
    chat.type !== 'private' &&
    (('username' in chat && !!chat.username) ||
      ('active_usernames' in chat && !!chat.active_usernames?.length));

  if (
    isPrivate !== undefined &&
    ((isPrivate && publicChat) || (!isPrivate && chat.type === 'private'))
  ) {
    throw new DraftInputError('Приватность чата не соответствует назначению.');
  }

  if (chat.type === 'private') {
    if (target.topicId) {
      throw new DraftInputError('Личный чат не поддерживает темы.');
    }

    return;
  }

  const [user, bot] = await Promise.all([
    api.getChatMember(target.chatId, actorId),
    api.getChatMember(target.chatId, botId),
  ]);

  if (!['creator', 'administrator'].includes(user.status) || bot.status !== 'administrator') {
    throw new DraftInputError('Пользователь и бот должны быть администраторами чата.');
  }

  if (!bot.can_delete_messages) {
    throw new DraftInputError('Боту нужны права удаления сообщений.');
  }

  if (target.topicId && (chat.type !== 'supergroup' || !chat.is_forum || !bot.can_manage_topics)) {
    throw new DraftInputError('Для темы нужны форум-группа и права управления темами у бота.');
  }
}
