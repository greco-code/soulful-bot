import { InlineKeyboard } from 'grammy';
import type { BotContext } from '../../../types/index';
import type { AdminSession } from '../adminSessionService';
import type { AdminAction } from '../adminActions';
import type { AiContext } from './aiContext';
import { AiError } from '../../../ai/eventIntent';
import { SAFE_GREETING_REPLY } from '../../../ai/aiGuardrails';
import { DraftInputError } from '../../../utils/input';
import { configurationChange } from '../../events/configuration';
import { eventRequestValues } from '../../events/eventRequest';
import { venueSummary } from '../../events/eventPresentation';
import { attendanceReviews } from '../../attendance/attendanceReviews';
import { eventDrafts } from '../../events/eventDrafts';
import { eventDiscovery } from '../../events/eventDiscovery';
import { eventLabel, isEventEnded } from '../../events/eventDiscoveryValues';
import { torontoDate } from '../../events/eventDraftValues';
import {
  extractCreateDate,
  extractEditNewDate,
  extractExplicitCapacity,
  extractExplicitPrice,
  extractExplicitTimeRange,
  matchVenueFromText,
  resolveNlEventTarget,
} from '../../events/nlEventParser';
import { adminSessions } from '../adminSessions';
import { useSession, button } from '../menu/context';
import { showForm } from '../menu/forms';
import { menuMessage } from '../../../utils/menuMessage';
import { handleAiAttendance } from '../../attendance/commands/aiAttendance';
import { handleAiSetup } from '../../organisations/commands/aiSetup';
import { applyDirectProfileIntent } from '../../profiles/commands/aiProfile';
import { handleAiQuestions } from './aiQuestions';
import { handleAiDelivery } from '../../delivery/commands/aiDelivery';
import { ask, review } from './aiConversation';

const EVENT_TARGETED_ACTIONS = new Set([
  'notify_attendees',
  'cancel_event',
  'edit_event',
  'attendance',
  'attendance_query',
  'show_event',
  'publication_status',
  'publish_event',
  'show_notifications',
  'set_notifications',
  'show_pins',
  'set_pins',
]);

const PREFER_ACTIVE_ACTIONS = new Set([
  'notify_attendees',
  'cancel_event',
  'edit_event',
  'attendance',
  'publish_event',
]);

