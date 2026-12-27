import { InlineKeyboard } from 'grammy';
import type { BotContext } from '../../../types/index';
import type { AdminSession, AdminForm } from '../../administration/adminSessionService';
import { adminSessions } from '../../administration/adminSessions';
import { DraftInputError } from '../../../utils/input';
import { actor, button, panel, useSession } from '../../administration/menu/context';
import { text } from '../../../utils/input';
import { organisations } from '../organisations';
import { checkTelegramBinding } from '../telegramBinding';
import { menuMessage } from '../../../utils/menuMessage';
import {
  showAdminAddPicker,
  showAdminRemovePicker,
  showAdmins,
} from '../../administration/menu/screens';
import { startForm } from '../../administration/menu/forms';
import { formatPrivacyBadge, formatPurposes, toggleBindPurpose } from './bindWizard';

export async function showChats(ctx: BotContext, session: AdminSession): Promise<void> {
  const user = actor(session);
  const destinations = await organisations.destinations(user.actorId, user.organisationId);
  const keyboard = new InlineKeyboard();
  const lines: string[] = [];

  for (const dest of destinations) {
    const label = dest.chat_title ? `${dest.chat_title} — ${dest.name}` : dest.name;
    const topicPart = dest.topic_id ? ' · тема' : '';

    lines.push(
      `• ${label}${topicPart}\n  ${formatPrivacyBadge(dest.is_private)} · ${formatPurposes(dest.purposes)}`,
    );
    keyboard.text(label.slice(0, 60), button(session, `chatview:${dest.id}`)).row();
  }

  keyboard
    .text('➕ Подключить чат или тему', button(session, 'connect'))
    .row()
    .text('← Назад', button(session, 'settings'));

  await panel(
    ctx,
    `💬 Чаты и темы\n\n${lines.length ? lines.join('\n\n') : 'Пока нет подключённых чатов или тем.'}`,
    keyboard,
  );
}

export async function showChatDetail(
  ctx: BotContext,
  session: AdminSession,
  destinationId: number,
): Promise<void> {
  const user = actor(session);
  const destinations = await organisations.destinations(user.actorId, user.organisationId);
  const dest = destinations.find((row) => row.id === destinationId);

  if (!dest) {
    throw new DraftInputError('Чат или тема не найдены.');
  }

  const label = dest.chat_title ? `${dest.chat_title} — ${dest.name}` : dest.name;

  await panel(
    ctx,
    `💬 ${label}${dest.topic_id ? ' · тема' : ''}\n\nТип группы в Telegram: ${formatPrivacyBadge(dest.is_private, true)}\nРоли: ${formatPurposes(dest.purposes)}`,
    new InlineKeyboard()
      .text('🗑 Отвязать', button(session, `chatdel:${dest.id}`))
      .row()
      .text('← Назад', button(session, 'chats')),
  );
}

export async function organisationMenuAction(
  ctx: BotContext,
  session: AdminSession,
  action: string,
  value?: string,
): Promise<void> {
  switch (action) {
    case 'neworg': {
      if (!(await organisations.isAppAdmin(Number(session.actor_id)))) {
        throw new DraftInputError('Нет доступа.');
      }

      await startForm(ctx, session, 'org_create', { adminId: Number(session.actor_id) });

      return;
    }

    case 'admins': {
      await showAdmins(ctx, session);

      return;
    }

    case 'admadd': {
      await showAdminAddPicker(ctx, session, Number(value) || 0);

      return;
    }

    case 'admrem': {
      await showAdminRemovePicker(ctx, session, Number(value) || 0);

      return;
    }

    case 'externaladmin': {
      await startForm(ctx, session, 'admin_add', {}, 'userId');

      return;
    }

    case 'askadd': {
      const people = await adminSessions.people(actor(session));

      if (!people.some((row) => row.user_id === value)) {
        throw new DraftInputError('Пользователь недоступен.');
      }

      const next = await adminSessions.change(session, {
        form: {
          kind: 'admin_add',
          field: null,
          values: { userId: Number(value) },
          returnTo: 'admins',
          dirty: true,
        },
        newForm: true,
      });

      useSession(ctx, next);
      await previewOrganisationForm(ctx, next, next.form!);

      return;
    }

    case 'askremove': {
      const user = actor(session);

      if (Number(value) === user.actorId) {
        throw new DraftInputError('Вы не можете удалить сами себя из списка администраторов.');
      }

      if (!(await organisations.admins(user.actorId, user.organisationId)).includes(value || '')) {
        throw new DraftInputError('Администратор недоступен.');
      }

      const name =
        (await adminSessions.people(user)).find((row) => row.user_id === value)?.display_name ||
        `Участник (ID ${value})`;

      await panel(
        ctx,
        `Удалить администратора ${name}?`,
        new InlineKeyboard()
          .text('🗑 Удалить', button(session, `remove:${value}`))
          .text('← Назад', button(session, 'admins')),
      );

      return;
    }

    case 'remove': {
      const user = actor(session);

      if (Number(value) === user.actorId) {
        throw new DraftInputError('Вы не можете удалить сами себя из списка администраторов.');
      }

      await organisations.setAdmin(user.actorId, user.organisationId, Number(value), false);
      ctx.resultNotice = '✅ Администратор удалён';
      await showAdmins(ctx, session);

      return;
    }

    case 'chats': {
      await showChats(ctx, session);

      return;
    }

    case 'chatview': {
      await showChatDetail(ctx, session, Number(value));

      return;
    }

    case 'chatdel': {
      const user = actor(session);
      const destinations = await organisations.destinations(user.actorId, user.organisationId);
      const dest = destinations.find((row) => row.id === Number(value));

      if (!dest) {
        throw new DraftInputError('Чат или тема не найдены.');
      }

      const label = dest.chat_title ? `${dest.chat_title} — ${dest.name}` : dest.name;

      await panel(
        ctx,
        `Отвязать «${label}» от клуба?`,
        new InlineKeyboard()
          .text('🗑 Отвязать', button(session, `chatdelok:${dest.id}`))
          .text('← Назад', button(session, `chatview:${dest.id}`)),
      );

      return;
    }

    case 'chatdelok': {
      const user = actor(session);

      await organisations.unbind(user.actorId, user.organisationId, Number(value));
      ctx.resultNotice = '✅ Чат отвязан';
      await showChats(ctx, session);

      return;
    }

    case 'bt': {
      await toggleBindPurpose(ctx, session, value);

      return;
    }

    case 'connect': {
      await panel(
        ctx,
        '➕ Как подключить чат или тему\n\n1. Добавьте бота администратором в нужную группу (с правом удаления сообщений; для тем также нужно право «Управление темами»).\n2. Отправьте команду /bind прямо в этой группе или теме — бот пришлёт вам в личный чат карточку с выбором ролей и названия.',
        new InlineKeyboard().text('← Назад', button(session, 'chats')),
      );

      return;
    }

    default:
      throw new DraftInputError('Некорректное действие.');
  }
}

