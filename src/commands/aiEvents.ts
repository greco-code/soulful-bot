import { InlineKeyboard } from 'grammy';
import type { BotContext } from '../types';
import type { AppConfig } from '../config/config';
import { interpretEvent } from '../ai/gemini';
import { AiError } from '../ai/eventIntent';
import type { EventChoices } from '../ai/eventIntent';
import { configurationChange } from '../ai/configuration';
import { eventRequestValues } from '../ai/eventRequest';
import { handleAiDelivery } from './aiDelivery';
import { handleAiQuestions } from './aiQuestions';
import { handleAiSetup, type SetupPerson } from './aiSetup';
import { handleAiAttendance } from './aiAttendance';
import { attendanceReviews } from '../services/attendanceReviews';
import type { AdminSession, AdminForm } from '../services/adminSessionService';
import type { Preview } from '../services/eventDraftService';
import { venueSummary } from '../services/eventPresentation';
import { adminSessions } from '../services/adminSessions';
import { organisations } from '../services/organisations';
import { eventDiscovery } from '../services/eventDiscovery';
import { eventDrafts } from '../services/eventDrafts';
import { DraftInputError, torontoDate } from '../services/eventDraftValues';
import { actor, source, useSession, button } from './adminMenu/context';
import { confirm, dispatch } from './adminMenu/actions';
import { menuMessage } from '../utils/menuMessage';
import { mentionsBot } from '../utils/botMention';
import { logger } from '../utils/logger';

const yes = /^(да|yes|confirm|подтверждаю|опубликовать|сохранить)[.!]?$/i;
const no = /^(нет|no|cancel|отмена)[.!]?$/i;

async function ask(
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

async function review(
  ctx: BotContext,
  session: AdminSession,
  kind: 'event' | 'edit' | 'venue' | 'defaults',
  values: Record<string, unknown>,
  preview: Preview,
  request: string,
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
      ai: { request },
    },
  });

  useSession(ctx, current);

  const ids = await menuMessage(
    ctx,
    `${preview.text}\n\nОтветьте на этот предпросмотр «да», чтобы ${kind === 'event' ? 'опубликовать' : 'сохранить изменения'}, или «нет», чтобы отменить.`,
    new InlineKeyboard()
      .text(kind === 'event' ? 'Опубликовать' : 'Сохранить', button(current, 'confirm'))
      .row()
      .text('Изменить', button(current, 'back'))
      .text('Отмена', button(current, 'cancel')),
  );

  await adminSessions.rememberAiMessage(current, ids[ids.length - 1]);
  await eventDiscovery.saveCard(actor(current), ids[ids.length - 1], null, preview.id);
}

