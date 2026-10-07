import { GrammyError, InlineKeyboard } from 'grammy';
import { Action, ButtonText } from '../const';

export function registrationKeyboard(eventId: number): InlineKeyboard {
  return new InlineKeyboard()
    .text(ButtonText.Register, `${Action.Register}:${eventId}`)
    .text(ButtonText.Unregister, `${Action.Unregister}:${eventId}`)
    .row()
    .text(ButtonText.AddGuest, `${Action.AddGuest}:${eventId}`)
    .text(ButtonText.RemoveGuest, `${Action.RemoveGuest}:${eventId}`);
}

export function registrationLink(
  chatId: string,
  topicId: number,
  messageId: number,
): string | null {
  if (!/^-100[1-9]\d*$/.test(chatId)) {
    return null;
  }

  return `https://t.me/c/${chatId.slice(4)}/${topicId ? `${topicId}/` : ''}${messageId}`;
}

export function isMissingMessage(error: unknown): boolean {
  return (
    error instanceof GrammyError &&
    error.error_code === 400 &&
    /^Bad Request: message to (edit|delete) not found$/i.test(error.description)
  );
}

export function isUnchangedMessage(error: unknown): boolean {
  return (
    error instanceof GrammyError &&
    error.error_code === 400 &&
    /^Bad Request: message is not modified/i.test(error.description)
  );
}

export function classifySendError(error: unknown): {
  state: 'failed' | 'uncertain';
  code: string;
  retryAfter: number;
} {
  if (error instanceof GrammyError && [400, 401, 403, 404, 429].includes(error.error_code)) {
    return {
      state: 'failed',
      code: `telegram_${error.error_code}`,
      retryAfter: Math.max(0, error.parameters.retry_after ?? 0),
    };
  }

  return { state: 'uncertain', code: 'unknown_send_outcome', retryAfter: 0 };
}

export function publicationReport(
  status: import('./publicationService').PublicationStatus,
): string {
  const labels = {
    cancelled: 'отменено настройками',
    pending: 'ожидает отправки',
    sending: 'отправка начата; результат пока не подтверждён, повтор заблокирован',
    sent: 'отправлено',
    failed: 'не отправлено; можно повторить /publish_event',
    uncertain: 'результат неизвестен; проверьте чат, повтор заблокирован',
  };

  return [
    `Событие ${status.eventId}.`,
    status.deleted ? 'Пост регистрации удалён. Повторная публикация отключена.' : '',
    !status.deleted && status.roster === 'failed'
      ? `Список участников не обновлён. После устранения ошибки: /publish_event ${status.eventId}`
      : !status.deleted && status.roster === 'pending'
        ? 'Список участников ожидает обновления.'
        : '',
    ...status.destinations.map(
      (destination) =>
        `${destination.kind === 'registration' ? 'Регистрация' : destination.kind === 'announcement' ? 'Анонс' : 'Уведомление'} — ${destination.destination_name} (тема ${destination.topic_id}): ${labels[destination.state]}${destination.retry_at && destination.retry_at.getTime() > Date.now() ? `; повтор после ${destination.retry_at.toLocaleString('ru-RU', { timeZone: 'America/Toronto' })} (Toronto)` : ''}${destination.error_code ? ` [${destination.error_code}]` : ''}`,
    ),
    status.destinations.length
      ? `Статус: /publication_status ${status.eventId}`
      : 'Это событие создано до подключения публикации. Создайте новый preview.',
  ]
    .filter(Boolean)
    .join('\n');
}
