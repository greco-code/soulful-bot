import { InlineKeyboard } from 'grammy';
import type { BotContext } from '../../../types/index';
import type { AdminSession, AdminForm } from '../adminSessionService';
import type { Preview } from '../../events/eventDraftTypes';
import { adminSessions } from '../adminSessions';
import { eventDiscovery } from '../../events/eventDiscovery';
import { DraftInputError } from '../../../utils/input';
import { actor, button, useSession } from '../menu/context';
import { confirm, dispatch } from '../menu/actions';
import { menuMessage } from '../../../utils/menuMessage';
import { isDraftRefinement, isStandaloneCommand } from '../../events/nlEventParser';

const yes = /^(да|yes|confirm|подтверждаю|опубликовать|сохранить)[.!]?$/i;
const no = /^(нет|no|cancel|отмена)[.!]?$/i;

export async function ask(
  ctx: BotContext,
  session: AdminSession,
  kind: AdminForm['kind'],
  request: string,
  question: string,
  referenceTime?: string,
): Promise<void> {
  const current = await adminSessions.change(session, {
    newForm: !session.form,
    form: { kind, field: null, values: {}, ai: { request, referenceTime } },
  });

  useSession(ctx, current);

  const ids = await menuMessage(
    ctx,
    `${question}\n\n${ctx.chat?.type === 'private' ? 'Пришлите недостающие данные.' : 'Ответьте на это сообщение.'}`,
    new InlineKeyboard().text('Отмена', button(current, 'cancel')),
  );

  await adminSessions.rememberAiMessage(current, ids[ids.length - 1]);
}

export async function review(
  ctx: BotContext,
  session: AdminSession,
  kind: 'event' | 'edit' | 'venue' | 'defaults',
  values: Record<string, unknown>,
  preview: Preview,
  request: string,
  referenceTime?: string,
  autoRegister?: { guests?: number },
): Promise<void> {
  const current = await adminSessions.change(session, {
    newForm: !session.form,
    form: {
      kind,
      field: null,
      values,
      draftId: preview.id,
      returnTo:
        kind === 'edit'
          ? 'event'
          : kind === 'venue'
            ? 'venues'
            : kind === 'defaults'
              ? 'settings'
              : 'home',
      ...(kind === 'event' && autoRegister ? { autoRegister } : {}),
      ai: { request, ...(referenceTime ? { referenceTime } : {}) },
    },
  });

  useSession(ctx, current);

  const autoRegisterNote =
    kind === 'event' && autoRegister
      ? `\n\n👤 После публикации вы будете автоматически записаны${
          autoRegister.guests
            ? ` (+${autoRegister.guests} ${
                autoRegister.guests === 1 ? 'гость' : autoRegister.guests <= 4 ? 'гостя' : 'гостей'
              })`
            : ''
        }.`
      : '';

  const ids = await menuMessage(
    ctx,
    `${preview.text}${autoRegisterNote}\n\n${kind === 'event' ? 'Опубликовать событие?' : 'Сохранить изменения?'}`,
    new InlineKeyboard()
      .text(kind === 'event' ? 'Опубликовать' : 'Сохранить', button(current, 'confirm'))
      .row()
      .text('Изменить', button(current, 'back'))
      .text('Отмена', button(current, 'cancel')),
  );

  await adminSessions.rememberAiMessage(current, ids[ids.length - 1]);
  await eventDiscovery.saveCard(actor(current), ids[ids.length - 1], null, preview.id);
}

export async function confirmConversation(
  ctx: BotContext,
  session: AdminSession,
  input: string,
  responding: boolean,
  scoped: boolean,
): Promise<boolean> {
  if (yes.test(input) || no.test(input)) {
    if (!responding) {
      throw new DraftInputError('Ответьте на текущий предпросмотр или вопрос бота.');
    }

    if (
      yes.test(input) &&
      !session.form?.draftId &&
      !session.form?.deliveryReview &&
      !session.form?.setupReview &&
      !(session.form?.kind === 'org_create' && session.form.reviewed)
    ) {
      throw new DraftInputError('Сначала уточните данные. Изменения требуют предпросмотра.');
    }

    if (!scoped && session.form?.kind !== 'org_create') {
      throw new DraftInputError('Нет доступа к организации этого предпросмотра.');
    }

    const claimed = await adminSessions.change(session, {});

    useSession(ctx, claimed);

    if (no.test(input)) {
      await dispatch(ctx, claimed, 'cancel');
    } else {
      await confirm(ctx, claimed);
    }

    return true;
  }

  return false;
}

export function continuationRequest(
  session: AdminSession,
  input: string,
  responding: boolean,
  privateChat: boolean,
  replyingToBotEvent = false,
): { request: string; referenceTime: string; refiningDraft: boolean } {
  const pending = Boolean(
    session.form?.ai &&
    !session.form.draftId &&
    !session.form.deliveryReview &&
    !session.form.setupReview &&
    !session.form.reviewed,
  );

  const refiningDraft = isDraftRefinement(
    input,
    session.form,
    responding,
    privateChat,
    replyingToBotEvent,
  );

  const explicitNew = !responding && isStandaloneCommand(input);

  const continuing = refiningDraft || (!explicitNew && (responding || (privateChat && pending)));

  const referenceTime =
    continuing && session.form?.ai?.referenceTime
      ? session.form.ai.referenceTime
      : new Date().toISOString();
  const request = continuing ? `${session.form!.ai!.request}\nУточнение: ${input}` : input;

  if (request.length > 3000) {
    throw new DraftInputError('Запрос слишком длинный. Начните новый короткий запрос.');
  }

  return { request, referenceTime, refiningDraft };
}
