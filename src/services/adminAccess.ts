import type { PoolClient } from 'pg';
import type { DraftActor } from './eventDraftService';
import { DraftInputError } from './eventDraftValues';

export function personalSource(actor: DraftActor): boolean {
  return actor.privateChat === true && actor.chatId === actor.actorId && actor.topicId === 0;
}

// Call inside the service transaction after locking the organisation.
export async function requireAdminSource(
  client: PoolClient,
  actor: DraftActor,
  privateOnly = false,
  signupAllowed = false,
): Promise<void> {
  if (actor.privateChat === true && !personalSource(actor)) {
    throw new DraftInputError('Нет доступа: личный admin-чат должен совпадать с пользователем.');
  }

  const role = await client.query(
    `SELECT 1 FROM organisations WHERE id=$2 AND
    (EXISTS (SELECT 1 FROM app_admins WHERE user_id=$1) OR EXISTS
    (SELECT 1 FROM organisation_admins WHERE user_id=$1 AND organisation_id=$2))`,
    [actor.actorId, actor.organisationId],
  );

  if (!role.rowCount) {
    throw new DraftInputError('Нет доступа: нужны права администратора организации.');
  }

  if (personalSource(actor)) {
    return;
  }

  const source = await client.query(
    `SELECT 1 FROM destinations WHERE organisation_id=$1 AND chat_id=$2 AND topic_id=$3
    AND ('admin'=ANY(purposes) OR ($5::BOOLEAN AND 'registrations'=ANY(purposes)))
    AND (NOT $4::BOOLEAN OR is_private) FOR SHARE`,
    [actor.organisationId, actor.chatId, actor.topicId, privateOnly, signupAllowed],
  );

  if (!source.rowCount) {
    throw new DraftInputError(
      'Нет доступа: нужны права администратора и назначение admin для этого чата/темы.',
    );
  }
}
