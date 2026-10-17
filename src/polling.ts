import type { Bot, Context, MiddlewareFn } from 'grammy';
import { run, sequentialize } from '@grammyjs/runner';
import { mentionsBot } from './utils/botMention';

export function orderUpdates(): MiddlewareFn<Context> {
  const pending = new Map<number, number>();
  const ordered = sequentialize<Context>((ctx) => ctx.from?.id.toString());

  return async (ctx, next) => {
    const actor = ctx.from?.id;

    const addressed =
      ctx.chat?.type === 'private' ||
      !!ctx.callbackQuery ||
      ctx.message?.entities?.some((entity) => entity.type === 'bot_command') ||
      mentionsBot(ctx) ||
      ctx.message?.reply_to_message?.from?.id === ctx.me.id;

    if (!actor || !addressed) {
      await next();

      return;
    }

    const count = pending.get(actor) ?? 0;

    if (count >= 2) {
      const text = 'Предыдущий запрос ещё обрабатывается. Подождите и повторите это действие.';

      if (ctx.callbackQuery) {
        await ctx.answerCallbackQuery({ text });
      } else if (ctx.chat) {
        await ctx.reply(text, { message_thread_id: ctx.message?.message_thread_id });
      }

      return;
    }

    pending.set(actor, count + 1);

    try {
      await ordered(ctx, next);
    } finally {
      const remaining = (pending.get(actor) ?? 1) - 1;

      if (remaining) {
        pending.set(actor, remaining);
      } else {
        pending.delete(actor);
      }
    }
  };
}

export function startPolling(bot: Bot<Context>) {
  const active = new Set<Promise<void>>();

  const runner = run(
    {
      init: () => bot.init(),
      api: {
        getUpdates: (args, signal) =>
          bot.api.getUpdates({ ...args, limit: Math.min(args.limit, 16) }, signal),
      },
      errorHandler: (error: Parameters<typeof bot.errorHandler>[0]) => bot.errorHandler(error),
      handleUpdate: (update: Parameters<typeof bot.handleUpdate>[0]) => {
        const task = bot.handleUpdate(update);

        active.add(task);
        void task.then(
          () => active.delete(task),
          () => active.delete(task),
        );

        return task;
      },
    },
    { sink: { concurrency: 16 }, runner: { silent: true } },
  );

  return {
    task: () => runner.task(),
    stop: async () => {
      await runner.stop();
      // Runner polling can finish while its concurrent handlers are still active.
      await Promise.allSettled(active);
    },
  };
}