export async function confirmSetupReview(
  ctx: BotContext,
  session: AdminSession,
  review: NonNullable<AdminForm['setupReview']>,
): Promise<void> {
  const user = actor(session);

  if (review.kind === 'bind') {
    await checkTelegramBinding(ctx.api, user.actorId, ctx.me.id, review.target, review.isPrivate);
  }

  // Removing this actor/source can revoke menu access. Consume the review first.
  session = await adminSessions.change(session, { form: null });
  useSession(ctx, session);

  if (review.kind === 'admin') {
    await organisations.setAdmin(
      user.actorId,
      user.organisationId,
      review.userId,
      review.enabled,
      review.revision,
    );
  } else if (review.kind === 'bind') {
    await organisations.bind(
      user.actorId,
      user.organisationId,
      review.target.chatId,
      review.target.topicId,
      review.name,
      review.purposes,
      review.isPrivate,
      review.revision,
    );
    await organisations.recordChatTitle(
      review.target.chatId,
      review.target.topicId,
      review.target.title,
    );
  } else {
    await organisations.unbind(
      user.actorId,
      user.organisationId,
      review.destinationId,
      review.revision,
    );
  }

  await menuMessage(
    ctx,
    '✅ Сохранено',
    new InlineKeyboard().text('← Назад', button(session, 'home')),
  );

  return;
}

export async function confirmOrganisationForm(
  session: AdminSession,
  form: AdminForm,
): Promise<AdminSession> {
  if (form.kind === 'org_create') {
    if (!form.id) {
      throw new DraftInputError('Форма недоступна. Начните создание заново.');
    }

    const id = await organisations.create(
      Number(session.actor_id),
      text(form.values.name, 'название', 100),
      Number(form.values.adminId),
      form.id,
    );

    session = await adminSessions.change(session, { organisationId: id, form: null });

    return session;
  }

  const user = actor(session);

  await organisations.setAdmin(user.actorId, user.organisationId, Number(form.values.userId), true);
  session = await adminSessions.change(session, { form: null });

  return session;
}

export async function previewOrganisationForm(
  ctx: BotContext,
  session: AdminSession,
  form: AdminForm,
): Promise<void> {
  const userId = Number(form.kind === 'admin_add' ? form.values.userId : form.values.adminId);

  const known =
    session.organisation_id === null
      ? undefined
      : (await adminSessions.people(actor(session))).find(
          (person) => Number(person.user_id) === userId,
        );

  const labelName = known
    ? `${known.display_name}${known.username ? ` (@${known.username})` : ''}`
    : userId === ctx.from?.id
      ? `${ctx.from.first_name} ${ctx.from.last_name || ''}`.trim()
      : `Telegram ID ${userId}`;

  const label =
    form.kind === 'admin_add'
      ? `Добавить администратора: ${labelName}?`
      : `Создать клуб: ${text(form.values.name, 'название', 100)}\nПервый администратор: ${labelName}`;

  session = await adminSessions.change(session, { form: { ...form, reviewed: true } });
  useSession(ctx, session);
  await panel(
    ctx,
    label,
    new InlineKeyboard()
      .text('✅ Сохранить', button(session, 'confirm'))
      .text('← Назад', button(session, 'back')),
  );

  return;
}
