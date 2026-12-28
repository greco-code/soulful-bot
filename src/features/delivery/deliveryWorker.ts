import { PinService, hasPinApi } from './pinService';
import type { PinApi } from './pinService';
import type { Api } from 'grammy';
import type { Pool } from 'pg';
import { PublicationService } from './publicationService';
import { refreshRoster } from './rosterDelivery';
import { renderRoster } from './rosterPresentation';
import { isMissingMessage, isUnchangedMessage } from './publicationValues';
import { withTransaction } from '../../db/transaction';
import { logger } from '../../utils/logger';

const DEFAULT_SWEEP_INTERVAL_MS = 60_000;

export class DeliveryWorker {
  private timer?: ReturnType<typeof setTimeout>;

  private sweepTimer?: ReturnType<typeof setInterval>;

  private running?: Promise<void>;

  private requested = false;

  private stopped = false;

  private failures = 0;

  private readonly publications: PublicationService;

  constructor(
    private readonly pool: Pool,
    private readonly api: Pick<
      Api,
      'sendMessage' | 'editMessageText' | 'getChatMember' | 'getChat'
    > &
      Partial<Pick<Api, 'editMessageReplyMarkup'>> &
      Partial<PinApi>,
  ) {
    this.publications = new PublicationService(pool);
  }

  start(sweepIntervalMs = DEFAULT_SWEEP_INTERVAL_MS): void {
    if (this.stopped) {
      return;
    }

    this.wake();

    if (!this.sweepTimer && sweepIntervalMs > 0) {
      this.sweepTimer = setInterval(this.wake, sweepIntervalMs);
      this.sweepTimer.unref?.();
    }
  }

