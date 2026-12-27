import { randomUUID } from 'node:crypto';
import { InlineKeyboard } from 'grammy';
import type { BotContext } from '../../../types/index';
import { DraftInputError, text } from '../../../utils/input';
import { logger } from '../../../utils/logger';
import { adminSessions } from '../../administration/adminSessions';
import type { AdminForm, AdminSession } from '../../administration/adminSessionService';
import { actor, button, panel, useSession } from '../../administration/menu/context';
import { chatTopic } from '../organisation';
import { organisations } from '../organisations';
import { purposes, type Purpose } from '../organisationService';
import { checkTelegramBinding } from '../telegramBinding';

export const PURPOSE_LABELS: Record<Purpose, string> = {
  registrations: 'Регистрация',
  announcements: 'Анонсы',
  admin: 'Админ',
  notifications: 'Уведомления',
};

export function formatPurposes(selected: readonly Purpose[]): string {
  return selected.map((purpose) => PURPOSE_LABELS[purpose] ?? purpose).join(', ') || 'не выбраны';
}

export function formatPrivacyBadge(isPrivate: boolean, verbose = false): string {
  if (verbose) {
    return isPrivate
      ? '🔒 Закрытая группа (без публичного @username)'
      : '🌐 Публичная группа (с публичным @username)';
  }

  return isPrivate ? '🔒 Закрытая группа' : '🌐 Публичная группа';
}

interface BindWizardValues {
  chatId: number;
  topicId: number;
  title: string;
  isPrivate: boolean;
  name: string;
  purposes: Purpose[];
}

function readBindValues(values: Record<string, unknown>): BindWizardValues {
  const rawPurposes = Array.isArray(values.purposes)
    ? values.purposes.filter((item): item is Purpose => purposes.includes(item as Purpose))
    : [];

  return {
    chatId: Number(values.chatId),
    topicId: Number(values.topicId ?? 0),
    title: typeof values.title === 'string' && values.title ? values.title : 'Чат',
    isPrivate: Boolean(values.isPrivate),
    name: typeof values.name === 'string' ? values.name : '',
    purposes: rawPurposes,
  };
}

export function renderBindWizardCard(
  session: AdminSession,
  values: BindWizardValues,
  orgName?: string,
  notice = '',
): { text: string; keyboard: InlineKeyboard } {
  const keyboard = new InlineKeyboard();

  for (const purpose of purposes) {
    const selected = values.purposes.includes(purpose);
    const locked = purpose === 'notifications' && !values.isPrivate;
    const prefix = locked ? '🔒 ' : selected ? '✅ ' : '⬜ ';

    keyboard.text(`${prefix}${PURPOSE_LABELS[purpose]}`, button(session, `bt:${purpose}`)).row();
  }

  keyboard
    .text('✏️ Изменить название', button(session, 'field:name'))
    .row()
    .text('✅ Сохранить', button(session, 'confirm'))
    .text('✖ Отмена', button(session, 'cancel'));

  const lines = [
    notice,
    orgName ? `💬 Подключение чата · ${orgName}` : '💬 Подключение чата или темы',
    `Чат: ${values.title}${values.topicId ? ' · тема' : ''}`,
    `Тип группы в Telegram: ${formatPrivacyBadge(values.isPrivate, true)}`,
    `Название: ${values.name || 'не задано'}`,
    `Роли: ${formatPurposes(values.purposes)}`,
    !values.isPrivate
      ? 'Примечание: роль «Уведомления» доступна только для закрытых групп (без публичного @username).'
      : '',
    'Выберите нужные роли кнопками ниже и нажмите «Сохранить».',
  ].filter(Boolean);

  return { text: lines.join('\n\n'), keyboard };
}

export async function showBindWizard(
  ctx: BotContext,
  session: AdminSession,
  notice = '',
): Promise<void> {
  const form = session.form;

  if (!form || form.kind !== 'bind_wizard') {
    throw new DraftInputError('Мастер подключения недоступен.');
  }

  const values = readBindValues(form.values);
  const view = renderBindWizardCard(session, values, undefined, notice);

  await panel(ctx, view.text, view.keyboard);
}

export async function toggleBindPurpose(
  ctx: BotContext,
  session: AdminSession,
  rawPurpose?: string,
): Promise<void> {
  const form = session.form;

  if (!form || form.kind !== 'bind_wizard') {
    throw new DraftInputError('Мастер подключения недоступен.');
  }

  const purpose = purposes.find((item) => item === rawPurpose);

  if (!purpose) {
    throw new DraftInputError('Некорректная роль чата.');
  }

  const values = readBindValues(form.values);

  if (purpose === 'notifications' && !values.isPrivate) {
    await showBindWizard(
      ctx,
      session,
      '⚠️ Роль «Уведомления» требует закрытую группу без публичного @username.',
    );

    return;
  }

  const nextPurposes = values.purposes.includes(purpose)
    ? values.purposes.filter((item) => item !== purpose)
    : [...values.purposes, purpose];

  const updated = await adminSessions.change(session, {
    form: {
      ...form,
      values: { ...form.values, purposes: nextPurposes },
      dirty: true,
    },
  });

  useSession(ctx, updated);
  await showBindWizard(ctx, updated);
}

