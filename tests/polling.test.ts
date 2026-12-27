import { Bot, GrammyError, type Transformer } from 'grammy';
import type { Update } from 'grammy/types';
import { orderUpdates, startPolling } from '../src/polling';
import { setupBotCommands } from '../src/bot';
import { botInfo, message } from './fixtures';
import { organisations } from '../src/features/organisations/organisations';
import { logger } from '../src/utils/logger';

function gate() {
  let release!: () => void;

  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });

  return { promise, release };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

it.each([1, 16, 40])(
  'recovers after %i polling failures with bounded retry waits',
  async (failures) => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    const bot = pollingBot([]);
    const times: number[] = [];
    const failure = new Error('synthetic credential must not be printed');

    const poll = jest.spyOn(bot.api, 'getUpdates').mockImplementation(async (_args, signal) => {
      times.push(Date.now());

      if (times.length <= failures) {
        throw failure;
      }

      if (times.length > failures + 1 && signal && !signal.aborted) {
        await new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve(), { once: true }),
        );
      }

      return [];
    });
    const rawErrors = jest.spyOn(console, 'error').mockImplementation(() => {});
    const runner = startPolling(bot);

    try {
      await flush();

      for (let attempt = 0; attempt < failures; attempt++) {
        expect(times).toHaveLength(attempt + 1);
        await jest.advanceTimersByTimeAsync(5000);
      }

      expect(times.length).toBeGreaterThan(failures);

      for (let attempt = 1; attempt <= failures; attempt++) {
        expect(times[attempt] - times[attempt - 1]).toBeLessThanOrEqual(5000);
      }

      expect(logger.warn).toHaveBeenCalledWith('Telegram polling request failed', {
        error: failure,
        operation: 'polling',
        attempt: failures,
      });
      expect(logger.info).toHaveBeenCalledWith('Telegram polling recovered', {
        operation: 'polling',
        outcome: 'recovered',
        attempt: failures,
      });
      expect(rawErrors).not.toHaveBeenCalled();
    } finally {
      poll.mockRestore();
      const stopping = runner.stop();

      await jest.runOnlyPendingTimersAsync();
      await stopping;
      await runner.task();
      rawErrors.mockRestore();
      jest.useRealTimers();
    }
  },
);

it.each([401, 409])('keeps Telegram %i errors fatal instead of retrying', async (code) => {
  const bot = pollingBot([]);

  const error = new GrammyError(
    'Synthetic failure',
    {
      ok: false,
      error_code: code,
      description: 'Private provider message',
    },
    'getUpdates',
    {},
  );
  const poll = jest.spyOn(bot.api, 'getUpdates').mockRejectedValue(error);
  const runner = startPolling(bot);

  await expect(runner.task()).rejects.toBe(error);
  expect(poll).toHaveBeenCalledTimes(1);
  await runner.stop();
});

it('does not report an intentionally aborted polling request as failure or recovery', async () => {
  const bot = pollingBot([]);
  const runner = startPolling(bot);

  await flush();
  await runner.stop();
  expect(logger.warn).not.toHaveBeenCalled();
  expect(logger.info).not.toHaveBeenCalled();
});

it('announces readiness only after the first successful, non-aborted polling response', async () => {
  const bot = pollingBot([]);
  const response = gate();

  jest.spyOn(bot.api, 'getUpdates').mockImplementationOnce(async () => {
    await response.promise;

    return [];
  });
  const runner = startPolling(bot);

  try {
    await flush();
    expect(logger.info).not.toHaveBeenCalled();
    response.release();
    await flush();
    expect(logger.info).toHaveBeenCalledWith('Telegram polling response received', {
      operation: 'polling',
      outcome: 'ready',
    });
    expect(logger.info).toHaveBeenCalledTimes(1);
  } finally {
    response.release();
    await runner.stop();
  }
});

function pollingBot(updates: Update[]) {
  const bot = new Bot('999:synthetic', { botInfo });
  let remaining = updates;

  bot.api.config.use((async (_previous, method, payload, signal) => {
    if (method !== 'getUpdates') {
      return { ok: true, result: true };
    }

    if (remaining.length) {
      const limit = 'limit' in payload ? Number(payload.limit ?? 100) : 100;
      const batch = remaining.slice(0, limit);

      remaining = remaining.slice(limit);

      return { ok: true, result: batch };
    }

    await new Promise<void>((resolve) => {
      if (!signal || signal.aborted) {
        resolve();
      } else {
        signal?.addEventListener('abort', () => resolve(), { once: true });
      }
    });

    return { ok: true, result: [] };
  }) as Transformer);
  bot.catch(() => {});

  return bot;
}

function update(id: number, actorId = id): Update {
  return {
    update_id: id,
    message: {
      ...message,
      text: '@test_bot request',
      entities: [{ type: 'mention', offset: 0, length: 9 }],
      from: { id: actorId, is_bot: false, first_name: 'Synthetic' },
    },
  };
}

