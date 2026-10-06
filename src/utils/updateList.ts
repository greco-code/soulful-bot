import { escapeHtml } from './escapeHtml';
import { BotContext } from '../types';
import { getDbClient } from '../db';
import { MessageText } from '../const';
import { logger } from './logger';

export const updateAttendeeList = async (
  ctx: BotContext,
  eventId: number,
  chatId: number | undefined,
  messageId: number | undefined,
) => {
  if (!ctx.destination || !chatId || !messageId) {
    return;
  }

  const db = await getDbClient();

  try {
    // Get all attendees including guests
    // Order: group guests with their user (COALESCE), then user before guests (NULLS FIRST), then by id
    const attendeesResult = await db.query(
      `SELECT a.name, a.user_id, a.guest_of_user_id FROM attendees a JOIN events e ON e.id = a.event_id
       WHERE a.event_id = $1 AND e.organisation_id = $2 AND e.chat_id = $3 AND e.message_id = $4
       ORDER BY COALESCE(a.guest_of_user_id, a.user_id), CASE WHEN a.guest_of_user_id IS NULL THEN 0 ELSE 1 END, a.id`,
      [eventId, ctx.destination.organisation_id, chatId, messageId],
    );
    const attendees = attendeesResult.rows;

    // Calculate index for each attendee based on position (excluding guests)
    const attendeeList = await Promise.all(
      attendees.map(
        async (
          row: { name: string; user_id: number | null; guest_of_user_id: number | null },
          index: number,
        ) => {
          try {
            if (!chatId) {
              return;
            }

            // If it's a guest, display it indented under the user
            if (row.guest_of_user_id) {
              return `   └─ ${escapeHtml(row.name)}`;
            }

            // Calculate attendee index by counting non-guest attendees before this one
            const attendeeIndex =
              attendees.slice(0, index).filter((r) => !r.guest_of_user_id).length + 1;

            // Regular attendee
            const user = row.user_id
              ? await ctx.api
                  .getChatMember(chatId, row.user_id)
                  .then((u) => (u.user.username ? ` (@${escapeHtml(u.user.username)})` : ''))
              : '';

            return `${attendeeIndex}. ${escapeHtml(row.name)}${user}`;
          } catch (err) {
            logger.error(`Failed to fetch username for user_id: ${row.user_id}`, err);

            if (row.guest_of_user_id) {
              return `   └─ ${escapeHtml(row.name)}`;
            }

            // Calculate index for error case too
            const attendeeIndex =
              attendees.slice(0, index).filter((r) => !r.guest_of_user_id).length + 1;

            return `${attendeeIndex}. ${escapeHtml(row.name)}`;
          }
        },
      ),
    );

    const attendeeListText = attendeeList.filter(Boolean).join('\n');
    const totalCount = attendees.length;
    const finalListText = `${attendeeListText}\n\n<b>Всего участников: ${totalCount}</b>`;

    const originalDescription =
      ctx.callbackQuery?.message?.text?.split(`\n\n${MessageText.AttendeeList}`)[0] ||
      ctx.message?.reply_to_message?.text?.split(`\n\n${MessageText.AttendeeList}`)[0] ||
      '';

    const updatedDescription = `${escapeHtml(originalDescription.trim())}\n\n${MessageText.AttendeeList}\n${finalListText}`;

    if (chatId && messageId) {
      try {
        const messageThreadId = ctx.message?.message_thread_id;

        await ctx.api.editMessageText(chatId, messageId, updatedDescription, {
          reply_markup:
            ctx.callbackQuery?.message?.reply_markup || ctx.message?.reply_to_message?.reply_markup, // Preserve the inline keyboard
          parse_mode: 'HTML',
        });
      } catch (error) {
        logger.error('Error editing message:', error);
      }
    } else {
      logger.error(`Failed to edit message: ${messageId}`);
    }
  } catch (error) {
    logger.error('Error fetching attendees:', error);
  } finally {
    db.release();
  }
};
