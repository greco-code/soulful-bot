import AbortController from 'abort-controller';
import type { Api } from 'grammy';
import type { PoolClient } from 'pg';
import { escapeHtml } from '../utils/escapeHtml';
import { MessageText } from '../const';
import { logger } from '../utils/logger';
import {
  classifySendError,
  isMissingMessage,
  isUnchangedMessage,
  registrationKeyboard,
} from './publicationValues';

export async function refreshRoster(
  db: PoolClient,
  api: Pick<Api, 'editMessageText' | 'getChatMember'>,
  eventId: number,
  organisationId: number,
  chatId: number,
  messageId: number,
): Promise<void> {
  try {
    await db.query('BEGIN');
    await db.query('SELECT id FROM organisations WHERE id=$1 FOR SHARE', [organisationId]);

    const destination = await db.query(
      `SELECT d.id FROM destinations d JOIN events e ON e.organisation_id=d.organisation_id AND e.chat_id=d.chat_id AND e.topic_id=d.topic_id
      WHERE e.id=$1 AND d.organisation_id=$2 AND 'registrations'=ANY(d.purposes) FOR SHARE OF d`,
      [eventId, organisationId],
    );

    const event = (
      await db.query<{
        description: string;
        registration_deleted: boolean;
        roster_attempts: number;
        roster_dirty: boolean;
        roster_retry_at: Date | null;
      }>(
        'SELECT description, registration_deleted, roster_attempts, roster_dirty, roster_retry_at FROM events WHERE id=$1 AND organisation_id=$2 AND chat_id=$3 AND message_id=$4 FOR UPDATE',
        [eventId, organisationId, chatId, messageId],
      )
    ).rows[0];

    if (!event) {
      await db.query('COMMIT');

      return;
    }

    if (event.registration_deleted || !destination.rowCount) {
      await db.query('UPDATE events SET roster_dirty=FALSE WHERE id=$1 AND organisation_id=$2', [
        eventId,
        organisationId,
      ]);
      await db.query('COMMIT');

      return;
    }

    const cooldown = await db.query(
      'SELECT 1 FROM telegram_chat_limits WHERE chat_id=$1 AND retry_at>CURRENT_TIMESTAMP',
      [chatId],
    );

    if (
      !event.roster_dirty ||
      cooldown.rowCount ||
      (event.roster_retry_at && event.roster_retry_at.getTime() > Date.now())
    ) {
      await db.query('COMMIT');

      return;
    }

    // Hold the event lock through the edit: attendance and other refreshes cannot overtake it.
    const attendees = (
      await db.query<{ name: string; user_id: string | null; guest_of_user_id: string | null }>(
        `SELECT name,user_id,guest_of_user_id FROM attendees WHERE event_id=$1
      ORDER BY COALESCE(guest_of_user_id,user_id), CASE WHEN guest_of_user_id IS NULL THEN 0 ELSE 1 END, id`,
        [eventId],
      )
    ).rows;

    const controller = new AbortController();
    const signal = controller.signal;
    const timeout = setTimeout(() => controller.abort(), 15000);

    try {
      let index = 0;
      const lines: string[] = [];

      for (const row of attendees) {
        if (row.guest_of_user_id) {
          lines.push(`   └─ ${escapeHtml(row.name)}`);
          continue;
        }

        let username = '';

        if (row.user_id) {
          try {
            const member = await api.getChatMember(chatId, Number(row.user_id), signal);

            username = member.user.username ? ` (@${escapeHtml(member.user.username)})` : '';
          } catch (error) {
            if (signal.aborted || classifySendError(error).code === 'telegram_429') {
              throw error;
            }
            // Saved names remain usable when Telegram no longer exposes a member.
          }
        }

        lines.push(`${++index}. ${escapeHtml(row.name)}${username}`);
      }

      const body = `${escapeHtml(event.description.trim())}\n\n${MessageText.AttendeeList}\n${lines.join('\n')}\n\n<b>Всего участников: ${attendees.length}</b>`;

      if (signal.aborted) {
        throw new Error('Roster refresh timed out');
      }

      await api.editMessageText(
        chatId,
        messageId,
        body,
        {
          reply_markup: registrationKeyboard(eventId),
          parse_mode: 'HTML',
        },
        signal,
      );
    } catch (error) {
      if (isMissingMessage(error)) {
        await db.query(
          'UPDATE events SET registration_deleted=TRUE WHERE id=$1 AND organisation_id=$2 AND chat_id=$3 AND message_id=$4',
          [eventId, organisationId, chatId, messageId],
        );
      } else if (!isUnchangedMessage(error)) {
        const failure = classifySendError(error);
        const rateLimited = failure.code === 'telegram_429';
        const attempts = rateLimited ? event.roster_attempts : event.roster_attempts + 1;
        const terminal = failure.state === 'failed' && !rateLimited;

        await db.query(
          `UPDATE events SET roster_dirty=TRUE, roster_attempts=$2,
          roster_retry_at=CURRENT_TIMESTAMP + $3 * INTERVAL '1 second' WHERE id=$1`,
          [
            eventId,
            terminal ? 5 : attempts,
            Math.max(1, failure.retryAfter, Math.min(300, 2 ** attempts)),
          ],
        );

        if (rateLimited) {
          await db.query(
            `INSERT INTO telegram_chat_limits(chat_id,retry_at) VALUES ($1,CURRENT_TIMESTAMP + $2 * INTERVAL '1 second')
            ON CONFLICT(chat_id) DO UPDATE SET retry_at=GREATEST(telegram_chat_limits.retry_at,EXCLUDED.retry_at)`,
            [chatId, Math.max(1, failure.retryAfter)],
          );
        }

        await db.query('COMMIT');
        logger.error('Registration message refresh failed', {
          error,
          operation: 'roster_edit',
          eventId,
          organisationId,
          chatId,
          messageId,
          attempt: attempts,
          retryable: !terminal && attempts < 5,
          retryAfter: Math.max(1, failure.retryAfter, Math.min(300, 2 ** attempts)),
        });

        return;
      }
    } finally {
      clearTimeout(timeout);
    }

    await db.query(
      'UPDATE events SET roster_dirty=FALSE, roster_retry_at=NULL, roster_attempts=0 WHERE id=$1',
      [eventId],
    );
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
}
