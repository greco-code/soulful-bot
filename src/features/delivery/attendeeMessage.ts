import type { MessageEntity, User } from 'grammy/types';

export interface MentionRecipient {
  name: string;
  user: User;
}

// Keep trimming and message-length policy with each caller; offsets use UTF-16 units.
export function renderAttendeeMentions(body: string, recipients: MentionRecipient[]) {
  let value = body + '\n\n';
  const entities: MessageEntity[] = [];

  for (const recipient of recipients) {
    entities.push({
      type: 'text_mention',
      offset: value.length,
      length: recipient.name.length,
      user: recipient.user,
    });
    value += recipient.name + ' ';
  }

  return { text: value, entities };
}
