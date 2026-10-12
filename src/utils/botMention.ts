import type { BotContext } from '../types/index';

export function mentionsBot(ctx: BotContext): boolean {
  return Boolean(
    ctx.message?.entities?.some((entity) => {
      if (entity.type === 'text_mention') {
        return entity.user.id === ctx.me.id;
      }

      return (
        entity.type === 'mention' &&
        ctx.message!.text?.slice(entity.offset, entity.offset + entity.length).toLowerCase() ===
          `@${ctx.me.username.toLowerCase()}`
      );
    }),
  );
}
