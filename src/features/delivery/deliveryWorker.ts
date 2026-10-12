import { PinService, hasPinApi } from './pinService';
import type { PinApi } from './pinService';
import type { Api } from 'grammy';
import type { Pool } from 'pg';
import { PublicationService } from './publicationService';
import { refreshRoster } from './rosterDelivery';
import { logger } from '../../utils/logger';

export class DeliveryWorker {
  private timer?: ReturnType<typeof setTimeout>;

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
      Partial<PinApi>,
  ) {
    this.publications = new PublicationService(pool);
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

      this.failures = 0;

      const dates = [publicationRetry, rosterRetry, pinRetry].filter(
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

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running;
  }
}