  wake = (): void => {
    if (this.stopped) {
      return;
    }

    this.requested = true;

    if (this.running) {
      return;
    }

    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.running = this.run().finally(() => {
        this.running = undefined;

        if (this.requested) {
          this.wake();
        }
      });
    }, 0);
  };

  private async run(): Promise<void> {
    this.requested = false;

    try {
      await this.closeEndedRegistrations();

      await this.publications.recover(this.api);

      const events = await this.pool.query<{
        id: number;
        organisation_id: number;
        chat_id: string;
        message_id: string;
      }>(`
        SELECT e.* FROM events e LEFT JOIN telegram_chat_limits l ON l.chat_id=e.chat_id
        WHERE roster_dirty AND NOT registration_deleted AND message_id IS NOT NULL AND roster_attempts<5
        AND (roster_retry_at IS NULL OR roster_retry_at<=CURRENT_TIMESTAMP) AND (l.retry_at IS NULL OR l.retry_at<=CURRENT_TIMESTAMP)`);

      for (const event of events.rows) {
        const client = await this.pool.connect();

        try {
          await refreshRoster(
            client,
            this.api,
            event.id,
            event.organisation_id,
            Number(event.chat_id),
            Number(event.message_id),
          );
        } finally {
          client.release();
        }
      }

      const pins = new PinService(this.pool);

      if (hasPinApi(this.api)) {
        await pins.recover(this.api);
      }

      const pinRetry = hasPinApi(this.api) ? await pins.nextRetry() : null;
      const publicationRetry = await this.publications.nextRetry();

      const rosterRetry = (
        await this.pool.query<{ retry_at: Date | null }>(`
        SELECT MIN(GREATEST(COALESCE(roster_retry_at,CURRENT_TIMESTAMP),COALESCE(l.retry_at,CURRENT_TIMESTAMP))) AS retry_at
        FROM events e LEFT JOIN telegram_chat_limits l ON l.chat_id=e.chat_id
        WHERE roster_dirty AND NOT registration_deleted AND message_id IS NOT NULL AND roster_attempts<5`)
      ).rows[0].retry_at;

      const nextEnd =
        (
          await this.pool.query<{ retry_at: Date | null }>(`
        SELECT MIN(COALESCE(ends_at, starts_at)) AS retry_at
        FROM events
        WHERE COALESCE(ends_at, starts_at) > CURRENT_TIMESTAMP
          AND NOT registration_deleted AND message_id IS NOT NULL
          AND COALESCE((snapshot->>'buttons_closed')::boolean, false) = false`)
        ).rows[0]?.retry_at ?? null;

      this.failures = 0;

      const dates = [publicationRetry, rosterRetry, pinRetry, nextEnd].filter(
        (date): date is Date => date !== null,
      );

      if (dates.length && !this.stopped) {
        const delay = Math.max(100, Math.min(...dates.map((date) => date.getTime())) - Date.now());

        this.timer = setTimeout(this.wake, Math.min(delay, 2147483647));
      }
    } catch (error) {
      logger.error('Delivery recovery failed; pending work is retained', {
        error,
        operation: 'delivery_recovery',
        attempt: this.failures + 1,
        retryable: this.failures < 5,
      });

      // Bound infrastructure retries; a new mutation or restart can wake recovery again.
      if (++this.failures <= 5 && !this.stopped) {
        this.timer = setTimeout(this.wake, 1000 * 2 ** this.failures);
      }
    }
  }

  private async closeEndedRegistrations(): Promise<void> {
    const canEditText = typeof this.api.editMessageText === 'function';
    const canEditMarkup = typeof this.api.editMessageReplyMarkup === 'function';

    if (!canEditText && !canEditMarkup) {
      return;
    }

    const ended = await this.pool.query<{
      id: number;
      organisation_id: number;
      chat_id: string;
      message_id: string;
      description: string;
      max_attendees: number | null;
    }>(`
      SELECT id, organisation_id, chat_id, message_id, description, max_attendees
      FROM events
      WHERE COALESCE(ends_at, starts_at) <= CURRENT_TIMESTAMP
        AND NOT registration_deleted
        AND message_id IS NOT NULL
        AND chat_id IS NOT NULL
        AND COALESCE((snapshot->>'buttons_closed')::boolean, false) = false
      LIMIT 20`);

    for (const listed of ended.rows) {
      await withTransaction(this.pool, async (client) => {
        const event = (
          await client.query<{
            id: number;
            organisation_id: number;
            chat_id: string | null;
            message_id: string | null;
            description: string;
            max_attendees: number | null;
            registration_deleted: boolean;
            ended: boolean;
            snapshot: { cancelled?: boolean; buttons_closed?: boolean } | null;
          }>(
            `SELECT id, organisation_id, chat_id, message_id, description, max_attendees,
                    registration_deleted, snapshot,
                    COALESCE(ends_at, starts_at) IS NOT NULL
                      AND COALESCE(ends_at, starts_at) <= CURRENT_TIMESTAMP AS ended
             FROM events
             WHERE id = $1
             FOR UPDATE`,
            [listed.id],
          )
        ).rows[0];

        if (!event) {
          return;
        }

        const snapshot = event.snapshot ?? {};

        if (
          event.registration_deleted ||
          snapshot.cancelled ||
          snapshot.buttons_closed ||
          event.chat_id === null ||
          event.message_id === null ||
          !event.ended
        ) {
          return;
        }

        let renderedLockedRoster = false;
        let closedButtons = false;

        if (canEditText && typeof event.description === 'string') {
          try {
            const attendeeRows = (
              await client.query<{
                name: string;
                guest_of_user_id: string | null;
                username: string | null;
              }>(
                `SELECT a.name, a.guest_of_user_id, u.username
                 FROM attendees a
                 LEFT JOIN known_users u ON u.user_id = a.user_id
                 WHERE a.event_id = $1
                 ORDER BY COALESCE(a.guest_of_user_id, a.user_id), CASE WHEN a.guest_of_user_id IS NULL THEN 0 ELSE 1 END, a.id`,
                [event.id],
              )
            ).rows;

            const attendees = attendeeRows.map((row) => ({
              name: row.name,
              username: row.guest_of_user_id ? '' : (row.username ?? ''),
              guest: Boolean(row.guest_of_user_id),
            }));

            const body = renderRoster(
              event.description,
              attendees,
              event.max_attendees ?? undefined,
              true,
            );

            await this.api.editMessageText(Number(event.chat_id), Number(event.message_id), body, {
              parse_mode: 'HTML',
              reply_markup: { inline_keyboard: [] },
            });
            renderedLockedRoster = true;
            closedButtons = true;
          } catch (error) {
            if (isUnchangedMessage(error)) {
              renderedLockedRoster = true;
              closedButtons = true;
            } else if (isMissingMessage(error)) {
              closedButtons = true;
            } else {
              logger.warn(
                'Could not update ended event post text; falling back to markup cleanup',
                {
                  error,
                  operation: 'close_ended_registration',
                  eventId: event.id,
                  organisationId: event.organisation_id,
                },
              );
            }
          }
        }

        if (!closedButtons && canEditMarkup) {
          try {
            await this.api.editMessageReplyMarkup!(
              Number(event.chat_id),
              Number(event.message_id),
              {
                reply_markup: { inline_keyboard: [] },
              },
            );
            closedButtons = true;
          } catch (error) {
            logger.warn('Could not strip signup buttons from ended event post', {
              error,
              operation: 'close_ended_registration',
              eventId: event.id,
              organisationId: event.organisation_id,
            });
          }
        }

        if (!closedButtons) {
          return;
        }

        await client.query(
          renderedLockedRoster
            ? `UPDATE events
               SET roster_dirty = FALSE,
                   roster_retry_at = NULL,
                   snapshot = COALESCE(snapshot, '{}'::jsonb) || '{"buttons_closed": true}'::jsonb
               WHERE id = $1 AND organisation_id = $2`
            : `UPDATE events
               SET snapshot = COALESCE(snapshot, '{}'::jsonb) || '{"buttons_closed": true}'::jsonb
               WHERE id = $1 AND organisation_id = $2`,
          [event.id, event.organisation_id],
        );

        await client.query(
          `UPDATE event_publications
           SET state = CASE WHEN state IN ('pending', 'failed') THEN 'cancelled' ELSE state END,
               retry_at = NULL,
               pin_state = CASE WHEN pin_state IN ('pending', 'failed') THEN 'cancelled' ELSE pin_state END,
               updated_at = CURRENT_TIMESTAMP
           WHERE event_id = $1 AND organisation_id = $2`,
          [event.id, event.organisation_id],
        );
      });
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    clearInterval(this.sweepTimer);
    this.sweepTimer = undefined;
    await this.running;
  }
}
