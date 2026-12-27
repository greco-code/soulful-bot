import { DraftInputError } from '../../../utils/input';
import { InlineKeyboard } from 'grammy';
import type { BotContext } from '../../../types/index';
import type { AppConfig } from '../../../config/config';
import { interpretEvent } from '../../../ai/gemini';
import { AiError, type EventIntent } from '../../../ai/eventIntent';
import {
  aiRateLimiter,
  assertSafeNlInputLength,
  enforceIntentRbac,
  isDirectPromptInjection,
  SAFE_GREETING_REPLY,
  sanitizeNlInput,
} from '../../../ai/aiGuardrails';
import { adminSessions } from '../../administration/adminSessions';
import { useSession } from '../../administration/menu/context';
import { torontoDate } from '../../events/eventDraftValues';
import type { PlayerProfile } from '../playerProfileService';
import { playerProfiles } from '../playerProfiles';
import { updateAttendeeList } from '../../../utils/updateList';
import { logger } from '../../../utils/logger';

const profileRequest =
  /\b(nickname|profile|call me)\b|\bmy nick\b|мой ник|мне ник|меня ник|игров.*ник|измени.*ник|поменяй.*ник|удали.*ник|убери.*ник|покажи.*профил|мой профил|(?:установ|постав|задай|сохрани).*ник|зови меня|называй меня/i;
const yes = /^(да|yes|подтверждаю|сохранить)[.!]?$/i;
const no = /^(нет|no|отмена|cancel)[.!]?$/i;

export function isDirectProfileNicknameRequest(input: string): boolean {
  return profileRequest.test(input.trim());
}

export async function applyDirectProfileIntent(
  ctx: BotContext,
  intent: Pick<EventIntent, 'action' | 'profilePatch'>,
  request: string,
): Promise<'show' | 'handled'> {
  if (!ctx.from) {
    return 'handled';
  }

  if (intent.action === 'show_profile') {
    await playerProfiles.cancel(ctx.from.id);

    return 'show';
  }

  const nickname = intent.action === 'clear_nickname' ? null : intent.profilePatch?.nickname;

  if (nickname && !request.includes(nickname)) {
    throw new DraftInputError('Пришлите точный игровой ник, без изменений.');
  }

  const fallbackName = `${ctx.from.first_name} ${ctx.from.last_name || ''}`.trim() || undefined;

  await playerProfiles.save(ctx.from.id, nickname ?? null, fallbackName);

  const posts =
    typeof playerProfiles.affectedUpcomingPosts === 'function'
      ? await playerProfiles.affectedUpcomingPosts(ctx.from.id)
      : [];

  for (const post of posts) {
    await updateAttendeeList(ctx, post.eventId, post.chatId, post.messageId, post.organisationId);
  }

  const syncSummary = posts.length
    ? `Обновлено в ${posts.length} ${posts.length === 1 ? 'предстоящей игре' : 'предстоящих играх'}.`
    : nickname
      ? 'Будет использоваться для ваших записей на игры.'
      : 'Теперь используется ваше имя Telegram.';

  await ctx.reply(
    nickname
      ? `✅ Игровой ник сохранён: ${nickname}\n\n${syncSummary}`
      : `✅ Игровой ник удалён.\n\n${syncSummary}`,
  );

  return 'handled';
}

export async function resolveProfileReview(
  ctx: BotContext,
  id: string,
  messageId: number,
  confirmed: boolean,
): Promise<void> {
  if (
    !ctx.from ||
    ctx.chat?.type !== 'private' ||
    ctx.chat.id !== ctx.from.id ||
    !(await playerProfiles.resolveAiReview(ctx.from.id, id, messageId, confirmed))
  ) {
    throw new DraftInputError('Предпросмотр ника устарел или недоступен. Запросите новый.');
  }

  if (confirmed && typeof playerProfiles.affectedUpcomingPosts === 'function') {
    const posts = await playerProfiles.affectedUpcomingPosts(ctx.from.id);

    for (const post of posts) {
      await updateAttendeeList(ctx, post.eventId, post.chatId, post.messageId, post.organisationId);
    }
  }

  ctx.replaceMenu = true;
  ctx.resultNotice = confirmed ? '✅ Сохранено' : 'Отменено';
}