it('processes another user while a slow request is pending and drains on shutdown', async () => {
  const slow = gate();
  const started: number[] = [];
  const completed: number[] = [];
  const bot = pollingBot([update(1), update(2)]);

  bot.use(async (ctx) => {
    started.push(ctx.update.update_id);

    if (ctx.update.update_id === 1) {
      await slow.promise;
    }

    completed.push(ctx.update.update_id);
  });
  const runner = startPolling(bot);

  try {
    await flush();
    expect(started).toEqual([1, 2]);
    expect(completed).toEqual([2]);
    let stopped = false;

    const stopping = runner.stop().then(() => {
      stopped = true;
    });

    await flush();
    expect(stopped).toBe(false);
    slow.release();
    await stopping;
    expect(completed).toEqual([2, 1]);
  } finally {
    slow.release();
    await runner.stop();
    await runner.task();
  }
});

it('bounds concurrent handlers and continues after a handler fails', async () => {
  const slow = gate();
  let active = 0;
  let maximum = 0;
  let completed = 0;
  const bot = pollingBot(Array.from({ length: 40 }, (_, i) => update(i + 1)));
  const errors = jest.fn();

  bot.catch(errors);
  bot.use(async (ctx) => {
    active++;
    maximum = Math.max(maximum, active);
    await slow.promise;
    active--;
    completed++;

    if (ctx.update.update_id === 1) {
      throw new Error('Synthetic failure');
    }
  });
  const runner = startPolling(bot);

  try {
    await flush();
    expect(active).toBe(16);
    slow.release();

    for (let i = 0; i < 10 && completed < 40; i++) {
      await flush();
    }

    expect(completed).toBe(40);
    expect(maximum).toBe(16);
    expect(errors).toHaveBeenCalledTimes(1);
  } finally {
    slow.release();
    await runner.stop();
    await runner.task();
  }
});

it('orders the same actor before reading session state without blocking another actor', async () => {
  const slow = gate();
  const started: number[] = [];
  const bot = pollingBot([]);

  setupBotCommands(bot);
  jest.mocked(organisations.resolve).mockResolvedValue(null);
  bot.use(async (ctx) => {
    started.push(ctx.update.update_id);

    if (ctx.update.update_id === 1) {
      await slow.promise;
    }
  });

  const tasks = [
    bot.handleUpdate(update(1, 10)),
    bot.handleUpdate(update(2, 10)),
    bot.handleUpdate(update(3, 20)),
  ];

  try {
    await flush();
    expect(started).toEqual([1, 3]);
    slow.release();
    await Promise.all(tasks);
    expect(started).toEqual([1, 3, 2]);
  } finally {
    slow.release();
    await Promise.allSettled(tasks);
  }
});

it('keeps a same-actor burst from occupying every polling slot', async () => {
  const slow = gate();
  const started: number[] = [];

  const bot = pollingBot([
    ...Array.from({ length: 16 }, (_, i) => update(i + 1, 10)),
    update(17, 20),
  ]);

  setupBotCommands(bot);
  jest.mocked(organisations.resolve).mockResolvedValue(null);
  bot.use(async (ctx) => {
    started.push(ctx.update.update_id);

    if (ctx.update.update_id === 1) {
      await slow.promise;
    }
  });
  const runner = startPolling(bot);

  try {
    await flush();
    expect(started).toEqual([1, 17]);
    slow.release();
    await flush();
    expect(started).toEqual([1, 17, 2]);
  } finally {
    slow.release();
    await runner.stop();
  }
});

it('queues up to 4 rapid sequential callbacks for one actor and answers overflow with a Russian toast', async () => {
  const slow = gate();
  const started: number[] = [];
  const answered: unknown[] = [];

  const cbUpdate = (id: number): Update => ({
    update_id: id,
    callback_query: {
      id: `cb-${id}`,
      from: { id: 10, is_bot: false, first_name: 'Synthetic' },
      chat_instance: 'ci',
      data: `p:a:g:7:ev:0`,
      message: { ...message, chat: { id: 10, type: 'private', first_name: 'Synthetic' } },
    },
  });

  const bot = new Bot('999:synthetic', { botInfo });

  bot.api.config.use((async (_previous, method, payload) => {
    if (method === 'answerCallbackQuery') {
      answered.push(payload);
    }

    return { ok: true, result: true };
  }) as Transformer);

  bot.use(orderUpdates());
  bot.use(async (ctx) => {
    started.push(ctx.update.update_id);

    if (ctx.update.update_id === 1) {
      await slow.promise;
    }
  });

  const tasks = [1, 2, 3, 4, 5].map((id) => bot.handleUpdate(cbUpdate(id)));

  try {
    await flush();
    expect(started).toEqual([1]);
    expect(answered).toHaveLength(1);
    expect(JSON.stringify(answered[0])).toContain('Предыдущий запрос ещё обрабатывается');
    slow.release();
    await Promise.all(tasks);
    expect(started).toEqual([1, 2, 3, 4]);
  } finally {
    slow.release();
    await Promise.allSettled(tasks);
  }
});
