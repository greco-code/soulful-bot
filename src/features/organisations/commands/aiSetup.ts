import { DraftInputError } from '../../../utils/input';
import { randomUUID } from 'node:crypto';
import { InlineKeyboard } from 'grammy';
import type { BotContext } from '../../../types/index';
import { AiError, type EventIntent } from '../../../ai/eventIntent';
import type { AdminSession, AdminSessionService } from '../../administration/adminSessionService';
import type { EventDraftService } from '../../events/eventDraftService';
import type { SetupReview, BindingTarget } from '../setupReview';

import { organisations } from '../organisations';
import { adminSessions } from '../../administration/adminSessions';
import { checkTelegramBinding } from '../telegramBinding';
import { chatTopic } from '../organisation';
import { actor, button, useSession, panel } from '../../administration/menu/context';
import { showForm } from '../../administration/menu/forms';
import { menuMessage } from '../../../utils/menuMessage';

export type SetupPerson = Awaited<ReturnType<AdminSessionService['people']>>[number];

export interface SetupContext {
  organisations: { id: number; name: string }[];
  appAdmin: boolean;
  people: SetupPerson[];
}

type Configuration = Awaited<ReturnType<EventDraftService['configuration']>>;

const actions = [
  'list_organisations',
  'select_organisation',
  'create_organisation',
  'list_admins',
  'add_org_admin',
  'remove_org_admin',
  'list_destinations',
  'bind_destination',
  'unbind_destination',
];

const purposeNames = {
  registrations: 'Регистрация',
  announcements: 'Анонсы',
  admin: 'Администрирование',
  notifications: 'Уведомления',
};

async function ask(
  ctx: BotContext,
  session: AdminSession,
  request: string,
  text: string,
): Promise<void> {
  const current = await adminSessions.change(session, {
    newForm: !session.form,
    form: {
      kind: 'defaults',
      field: null,
      values: {},
      ai: {
        request,
        ...(session.form?.ai?.connectTarget
          ? { connectTarget: session.form.ai.connectTarget }
          : {}),
      },
    },
  });

  useSession(ctx, current);

  const ids = await menuMessage(
    ctx,
    `${text}\n\nОтветьте на это сообщение.`,
    new InlineKeyboard().text('Отмена', button(current, 'cancel')),
  );

  await adminSessions.rememberAiMessage(current, ids[ids.length - 1]);
}

export function setupPerson(
  intent: EventIntent,
  context: SetupContext,
  actorId: number,
  request: string,
): { id: number; name: string } | null {
  const input = intent.setup;

  if (input?.userRef && input.userId) {
    throw new AiError('ai_invalid_response');
  }

  if (input?.userRef === 'self') {
    return { id: actorId, name: 'Вы' };
  }

  if (input?.userRef) {
    const person = context.people.slice(0, 50)[Number(input.userRef.slice(1)) - 1];

    if (!person) {
      throw new DraftInputError('Человек не найден. Уточните имя или Telegram username.');
    }

    return {
      id: Number(person.user_id),
      name: `${person.display_name}${person.username ? ` (@${person.username})` : ''}`,
    };
  }

  if (input?.userId) {
    if (
      !Number.isSafeInteger(Number(input.userId)) ||
      !new RegExp(`(^|\\D)${input.userId}(\\D|$)`).test(request)
    ) {
      throw new DraftInputError(
        'Telegram ID должен быть указан явно. Неизвестный username нельзя угадать.',
      );
    }

    const known = context.people.find((person) => person.user_id === input.userId);

    return {
      id: Number(input.userId),
      name: known
        ? `${known.display_name}${known.username ? ` (@${known.username})` : ''}`
        : `Telegram ID ${input.userId}`,
    };
  }

  return null;
}

