import { getDbClient } from '../../db/db';
import { logger } from '../../utils/logger';

export const getEventAttendeesWithUserId = async (
  eventId: string | number,
  organisationId: number,
) => {
  const client = await getDbClient();

  try {
    logger.info(`Attempting to fetch attendees with user_id for event ID: ${eventId}`);

    const result = await client.query<{ user_id: string; name: string }>(
      'SELECT a.user_id, a.name FROM attendees a JOIN events e ON e.id = a.event_id WHERE a.event_id = $1 AND e.organisation_id = $2 AND a.user_id IS NOT NULL ORDER BY a.user_id',
      [eventId, organisationId],
    );

    logger.info(
      `Successfully fetched ${result.rows.length} attendees with user_id for event ID: ${eventId}`,
    );

    return result;
  } catch (err) {
    logger.error('Error fetching attendees with user_id:', err);
    throw err;
  } finally {
    client.release();
  }
};