export function aiEvents(config: AppConfig['ai']) {
  return async (ctx: BotContext, next: () => Promise<void>): Promise<void> => {
    const input = ctx.message?.text?.trim();
    let session = ctx.adminSession;
    const reply = ctx.message?.reply_to_message;

    const addressed =
      ctx.chat?.type === 'private' || mentionsBot(ctx) || reply?.from?.id === ctx.me.id;

    if (!input || input.startsWith('/') || input === 'Меню' || !addressed || session?.form?.field) {
      await next();

      return;
    }

    if (!config && !session?.form?.ai) {
      await next();

      return;
    }

    let progressId: number | undefined;

    try {
      const user = source(ctx);

      if (!session) {
        throw new DraftInputError(
          'Сначала откройте личный чат или настроенный чат администраторов.',
        );
      }

      if (
        session.actor_id !== String(user.actorId) ||
        session.chat_id !== String(user.chatId) ||
        (session.topic_id ?? 0) !== user.topicId ||
        (ctx.destination && ctx.destination.organisation_id !== session.organisation_id)
      ) {
        throw new DraftInputError('Нет доступа: нужны права администратора организации.');
      }

      const permitted = ctx.chat?.type === 'private' ? await organisations.list(user.actorId) : [];

      const appAdmin =
        ctx.chat?.type === 'private' && (await organisations.isAppAdmin(user.actorId));

      const scoped =
        session.organisation_id !== null &&
        (await organisations.canManage(user.actorId, session.organisation_id));

      const selectedOrganisationId = session.organisation_id;

      const allowedOrganisations = permitted.filter(
        (org) => scoped || org.id !== selectedOrganisationId,
      );

      if (
        !scoped &&
        (ctx.chat?.type !== 'private' || (!allowedOrganisations.length && !appAdmin))
      ) {
        throw new DraftInputError('Нет доступа: нужны права администратора организации.');
      }

      useSession(ctx, session);
      const owner = scoped ? actor(session) : undefined;

      const responding = Boolean(
        (scoped || session.organisation_id === null) &&
        session.form?.ai &&
        reply?.from?.id === ctx.me.id &&
        reply.message_id === session.form.ai.messageId,
      );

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

        return;
      }

      if (!config) {
        throw new AiError('ai_unavailable');
      }

      if (session.form && !session.form.ai) {
        throw new DraftInputError(
          'Есть незавершённая форма. Продолжите её или отмените через /menu.',
        );
      }

      if (
        ctx.chat?.type !== 'private' &&
        session.form?.ai &&
        reply?.from?.id === ctx.me.id &&
        !responding &&
        !mentionsBot(ctx)
      ) {
        throw new DraftInputError(
          'Вопрос устарел. Ответьте на последний вопрос бота или начните новый запрос с упоминания.',
        );
      }

      const pending =
        session.form?.ai &&
        !session.form.draftId &&
        !session.form.deliveryReview &&
        !session.form.setupReview &&
        !session.form.reviewed;

      const explicitNew =
        /^(?:создай|создать|открой|открыть|create|open|new event|новое событие)\b/i.test(input) ||
        /^(?:создай|создать|открой|открыть)\s/i.test(input);
      const continuing = !explicitNew && (responding || (ctx.chat?.type === 'private' && pending));

      const referenceTime =
        continuing && session.form?.ai?.referenceTime
          ? session.form.ai.referenceTime
          : new Date().toISOString();
      const request = continuing ? `${session.form!.ai!.request}\nУточнение: ${input}` : input;

      if (request.length > 3000) {
        throw new DraftInputError('Запрос слишком длинный. Начните новый короткий запрос.');
      }

      if (!scoped && session.organisation_id !== null && ctx.chat?.type === 'private') {
        session = await adminSessions.change(session, { organisationId: null, form: null });
        useSession(ctx, session);
      }

      try {
        const text = '⏳ Обрабатываю запрос… Пожалуйста, подождите.';

        const progress = await ctx.reply(
          ctx.chat?.type === 'private' ? text : `${ctx.from!.first_name} · ${text}`,
          {
            message_thread_id: user.topicId || undefined,
            disable_notification: true,
          },
        );

        progressId = progress.message_id;
      } catch (error) {
        logger.warn('AI processing message could not be sent; request continues', {
          error,
          operation: 'ai_progress',
          updateId: ctx.update.update_id,
        });
      }

      // Services authorise before loading context. Financial text/rosters are never provider context.
      const configuration = owner ? await eventDrafts.configuration(owner) : undefined;
      const upcoming = owner ? await eventDiscovery.list(owner) : [];
      const past = owner ? await eventDiscovery.list(owner, true) : [];
      const position = session.event_list;

      const searched =
        position && owner
          ? await eventDiscovery.list(owner, position.past, position.page, position.search)
          : [];

      const events = [
        ...new Map(
          [...searched.slice(0, 10), ...upcoming.slice(0, 10), ...past.slice(0, 10)].map(
            (event) => [event.id, event],
          ),
        ).values(),
      ];

      const repliedId =
        reply && owner ? await eventDiscovery.lookup(owner, reply.message_id) : null;

      if (repliedId && owner && !events.some((row) => row.id === repliedId)) {
        events.unshift(await eventDiscovery.event(owner, repliedId));
      }

      const contextId =
        !reply &&
        owner &&
        session.panel_message_id &&
        session.panel_expires_at &&
        session.panel_expires_at.getTime() > Date.now()
          ? ((await eventDiscovery.mapping(owner, session.panel_message_id, true))?.event_id ??
            null)
          : null;

      if (contextId && owner && !events.some((row) => row.id === contextId)) {
        events.unshift(await eventDiscovery.event(owner, contextId));
      }

      const venues = configuration?.venues.slice(0, 40) ?? [];
      const candidates = events.slice(0, 31);

      const needsPeople = /(админ|admin|administrator|созда.*организац|create.*organi)/i.test(
        request,
      );

      const knownPeople: SetupPerson[] =
        owner && needsPeople ? await adminSessions.people(owner) : [];
      const normalizedRequest = request.toLocaleLowerCase('en-CA');

      const people = knownPeople.filter(
        (person) =>
          (person.username &&
            normalizedRequest.includes(`@${person.username.toLocaleLowerCase('en-CA')}`)) ||
          (person.display_name &&
            normalizedRequest.includes(person.display_name.toLocaleLowerCase('en-CA'))) ||
          new RegExp(`(^|\\D)${person.user_id}(\\D|$)`).test(request),
      );

      const forwarded =
        ctx.message?.forward_origin?.type === 'user'
          ? ctx.message.forward_origin.sender_user
          : undefined;
      const person = reply?.from && !reply.from.is_bot ? reply.from : forwarded;

      if (
        needsPeople &&
        person &&
        !person.is_bot &&
        !people.some((row) => row.user_id === String(person.id))
      ) {
        people.unshift({
          user_id: String(person.id),
          display_name: `${person.first_name} ${person.last_name || ''}`.trim(),
          username: person.username || null,
          admin: false,
        });
      }

      const connectTarget = session.form?.ai?.connectTarget;

      const choices: EventChoices = {
        organisations: allowedOrganisations
          .slice(0, 40)
          .map((org, i) => ({ ref: `O${i + 1}`, name: org.name })),
        people: people.slice(0, 50).map((person, i) => ({
          ref: `U${i + 1}`,
          name: person.display_name,
          username: person.username,
          admin: person.admin,
        })),
        currentChat: {
          name:
            connectTarget?.title ??
            (ctx.chat && 'title' in ctx.chat ? ctx.chat.title || 'Текущий чат' : 'Личный чат'),
          topic: connectTarget ? connectTarget.topicId > 0 : user.topicId > 0,
        },
        appAdmin,
        destinations: (configuration?.destinations ?? []).slice(0, 40).map((destination, i) => ({
          ref: `D${i + 1}`,
          name: destination.chat_title
            ? `${destination.chat_title} — ${destination.name}`
            : destination.name,
          purposes: destination.purposes,
          isPrivate: destination.is_private,
        })),
        today: torontoDate(new Date(referenceTime)),
        now: referenceTime,
        venues: venues.map((venue, i) => ({
          ref: `V${i + 1}`,
          name: venue.name,
          aliases: venue.aliases,
        })),
        events: candidates.map((event, i) => ({
          ref: `E${i + 1}`,
          venue: event.venue,
          startsAt: event.starts_at?.toISOString() ?? null,
          endsAt: event.ends_at?.toISOString() ?? null,
        })),
        contextEventRef: contextId
          ? `E${candidates.findIndex((row) => row.id === contextId) + 1}`
          : null,
        repliedEventRef: repliedId
          ? `E${candidates.findIndex((row) => row.id === repliedId) + 1}`
          : null,
      };
      const intent = await interpretEvent(config, request, choices);

      if (
        intent.profilePatch ||
        ['show_profile', 'set_nickname', 'clear_nickname'].includes(intent.action)
      ) {
        throw new DraftInputError('Игровой ник настраивается отдельно в личном чате: /profile.');
      }

      if (intent.action === 'attendance' || (intent.action === 'clarify' && intent.attendance)) {
        if (!owner || !configuration) {
          throw new DraftInputError('Сначала выберите организацию в личном чате.');
        }

        const index = intent.eventRef ? Number(intent.eventRef.slice(1)) - 1 : -1;
        const selected = candidates[index];

        const available = await attendanceReviews.events(
          { ...owner, adminSource: true },
          undefined,
          selected?.id,
        );
        const remapped = selected ? available.findIndex((row) => row.id === selected.id) : -1;

        await handleAiAttendance(
          ctx,
          { ...intent, eventRef: remapped >= 0 ? `E${remapped + 1}` : null },
          request,
          undefined,
          available,
        );

        return;
      }

      if (
        await handleAiSetup(
          ctx,
          session,
          intent,
          configuration,
          { organisations: allowedOrganisations, appAdmin, people },
          request,
        )
      ) {
        return;
      }

      if (!configuration || !owner) {
        throw new DraftInputError(
          'Сначала выберите организацию в личном чате: «Выбери организацию Название».',
        );
      }

      if (connectTarget && intent.action !== 'clarify') {
        throw new DraftInputError('Сначала завершите или отмените подключение чата.');
      }

      if (await handleAiQuestions(ctx, session, intent, candidates, request)) {
        return;
      }

      if (
        await handleAiDelivery(
          ctx,
          session,
          intent.action === 'clarify' && intent.broadcast
            ? { ...intent, action: 'notify_attendees' }
            : intent,
          configuration,
          candidates,
          request,
        )
      ) {
        return;
      }

      if (intent.deliveryScope || intent.notificationPatch || intent.pinPatch || intent.discovery) {
        if (intent.action !== 'clarify') {
          throw new AiError('ai_invalid_response');
        }
      }

      if (intent.action === 'unsupported') {
        await ctx.reply(
          'ИИ умеет управлять событиями, площадками, настройками, уведомлениями, закреплением, администраторами и назначениями чатов. Также может показать состав, выходы, историю и публикации. Для сообщения участникам укажите событие и точный текст в приватном admin-чате. Игровой ник можно изменить в личном чате.',
          { message_thread_id: user.topicId || undefined },
        );

        return;
      }

      if (intent.action === 'show_venues' || intent.action === 'show_defaults') {
        if (
          intent.settingsPatch ||
          intent.venuePatch ||
          intent.venueRef ||
          intent.eventRef ||
          intent.date ||
          intent.endDate ||
          intent.startTime ||
          intent.endTime
        ) {
          throw new AiError('ai_invalid_response');
        }

        const body =
          intent.action === 'show_defaults'
            ? await eventDrafts.settings(owner)
            : `Площадки:\n\n${configuration.venues.map(venueSummary).join('\n\n') || 'Площадок нет.'}`;
        const current = await adminSessions.change(session, {});

        useSession(ctx, current);
        await menuMessage(ctx, body, new InlineKeyboard().text('Меню', button(current, 'home')));

        return;
      }

      if (intent.action === 'save_venue' || intent.action === 'update_defaults') {
        const proposal = configurationChange(intent, configuration, request);

        if (proposal.question) {
          await ask(ctx, session, proposal.kind, request, proposal.question);

          return;
        }

        const preview =
          proposal.kind === 'venue'
            ? await eventDrafts.prepare(
                owner,
                proposal.kind,
                proposal.values,
                configuration.revision,
              )
            : await eventDrafts.prepare(owner, proposal.kind, proposal.values);

        await review(ctx, session, proposal.kind, proposal.values, preview, request);

        return;
      }

      if (intent.action !== 'clarify' && (intent.settingsPatch || intent.venuePatch)) {
        throw new AiError('ai_invalid_response');
      }

      const venue = intent.venueRef ? venues[Number(intent.venueRef.slice(1)) - 1] : undefined;

      const selected = intent.eventRef
        ? candidates[Number(intent.eventRef.slice(1)) - 1]
        : undefined;
      const kind = intent.action === 'edit_event' ? 'edit' : 'event';

      const missing =
        intent.action === 'clarify'
          ? intent.missing
          : kind === 'event' && !venue && !intent.eventPatch?.location
            ? 'venue'
            : kind === 'event' && !intent.date && intent.eventPatch?.startInMinutes === undefined
              ? 'date'
              : kind === 'edit' && !selected
                ? 'event'
                : null;

      if ((intent.venueRef && !venue) || (intent.eventRef && !selected)) {
        throw new DraftInputError(
          'Площадка или событие не найдены. Уточните сохранённое название и дату.',
        );
      }

      if (missing || intent.action === 'clarify') {
        const question =
          missing === 'venue'
            ? `Укажите сохранённую площадку: ${venues.map((row) => row.name).join(', ') || 'площадок пока нет'}.`
            : missing === 'date'
              ? 'На какую дату открыть событие? Например, «18 октября».'
              : missing === 'event'
                ? 'Какое событие изменить? Укажите его дату и площадку или ответьте на его карточку.'
                : 'Что изменить: площадку, дату или время?';

        await ask(
          ctx,
          session,
          intent.venuePatch
            ? 'venue'
            : intent.settingsPatch
              ? 'defaults'
              : (session.form?.kind ?? kind),
          request,
          intent.venuePatch || intent.settingsPatch
            ? 'Уточните площадку или общую настройку и точное новое значение.'
            : question,
          referenceTime,
        );

        return;
      }

      if (intent.eventRef && kind === 'event') {
        throw new AiError('ai_invalid_response');
      }

      const values = kind === 'edit' ? await eventDrafts.editable(owner, selected!.id) : {};

      const base = {
        ...values,
        ...(venue ? { venueId: venue.id, venue: venue.name } : {}),
        ...(intent.eventPatch?.durationMinutes !== undefined &&
        !intent.startTime &&
        intent.eventPatch.startInMinutes === undefined &&
        kind === 'event'
          ? {
              settings: {
                startTime: venue?.defaults.startTime ?? configuration.defaults.startTime,
              },
            }
          : {}),
      };

      if (
        kind === 'edit' &&
        !intent.venueRef &&
        !intent.date &&
        !intent.endDate &&
        !intent.startTime &&
        !intent.endTime &&
        !intent.eventPatch
      ) {
        throw new DraftInputError('Укажите, что изменить в событии.');
      }

      try {
        const draftValues = eventRequestValues(intent, base, referenceTime, request);
        const preview = await eventDrafts.prepare(owner, kind, draftValues);

        await review(ctx, session, kind, draftValues, preview, request);
      } catch (error) {
        if (!(error instanceof DraftInputError)) {
          throw error;
        }

        await ask(ctx, session, kind, request, error.message, referenceTime);
      }
    } catch (error) {
      logger.warn('AI administration request rejected or failed', {
        error,
        operation: 'ai_administration',
        updateId: ctx.update.update_id,
      });
      await ctx.reply(
        error instanceof DraftInputError ||
          (error instanceof Error &&
            ['Нет доступа', 'Нельзя удалить последнего администратора организации'].includes(
              error.message,
            ))
          ? error.message
          : error instanceof AiError && error.code === 'ai_quota'
            ? 'Лимит бесплатного ИИ исчерпан. Попробуйте позже или используйте /menu.'
            : error instanceof AiError && error.code === 'ai_configuration'
              ? 'Gemini отклонил запрос. Администратору приложения нужно проверить API-ключ и доступ к модели. Пока используйте /menu.'
              : error instanceof AiError && error.code === 'ai_invalid_response'
                ? 'Не удалось разобрать запрос. Уточните нужное действие; данные не изменены.'
                : 'ИИ сейчас недоступен. Попробуйте позже или используйте /menu.',
        { message_thread_id: ctx.adminActor?.topicId || ctx.destination?.topic_id || undefined },
      );
    } finally {
      if (progressId !== undefined && ctx.chat) {
        try {
          await ctx.api.deleteMessage(ctx.chat.id, progressId);
        } catch (error) {
          logger.warn('AI processing message could not be removed; result is retained', {
            error,
            operation: 'ai_progress_cleanup',
            updateId: ctx.update.update_id,
          });
        }
      }
    }
  };
}
