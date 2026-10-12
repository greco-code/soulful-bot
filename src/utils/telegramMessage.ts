import type { PoolClient } from 'pg';
import type { BotContext } from '../types/index';
import { getDbClient } from '../db/db';
import { isMissingMessage, isUnchangedMessage } from '../features/delivery/publicationValues';

export async function handleRegistrationEditError(
  ctx: BotContext,
  eventId: number,
  chatId: number,
  messageId: number,
  error: unknown,
  client?: PoolClient,
): Promise<boolean> {
  if (isUnchangedMessage(error)) {
    return true;
  }

  if (!isMissingMessage(error) || !ctx.destination) {
    return false;
  }

  const db = client ?? (await getDbClient());

  try {
    await db.query(
      `UPDATE events SET registration_deleted=TRUE
      WHERE id=$1 AND organisation_id=$2 AND chat_id=$3 AND message_id=$4`,
      [eventId, ctx.destination.organisation_id, chatId, messageId],
    );
  } finally {
    if (!client) {
      db.release();
    }
  }

  return true;
}
