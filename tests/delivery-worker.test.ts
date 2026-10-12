import type { Pool } from 'pg';
import type { Api } from 'grammy';
import { DeliveryWorker } from '../src/features/delivery/deliveryWorker';
import { PublicationService } from '../src/features/delivery/publicationService';
import {
  notificationPolicy,
  parseNotifications,
} from '../src/features/delivery/notificationSettings';

const query = jest.fn();
const pool = { query } as unknown as Pool;
const api = {} as Pick<Api, 'sendMessage' | 'getChatMember' | 'editMessageText' | 'getChat'>;

beforeEach(() => {
  jest.useFakeTimers();
  query.mockReset().mockImplementation(async (sql: string) => ({
    rows: sql.includes('MIN(') ? [{ retry_at: null }] : [],
  }));
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it('coalesces wakeups, recovers once, then leaves no idle polling timer', async () => {
  const recover = jest.spyOn(PublicationService.prototype, 'recover').mockResolvedValue();

  jest.spyOn(PublicationService.prototype, 'nextRetry').mockResolvedValue(null);
  const worker = new DeliveryWorker(pool, api);

  worker.wake();
  worker.wake();
  worker.wake();
  await jest.advanceTimersByTimeAsync(1);
  expect(recover).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
  await jest.advanceTimersByTimeAsync(3600000);
  expect(recover).toHaveBeenCalledTimes(1);
  await worker.stop();
});

it('wakes at a known retry time and stops scheduling when the work is complete', async () => {
  const recover = jest.spyOn(PublicationService.prototype, 'recover').mockResolvedValue();

  jest
    .spyOn(PublicationService.prototype, 'nextRetry')
    .mockResolvedValueOnce(new Date(Date.now() + 60000))
    .mockResolvedValue(null);
  const worker = new DeliveryWorker(pool, api);

  worker.wake();
  await jest.advanceTimersByTimeAsync(59000);
  expect(recover).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(1002);
  expect(recover).toHaveBeenCalledTimes(2);
  expect(jest.getTimerCount()).toBe(0);
  await worker.stop();
});

it('does not lose a wakeup that arrives while a recovery pass is running', async () => {
  let release!: () => void;

  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });

  const recover = jest
    .spyOn(PublicationService.prototype, 'recover')
    .mockReturnValueOnce(gate)
    .mockResolvedValue();

  jest.spyOn(PublicationService.prototype, 'nextRetry').mockResolvedValue(null);
  const worker = new DeliveryWorker(pool, api);

  worker.wake();
  await jest.advanceTimersByTimeAsync(1);
  worker.wake();
  release();
  await jest.advanceTimersByTimeAsync(2);
  expect(recover).toHaveBeenCalledTimes(2);
  await worker.stop();
  worker.wake();
  expect(jest.getTimerCount()).toBe(0);
});

it('bounds infrastructure retries rather than polling indefinitely', async () => {
  const recover = jest
    .spyOn(PublicationService.prototype, 'recover')
    .mockRejectedValue(new Error('Database unavailable'));
  const worker = new DeliveryWorker(pool, api);

  worker.wake();
  await jest.runAllTimersAsync();
  expect(recover).toHaveBeenCalledTimes(6);
  expect(jest.getTimerCount()).toBe(0);
  await worker.stop();
});

it('validates settings and resolves per-event fields over organisation defaults', () => {
  const defaults = parseNotifications({
    minimum_reached: { enabled: true, destinationIds: [1, 1, 2] },
  });

  expect(
    notificationPolicy(defaults, { minimum_reached: { enabled: false } }, 'minimum_reached'),
  ).toEqual({ enabled: false, destinationIds: [1, 2] });
  expect(notificationPolicy({}, {}, 'below_minimum').enabled).toBe(false);
  expect(notificationPolicy({}, {}, 'announcement').enabled).toBe(true);
  expect(() => parseNotifications({ minimum_reached: { enabled: 'yes' } })).toThrow();
  expect(() => parseNotifications({ minimum_reached: { destinationIds: [-1] } })).toThrow();
  expect(() => parseNotifications({ arbitrary: true })).toThrow();
});