export async function handleAiSetup(
  ctx: BotContext,
  session: AdminSession,
  intent: EventIntent,
  config: Configuration | undefined,
  context: SetupContext,
  request: string,
): Promise<boolean> {
  if (!actions.includes(intent.action) && !(intent.action === 'clarify' && intent.setup)) {
    return false;
  }

  if (
    intent.eventRef ||
    intent.venueRef ||
    intent.date ||
    intent.endDate ||
    intent.startTime ||
    intent.endTime ||
    intent.settingsPatch ||
    intent.venuePatch ||
    intent.notificationPatch ||
    intent.pinPatch ||
    intent.discovery ||
    intent.deliveryScope
  ) {
    throw new AiError('ai_invalid_response');
  }

  if (session.form?.ai?.connectTarget && intent.action !== 'bind_destination') {
    throw new DraftInputError('Сначала завершите или отмените подключение чата.');
  }

  const input = intent.setup ?? {};

  if (intent.action === 'clarify') {
    await ask(
      ctx,
      session,
      request,
      'Уточните организацию, известного человека или сохранённый чат/тему и нужное действие. Для нового подключения укажите название, назначения и приватность.',
    );

    return true;
  }

  const privateAction = [
    'list_organisations',
    'select_organisation',
    'create_organisation',
  ].includes(intent.action);

  if (privateAction && ctx.chat?.type !== 'private') {
    throw new DraftInputError('Организации выбирайте и создавайте в личном чате с ботом.');
  }

  if (intent.action === 'list_organisations') {
    const current = await adminSessions.change(session, {});

    useSession(ctx, current);
    await menuMessage(
      ctx,
      `Доступные организации:\n\n${context.organisations.map((org) => org.name).join('\n') || 'Организаций пока нет.'}\n\nЧтобы выбрать, напишите «Выбери организацию Название».`,
      new InlineKeyboard().text('Меню', button(current, 'home')),
    );

    return true;
  }

  if (intent.action === 'select_organisation') {
    const selected = input.organisationRef
      ? context.organisations.slice(0, 40)[Number(input.organisationRef.slice(1)) - 1]
      : undefined;

    if (!selected) {
      await ask(
        ctx,
        session,
        request,
        `Какую организацию выбрать? ${context.organisations.map((org) => org.name).join(', ') || 'доступных организаций нет'}.`,
      );

      return true;
    }

    const current = await adminSessions.change(session, {
      organisationId: selected.id,
      form: null,
    });

    useSession(ctx, current);
    await ctx.reply(`Выбрана организация: ${selected.name}.`);

    return true;
  }

  if (input.organisationRef) {
    throw new DraftInputError(
      'Сначала выберите организацию в личном чате. Запрос не меняет организацию неявно.',
    );
  }

  if (intent.action === 'create_organisation') {
    if (!context.appAdmin) {
      throw new DraftInputError('Создавать организации может только администратор приложения.');
    }

    const person = setupPerson(intent, context, Number(session.actor_id), request);

    if (!input.name || !person) {
      await ask(
        ctx,
        session,
        request,
        !input.name
          ? 'Укажите точное название новой организации.'
          : 'Кого назначить первым администратором? Укажите известного человека, «меня» или явный Telegram ID.',
      );

      return true;
    }

    if (!request.includes(input.name)) {
      throw new DraftInputError('Название организации нужно указать точно.');
    }

    const current = await adminSessions.change(session, {
      newForm: !session.form,
      form: {
        kind: 'org_create',
        field: null,
        values: { name: input.name, adminId: person.id },
        id: randomUUID(),
        reviewed: true,
        returnTo: 'orgs',
        ai: { request },
      },
    });

    useSession(ctx, current);
    await panel(
      ctx,
      `Создать организацию: ${input.name}\n\nПервый администратор: ${person.name}\n\nОтветьте на этот предпросмотр «да» или «нет».`,
      new InlineKeyboard()
        .text('Подтвердить', button(current, 'confirm'))
        .text('Отмена', button(current, 'cancel')),
    );

    if (current.panel_message_id) {
      await adminSessions.rememberAiMessage(current, current.panel_message_id);
    }

    return true;
  }

  if (!config || session.organisation_id === null) {
    throw new DraftInputError('Сначала выберите организацию в личном чате с ботом.');
  }

  const owner = actor(session);
  let review: SetupReview;

  if (intent.action === 'list_admins') {
    const ids = await organisations.admins(owner.actorId, owner.organisationId);
    const known = await adminSessions.people(owner);

    const names = ids.map((id) => {
      const person = known.find((person) => person.user_id === id);

      return person
        ? `${person.display_name}${person.username ? ` (@${person.username})` : ''}`
        : `Telegram ID ${id}`;
    });
    const current = await adminSessions.change(session, {});

    useSession(ctx, current);
    await menuMessage(
      ctx,
      `Администраторы организации:\n\n${names.join('\n') || 'Администраторов нет.'}`,
      new InlineKeyboard().text('Меню', button(current, 'home')),
    );

    return true;
  }

  if (intent.action === 'list_destinations') {
    const current = await adminSessions.change(session, {});

    useSession(ctx, current);
    await menuMessage(
      ctx,
      `Чаты и темы:\n\n${config.destinations.map((d) => `${d.chat_title ? `${d.chat_title} — ` : ''}${d.name}\n${d.purposes.map((purpose) => purposeNames[purpose]).join(', ')}; ${d.is_private ? 'закрытый' : 'публичный'}`).join('\n\n') || 'Назначений нет.'}`,
      new InlineKeyboard().text('Меню', button(current, 'home')),
    );

    return true;
  }

  if (intent.action === 'add_org_admin' || intent.action === 'remove_org_admin') {
    const person = setupPerson(intent, context, owner.actorId, request);

    if (!person) {
      await ask(
        ctx,
        session,
        request,
        'Укажите известного человека/username, ответьте на его сообщение или пришлите явный Telegram ID. Неизвестный username нельзя надёжно сопоставить с человеком.',
      );

      return true;
    }

    const enabled = intent.action === 'add_org_admin';

    review = {
      kind: 'admin',
      userId: person.id,
      enabled,
      revision: config.revision,
      text: `${enabled ? 'Добавить' : 'Удалить'} администратора организации:\n\n${person.name}\n\nПоследнего администратора удалить нельзя. Роль администратора приложения не изменяется.`,
    };
  } else {
    const destination =
      input.destinationRef && input.destinationRef !== 'current'
        ? config.destinations.slice(0, 40)[Number(input.destinationRef.slice(1)) - 1]
        : input.destinationRef === 'current' && !session.form?.ai?.connectTarget
          ? config.destinations.find(
              (d) => d.chat_id === String(ctx.chat?.id) && d.topic_id === chatTopic(ctx),
            )
          : undefined;

    if (intent.action === 'unbind_destination') {
      if (!destination) {
        await ask(
          ctx,
          session,
          request,
          'Какое сохранённое назначение удалить? Укажите точное имя чата/темы.',
        );

        return true;
      }

      review = {
        kind: 'unbind',
        destinationId: destination.id,
        revision: config.revision,
        text: `Удалить назначение:\n\n${destination.chat_title ? `${destination.chat_title} — ` : ''}${destination.name}\n\nНазначение с сохранёнными событиями/публикациями удалить нельзя. Это не удаляет сам Telegram-чат.`,
      };
    } else {
      if (input.destinationRef && input.destinationRef !== 'current' && !destination) {
        throw new DraftInputError('Назначение недоступно. Используйте сохранённое название.');
      }

      const target: BindingTarget | undefined = destination
        ? {
            chatId: Number(destination.chat_id),
            topicId: destination.topic_id,
            title: destination.chat_title || destination.name,
          }
        : input.destinationRef === 'current'
          ? (session.form?.ai?.connectTarget ??
            (ctx.chat
              ? {
                  chatId: ctx.chat.id,
                  topicId: chatTopic(ctx),
                  title:
                    'title' in ctx.chat
                      ? ctx.chat.title || 'Текущий чат'
                      : ctx.from?.first_name || 'Личный чат',
                }
              : undefined))
          : undefined;
      const name = input.name ?? destination?.name;
      const purposes = input.purposes ?? destination?.purposes;
      const isPrivate = input.isPrivate ?? destination?.is_private;

      if (!target || !name || !purposes || isPrivate === undefined) {
        await ask(
          ctx,
          session,
          request,
          !target
            ? 'Какой чат/тему подключить? Укажите сохранённое имя или отправьте запрос в новом чате/теме.'
            : !name
              ? 'Как назвать назначение этого чата/темы?'
              : !purposes
                ? 'Для чего использовать чат/тему: регистрация, анонсы, администрирование или уведомления?'
                : 'Назначение закрытое или публичное? Укажите явно. Уведомления об участниках требуют закрытого чата.',
        );

        return true;
      }

      if (input.name && !request.includes(input.name)) {
        throw new DraftInputError('Название назначения нужно указать точно.');
      }

      if (purposes.includes('notifications') && !isPrivate) {
        throw new DraftInputError('Уведомления об участниках требуют закрытого назначения.');
      }

      await checkTelegramBinding(ctx.api, owner.actorId, ctx.me.id, target, isPrivate);

      review = {
        kind: 'bind',
        target,
        name,
        purposes,
        isPrivate,
        revision: config.revision,
        text: `Подключить/обновить назначение:\n\n${target.title}${target.topicId ? ' · тема исходного сообщения' : ''}\nНазвание: ${name}\nНазначения: ${purposes.map((purpose) => purposeNames[purpose]).join(', ')}\nПриватность: ${isPrivate ? 'закрытое' : 'публичное'}\n\nПрава пользователя/бота и приватность проверяются снова при подтверждении.`,
      };
    }
  }

  const current = await adminSessions.change(session, {
    newForm: !session.form,
    form: {
      kind: 'defaults',
      field: null,
      values: {},
      reviewed: true,
      setupReview: review,
      returnTo: 'settings',
      ai: {
        request,
        ...(session.form?.ai?.connectTarget
          ? { connectTarget: session.form.ai.connectTarget }
          : {}),
      },
    },
  });

  useSession(ctx, current);
  await showForm(ctx, current);

  return true;
}