export async function confirmBindWizard(
  ctx: BotContext,
  session: AdminSession,
  form: AdminForm,
): Promise<AdminSession> {
  const user = actor(session);
  const values = readBindValues(form.values);

  if (!values.purposes.length) {
    throw new DraftInputError('Выберите хотя бы одну роль для чата.');
  }

  const label = text(values.name, 'название', 100);

  await checkTelegramBinding(
    ctx.api,
    user.actorId,
    ctx.me.id,
    { chatId: values.chatId, topicId: values.topicId, title: values.title },
    values.isPrivate,
  );

  await organisations.bind(
    user.actorId,
    user.organisationId,
    values.chatId,
    values.topicId,
    label,
    values.purposes,
    values.isPrivate,
  );
  await organisations.recordChatTitle(values.chatId, values.topicId, values.title);

  const cleared = await adminSessions.change(session, { form: null });

  ctx.resultNotice = '✅ Чат подключён';

  return cleared;
}

export async function bindCommand(ctx: BotContext): Promise<void> {
  const topicId = chatTopic(ctx);

  const reply = (value: string) => ctx.reply(value, { message_thread_id: topicId || undefined });

  if (!ctx.from || !ctx.chat) {
    return;
  }

  if (ctx.chat.type === 'private') {
    await reply(
      'Команду /bind нужно отправить прямо в той группе или теме, которую вы хотите подключить к клубу.\n\nСначала добавьте бота администратором в группу, затем выполните /bind там.',
    );

    return;
  }

  const actorId = ctx.from.id;

  try {
    const orgList = await organisations.list(actorId);

    if (!orgList.length) {
      await reply('У вас нет прав администратора клуба.');

      return;
    }

    const title = 'title' in ctx.chat && ctx.chat.title ? ctx.chat.title : 'Чат';
    const target = { chatId: ctx.chat.id, topicId, title };

    const chat = await ctx.api.getChat(ctx.chat.id);

    if (chat.id !== ctx.chat.id || chat.type === 'channel') {
      throw new DraftInputError('Подключать можно только группы и темы.');
    }

    const isPublic =
      chat.type !== 'private' &&
      (('username' in chat && !!chat.username) ||
        ('active_usernames' in chat && !!chat.active_usernames?.length));
    const isPrivate = !isPublic;

    await checkTelegramBinding(ctx.api, actorId, ctx.me.id, target, isPrivate);

    const dmSession = await adminSessions.load(actorId, actorId);

    const selectedOrg = orgList.find((org) => org.id === dmSession.organisation_id) ?? orgList[0];

    const existing = await organisations.resolve(ctx.chat.id, topicId);

    if (existing && existing.organisation_id !== selectedOrg.id) {
      const ownsExisting = orgList.some((org) => org.id === existing.organisation_id);

      throw new DraftInputError(
        ownsExisting
          ? `Этот чат или тема уже подключены к другому вашему клубу. В личном чате сейчас выбран «${selectedOrg.name}» — смените клуб через /menu и повторите /bind.`
          : 'Этот чат или тема уже подключены к другому клубу.',
      );
    }

    const initialValues: BindWizardValues = {
      chatId: ctx.chat.id,
      topicId,
      title,
      isPrivate,
      name: existing ? existing.name : (topicId ? 'Тема' : title).slice(0, 100),
      purposes: existing ? existing.purposes : ['registrations'],
    };

    const updated = await adminSessions.change(dmSession, {
      organisationId: selectedOrg.id,
      form: {
        id: randomUUID(),
        kind: 'bind_wizard',
        field: null,
        values: { ...initialValues },
        returnTo: 'chats',
        dirty: true,
      },
      newForm: true,
    });

    const syncNotice =
      existing && existing.is_private !== isPrivate
        ? `ℹ️ В настройках клуба ранее был указан статус «${formatPrivacyBadge(existing.is_private)}», но в Telegram сейчас «${formatPrivacyBadge(isPrivate)}». Нажмите «Сохранить», чтобы обновить статус.`
        : '';

    const view = renderBindWizardCard(updated, initialValues, selectedOrg.name, syncNotice);

    try {
      const sent = await ctx.api.sendMessage(actorId, view.text, {
        reply_markup: view.keyboard,
        link_preview_options: { is_disabled: true },
      });

      await adminSessions.rememberPanel(updated, sent.message_id);
      await reply('Настройка подключения отправлена вам в личный чат с ботом.');
    } catch (dmError) {
      logger.warn('Could not send /bind wizard to private chat', {
        error: dmError,
        operation: 'bind_wizard_dm',
        userId: actorId,
      });

      await adminSessions.change(updated, { form: null }).catch(() => {});
      await reply(
        'Не удалось отправить карточку в личный чат. Откройте диалог с ботом, нажмите /start и повторите /bind в этой группе.',
      );
    }
  } catch (error) {
    logger.warn('Interactive /bind command rejected or failed', {
      error,
      operation: 'bind_wizard',
      updateId: ctx.update.update_id,
      userId: actorId,
    });
    await reply(
      error instanceof DraftInputError
        ? error.message
        : 'Не удалось начать подключение. Проверьте, что вы и бот являетесь администраторами чата, и повторите /bind.',
    );
  }
}