export async function handleProfileAi(
  ctx: BotContext,
  config: AppConfig['ai'],
  profile: PlayerProfile,
  input: string,
  profileOnly = false,
  mode: 'all' | 'review' | 'intent' = 'all',
): Promise<'show' | 'handled' | false> {
  const hasBlockingAdminForm = Boolean(
    ctx.adminSession?.form &&
    (ctx.adminSession.form.field || !isDirectProfileNicknameRequest(input)),
  );

  if (
    !ctx.from ||
    ctx.chat?.type !== 'private' ||
    ctx.chat.id !== ctx.from.id ||
    input.startsWith('/') ||
    hasBlockingAdminForm
  ) {
    return false;
  }

  const review = profile.ai_review;

  if (mode === 'review' && !review) {
    return false;
  }

  const reply = ctx.message?.reply_to_message;

  const responding =
    review && reply?.from?.id === ctx.me.id && reply.message_id === review.messageId;

  if (responding && (yes.test(input) || no.test(input))) {
    await resolveProfileReview(ctx, review.id, reply.message_id, yes.test(input));

    return 'show';
  }

  if (review && (yes.test(input) || no.test(input))) {
    throw new DraftInputError('Ответьте на текущий предпросмотр ника или используйте его кнопки.');
  }

  const continuation =
    review && !review.ready && Date.parse(review.expiresAt) > Date.now() && (responding || !reply);

  if (mode === 'review' && !continuation) {
    return false;
  }

  if (!profileOnly && !profileRequest.test(input) && !continuation) {
    return false;
  }

  if (!config) {
    if (mode === 'intent') {
      return false;
    }

    await ctx.reply('ИИ недоступен. Используйте /profile.');

    return 'handled';
  }

  const cleanInput = sanitizeNlInput(input);

  if (!cleanInput) {
    return false;
  }

  assertSafeNlInputLength(cleanInput);

  if (isDirectPromptInjection(cleanInput)) {
    await ctx.reply(
      'В личном профиле можно посмотреть, изменить или удалить только свой игровой ник. Например: «Мой ник Vesper».',
    );

    return 'handled';
  }

  const request = continuation ? `${review.request}\nУточнение: ${cleanInput}` : cleanInput;

  if (request.length > 3000) {
    throw new DraftInputError('Запрос слишком длинный.');
  }

  let progressId: number | undefined;

  try {
    aiRateLimiter.consume(ctx.from.id, !profileOnly);

    try {
      progressId = (await ctx.reply('⏳ Обрабатываю запрос…', { disable_notification: true }))
        .message_id;
    } catch (error) {
      logger.warn('Profile AI processing message could not be sent', {
        error,
        operation: 'ai_profile_progress',
      });
    }

    const rawIntent = await interpretEvent(config, request, {
      profileOnly: true,
      today: torontoDate(),
      venues: [],
      events: [],
      repliedEventRef: null,
    });

    const intent = enforceIntentRbac(rawIntent, 'profile_only');

    if (
      intent.eventRef ||
      intent.venueRef ||
      intent.eventPatch ||
      intent.settingsPatch ||
      intent.venuePatch ||
      intent.attendance ||
      intent.attendanceQuery ||
      intent.broadcast ||
      intent.setup ||
      intent.discovery ||
      intent.notificationPatch ||
      intent.pinPatch ||
      intent.deliveryScope ||
      intent.date ||
      intent.endDate ||
      intent.startTime ||
      intent.endTime
    ) {
      throw new AiError('ai_invalid_response');
    }

    if (intent.action === 'greeting') {
      await ctx.reply(SAFE_GREETING_REPLY);

      return 'handled';
    }

    if (intent.action === 'show_profile') {
      if (ctx.adminSession?.form) {
        useSession(ctx, await adminSessions.change(ctx.adminSession, { form: null }));
      }

      return await applyDirectProfileIntent(ctx, intent, request);
    }

    if (
      !['set_nickname', 'clear_nickname', 'clarify'].includes(intent.action) ||
      (intent.action === 'clarify' && !intent.profilePatch)
    ) {
      await ctx.reply(
        'В личном профиле можно посмотреть, изменить или удалить только свой игровой ник. Например: «Мой ник Vesper».',
      );

      return 'handled';
    }

    const nickname = intent.action === 'clear_nickname' ? null : intent.profilePatch?.nickname;

    if (nickname && !request.includes(nickname)) {
      throw new DraftInputError('Пришлите точный игровой ник, без изменений.');
    }

    const isExplicitDirectChange =
      intent.action === 'clear_nickname' || (intent.action === 'set_nickname' && Boolean(nickname));

    if (isExplicitDirectChange) {
      if (ctx.adminSession?.form) {
        useSession(ctx, await adminSessions.change(ctx.adminSession, { form: null }));
      }

      return await applyDirectProfileIntent(ctx, intent, request);
    }

    const pending = await playerProfiles.prepareAiReview(ctx.from.id, nickname, request);
    const keyboard = new InlineKeyboard();

    if (pending.ready) {
      keyboard.text('Сохранить', `profile:yes:${pending.id}`);
    }

    keyboard.text('Отмена', `profile:no:${pending.id}`);

    const sent = await ctx.reply(
      pending.ready
        ? `🎭 Мой игровой ник\n\nСейчас: ${profile.nickname ?? 'Не задан'}\nПосле изменения: ${nickname ?? 'Не задан'}\n\nСохранить изменения?`
        : 'Какой у вас игровой ник? Ответьте на это сообщение точным ником.',
      { reply_markup: keyboard },
    );

    await playerProfiles.rememberAiReview(ctx.from.id, pending.id, sent.message_id);

    return 'handled';
  } catch (error) {
    if (error instanceof DraftInputError) {
      throw error;
    }

    logger.warn('Private profile AI request rejected or failed', {
      error,
      operation: 'ai_profile',
      updateId: ctx.update.update_id,
    });
    await ctx.reply(
      error instanceof AiError && error.code === 'ai_rate_limited'
        ? 'Слишком много запросов подряд — подождите пару секунд и повторите или используйте /profile.'
        : error instanceof AiError && error.code === 'ai_quota'
          ? 'Лимит ИИ исчерпан. Используйте /profile.'
          : 'Не удалось разобрать запрос к профилю. Используйте /profile или уточните игровой ник.',
    );

    return 'handled';
  } finally {
    if (progressId !== undefined) {
      try {
        await ctx.api.deleteMessage(ctx.chat.id, progressId);
      } catch (error) {
        logger.warn('Profile AI processing message could not be removed', {
          error,
          operation: 'ai_profile_progress',
        });
      }
    }
  }
}