export async function dispatchAiAction(
  ctx: BotContext,
  session: AdminSession,
  intent: AdminAction,
  context: AiContext,
  request: string,
  referenceTime: string,
  options?: { latestInput?: string; refiningDraft?: boolean },
): Promise<void> {
  const {
    owner,
    configuration,
    venues,
    candidates,
    people,
    connectTarget,
    allowedOrganisations,
    appAdmin,
    topicId,
    choices,
  } = context;

  const latestInput = options?.latestInput ?? request;
  const refiningDraft = Boolean(options?.refiningDraft);

  if (intent.profilePatch || intent.family === 'profile') {
    if (ctx.chat?.type === 'private' && ctx.from && ctx.chat.id === ctx.from.id) {
      if (session.form) {
        useSession(ctx, await adminSessions.change(session, { form: null }));
      }

      const outcome = await applyDirectProfileIntent(ctx, intent, latestInput);

      if (outcome === 'show') {
        await ctx.reply('Откройте профиль командой /profile.');
      }

      return;
    }

    throw new DraftInputError('Игровой ник настраивается отдельно в личном чате: /profile.');
  }

  if (intent.family === 'greeting') {
    await ctx.reply(SAFE_GREETING_REPLY, { message_thread_id: topicId || undefined });

    return;
  }

  // Handle multi-turn refinement on an open AI event create/edit preview BEFORE standard event targeting.
  if (
    refiningDraft &&
    owner &&
    configuration &&
    session.form &&
    ['event', 'edit'].includes(session.form.kind) &&
    session.form.draftId &&
    ['create_event', 'edit_event', 'clarify'].includes(intent.action)
  ) {
    const draftKind = session.form.kind as 'event' | 'edit';

    const matchedVenue = intent.venueRef
      ? venues[Number(intent.venueRef.slice(1)) - 1]
      : (() => {
          const detected = matchVenueFromText(latestInput, venues);

          return detected.length === 1 ? detected[0] : undefined;
        })();

    if (intent.venueRef && !matchedVenue) {
      throw new DraftInputError('Площадка не найдена. Уточните сохранённое название площадки.');
    }

    const base: Record<string, unknown> = {
      ...session.form.values,
      ...(matchedVenue ? { venueId: matchedVenue.id, venue: matchedVenue.name } : {}),
    };

    if (matchedVenue) {
      delete base.oneOffVenue;
    }

    const venueNames = venues.flatMap((row) => [row.name, ...row.aliases]);

    try {
      const refinementIntent =
        intent.action === 'clarify'
          ? {
              ...intent,
              action: draftKind === 'edit' ? ('edit_event' as const) : ('create_event' as const),
            }
          : intent;

      const draftValues = eventRequestValues(
        refinementIntent,
        base,
        referenceTime,
        latestInput,
        venueNames,
        {
          isRefinement: true,
          savedTextDefaults: {
            payment: matchedVenue?.defaults.payment ?? configuration.defaults.payment,
            template: matchedVenue?.defaults.template ?? configuration.defaults.template,
            announcementTemplate:
              matchedVenue?.defaults.announcementTemplate ??
              configuration.defaults.announcementTemplate,
          },
        },
      );
      const preview = await eventDrafts.prepare(owner, draftKind, draftValues);

      const refinedAutoRegister =
        draftKind === 'event'
          ? intent.eventPatch?.autoRegisterCreator || intent.eventPatch?.autoRegisterGuests
            ? {
                ...(intent.eventPatch.autoRegisterGuests
                  ? { guests: intent.eventPatch.autoRegisterGuests }
                  : {}),
              }
            : session.form.autoRegister
          : undefined;

      await review(
        ctx,
        session,
        draftKind,
        draftValues,
        preview,
        request,
        referenceTime,
        refinedAutoRegister,
      );

      return;
    } catch (error) {
      if (!(error instanceof DraftInputError)) {
        throw error;
      }

      await ask(ctx, session, draftKind, request, error.message, referenceTime);

      return;
    }
  }

  // Deterministic event-target resolution & safety guard for ALL event-targeted actions.
  const isEventScopedDeliverySettings =
    ['show_notifications', 'set_notifications', 'show_pins', 'set_pins'].includes(intent.action) &&
    intent.deliveryScope === 'event';

  const isBulkUnregister =
    intent.action === 'attendance' &&
    intent.attendance?.kind === 'unregister' &&
    Boolean(intent.attendance.allUpcoming);

  const shouldResolveTarget =
    owner &&
    configuration &&
    !isBulkUnregister &&
    ((EVENT_TARGETED_ACTIONS.has(intent.action) &&
      !['show_notifications', 'set_notifications', 'show_pins', 'set_pins'].includes(
        intent.action,
      )) ||
      isEventScopedDeliverySettings ||
      (intent.action === 'clarify' &&
        Boolean(intent.broadcast || intent.attendance || intent.attendanceQuery)));

  if (shouldResolveTarget) {
    // Reject explicitly out-of-range model references.
    if (intent.eventRef && !candidates[Number(intent.eventRef.slice(1)) - 1]) {
      throw new DraftInputError(
        'Событие не найдено. Укажите его дату и площадку или ответьте на сообщение об игре.',
      );
    }

    const effectiveAction =
      intent.action === 'clarify' && intent.broadcast
        ? 'notify_attendees'
        : intent.action === 'clarify' && intent.attendance
          ? 'attendance'
          : intent.action === 'clarify' && intent.attendanceQuery
            ? 'attendance_query'
            : intent.action;

    const target = resolveNlEventTarget({
      action: effectiveAction,
      request,
      candidates,
      venues,
      repliedEventRef: choices.repliedEventRef,
      contextEventRef: choices.contextEventRef ?? null,
      modelEventRef: intent.eventRef,
      referenceDate: torontoDate(new Date(referenceTime)),
      preferActive: PREFER_ACTIVE_ACTIONS.has(effectiveAction),
    });

    if (target.status === 'resolved') {
      intent = { ...intent, eventRef: target.eventRef };
    } else if (target.status === 'not_found') {
      throw new DraftInputError(target.message);
    } else if (target.status === 'ambiguous') {
      if (effectiveAction === 'attendance' || effectiveAction === 'attendance_query') {
        // Let handleAiAttendance / handleAiQuestions show 1-tap inline event selection buttons.
        intent = { ...intent, eventRef: null };
      } else {
        await ask(
          ctx,
          session,
          effectiveAction === 'edit_event' || effectiveAction === 'cancel_event'
            ? 'edit'
            : 'defaults',
          request,
          target.message,
          referenceTime,
        );

        return;
      }
    } else {
      intent = { ...intent, eventRef: null };
    }
  }

  if (intent.family === 'attendance' || (intent.action === 'clarify' && intent.attendance)) {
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
      context.knownNames,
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

  if (intent.family === 'unsupported') {
    await ctx.reply(
      'ИИ умеет управлять событиями, площадками, настройками, уведомлениями, закреплением, администраторами и назначениями чатов. Также может показать состав, выходы, историю и публикации. Для сообщения участникам укажите событие и точный текст в приватном admin-чате. Игровой ник можно изменить в личном чате.',
      { message_thread_id: topicId || undefined },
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

  if (intent.action === 'delete_venue') {
    if (
      intent.settingsPatch ||
      intent.venuePatch ||
      intent.eventPatch ||
      intent.eventRef ||
      intent.date ||
      intent.endDate ||
      intent.startTime ||
      intent.endTime
    ) {
      throw new AiError('ai_invalid_response');
    }

    let targetVenue = intent.venueRef ? venues[Number(intent.venueRef.slice(1)) - 1] : undefined;

    if (intent.venueRef && !targetVenue) {
      throw new DraftInputError('Площадка не найдена. Укажите точное сохранённое название.');
    }

    if (!targetVenue) {
      const matched = matchVenueFromText(latestInput, venues);

      if (matched.length === 1) {
        targetVenue = matched[0];
      } else if (matched.length > 1) {
        throw new DraftInputError(
          `Найдено несколько площадок: ${matched.map((row) => row.name).join(', ')}. Укажите точное название.`,
        );
      } else {
        const list = venues.map((row) => row.name).join(', ') || 'площадок пока нет';

        await ask(
          ctx,
          session,
          'venue',
          request,
          `Какую площадку удалить? Доступные площадки: ${list}.`,
          referenceTime,
        );

        return;
      }
    }

    if (configuration.defaultVenueId === targetVenue.id) {
      throw new DraftInputError(
        'Нельзя удалить площадку по умолчанию. Сначала выберите другую площадку по умолчанию.',
      );
    }

    const activeOnVenue = candidates.some(
      (event) =>
        !event.cancelled &&
        !event.registration_deleted &&
        !isEventEnded(event) &&
        event.venue === targetVenue!.name,
    );

    if (activeOnVenue) {
      throw new DraftInputError(
        'Нельзя удалить площадку: она используется в предстоящих играх. Сначала измените площадку в этих играх или отмените их.',
      );
    }

    const confirmText = [
      `🗑 Удалить площадку «${targetVenue.name}»?`,
      `Адрес: ${targetVenue.address}`,
      'Уже опубликованные игры не изменятся, но площадку больше нельзя будет выбрать для новых игр.',
    ].join('\n\n');

    const current = await adminSessions.change(session, {
      newForm: !session.form,
      form: {
        kind: 'venue',
        field: null,
        values: { venueId: targetVenue.id },
        reviewed: true,
        returnTo: 'venues',
        deliveryReview: {
          kind: 'delete_venue',
          eventId: null,
          venueId: targetVenue.id,
          venueName: targetVenue.name,
          settingsRevision: configuration.revision,
          eventRevision: null,
          text: confirmText,
        },
        ai: { request, referenceTime },
      },
    });

    useSession(ctx, current);
    await showForm(ctx, current);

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
        ? await eventDrafts.prepare(owner, proposal.kind, proposal.values, configuration.revision)
        : await eventDrafts.prepare(owner, proposal.kind, proposal.values);

    await review(ctx, session, proposal.kind, proposal.values, preview, request, referenceTime);

    return;
  }

  if (intent.action !== 'clarify' && (intent.settingsPatch || intent.venuePatch)) {
    throw new AiError('ai_invalid_response');
  }

  const matchedExplicitVenue =
    !intent.venueRef && intent.action === 'create_event' && !intent.eventPatch?.location
      ? (() => {
          const matches = matchVenueFromText(request, venues);

          return matches.length === 1 ? matches[0] : undefined;
        })()
      : undefined;

  const venue = intent.venueRef
    ? venues[Number(intent.venueRef.slice(1)) - 1]
    : (matchedExplicitVenue ??
      (intent.action === 'create_event' && !intent.eventPatch?.location
        ? configuration.venues.find((row) => row.id === configuration.defaultVenueId)
        : undefined));

  const selected = intent.eventRef ? candidates[Number(intent.eventRef.slice(1)) - 1] : undefined;

  if (intent.action === 'cancel_event') {
    if (intent.eventRef && !selected) {
      throw new DraftInputError(
        'Событие не найдено. Укажите его дату и площадку или ответьте на сообщение об игре.',
      );
    }

    if (!selected) {
      await ask(
        ctx,
        session,
        'edit',
        request,
        'Какое событие отменить? Укажите его дату и площадку или ответьте на сообщение об игре.',
        referenceTime,
      );

      return;
    }

    const full = await eventDiscovery.event(owner, selected.id);

    if (full.cancelled) {
      throw new DraftInputError('Эта игра уже отменена.');
    }

    if (isEventEnded(full)) {
      throw new DraftInputError('Эта игра уже завершилась.');
    }

    const registeredCount = full.registered ?? 0;

    const notifyNote =
      registeredCount > 0
        ? `Записанные игроки (${registeredCount}) получат уведомление об отмене в личные сообщения (если у них открыт диалог с ботом).`
        : 'Записанных игроков для уведомления в ЛС нет.';

    const confirmText = [
      '🗑 Отменить игру?',
      eventLabel(full, true),
      `Пост регистрации в группе будет обновлён с пометкой «Игра отменена», а кнопки записи будут удалены.\n\n${notifyNote}`,
    ].join('\n\n');

    const current = await adminSessions.change(session, {
      newForm: !session.form,
      form: {
        kind: 'edit',
        field: null,
        values: { eventId: full.id },
        reviewed: true,
        returnTo: 'event',
        deliveryReview: {
          kind: 'cancel',
          eventId: full.id,
          settingsRevision: 0,
          eventRevision: full.revision,
          text: confirmText,
        },
        ai: { request },
      },
    });

    useSession(ctx, current);
    await showForm(ctx, current);

    return;
  }

  const kind = intent.action === 'edit_event' ? 'edit' : 'event';
  const refDate = torontoDate(new Date(referenceTime));

  const parsedCreateDate =
    kind === 'event' ? extractCreateDate(request, refDate) : { date: null, invalid: false };

  if (parsedCreateDate.invalid) {
    throw new DraftInputError(
      'Некорректная дата. Проверьте день, месяц и год (например, 31 декабря 2026).',
    );
  }

  const missing =
    intent.action === 'clarify'
      ? intent.missing
      : kind === 'event' && !venue && !intent.eventPatch?.location
        ? 'venue'
        : kind === 'event' &&
            !intent.date &&
            !parsedCreateDate.date &&
            intent.eventPatch?.startInMinutes === undefined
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

  const parsedEditTimes = kind === 'edit' ? extractExplicitTimeRange(request) : {};
  const parsedEditPrice = kind === 'edit' ? extractExplicitPrice(request) : undefined;
  const parsedEditCapacity = kind === 'edit' ? extractExplicitCapacity(request) : {};

  const parsedEditDate =
    kind === 'edit' ? extractEditNewDate(request, refDate) : { date: null, invalid: false };

  if (
    kind === 'edit' &&
    !intent.venueRef &&
    !intent.date &&
    !intent.endDate &&
    !intent.startTime &&
    !intent.endTime &&
    !intent.eventPatch &&
    !parsedEditTimes.startTime &&
    !parsedEditTimes.endTime &&
    parsedEditPrice === undefined &&
    parsedEditCapacity.min === undefined &&
    parsedEditCapacity.max === undefined &&
    !parsedEditDate.date
  ) {
    throw new DraftInputError('Укажите, что изменить в событии.');
  }

  const venueNames = venues.flatMap((row) => [row.name, ...row.aliases]);

  try {
    const draftValues = eventRequestValues(intent, base, referenceTime, request, venueNames, {
      savedTextDefaults: {
        payment: venue?.defaults.payment ?? configuration.defaults.payment,
        template: venue?.defaults.template ?? configuration.defaults.template,
        announcementTemplate:
          venue?.defaults.announcementTemplate ?? configuration.defaults.announcementTemplate,
      },
    });
    const preview = await eventDrafts.prepare(owner, kind, draftValues);

    const autoRegister =
      kind === 'event' &&
      (intent.eventPatch?.autoRegisterCreator || intent.eventPatch?.autoRegisterGuests)
        ? {
            ...(intent.eventPatch.autoRegisterGuests
              ? { guests: intent.eventPatch.autoRegisterGuests }
              : {}),
          }
        : undefined;

    await review(ctx, session, kind, draftValues, preview, request, referenceTime, autoRegister);
  } catch (error) {
    if (!(error instanceof DraftInputError)) {
      throw error;
    }

    await ask(ctx, session, kind, request, error.message, referenceTime);
  }
}
