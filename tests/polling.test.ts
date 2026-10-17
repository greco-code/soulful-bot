import { Bot, type Transformer } from 'grammy';
import type { Update } from 'grammy/types';
import { startPolling } from '../src/polling';
import { setupBotCommands } from '../src/bot';
import { botInfo, message } from './fixtures';
import { organisations } from '../src/features/organisations/organisations';

function gate() {
  let release!: () => void;

  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });

  return { promise, release };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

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
