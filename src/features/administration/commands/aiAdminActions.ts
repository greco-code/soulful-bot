import { InlineKeyboard } from 'grammy';
import type { BotContext } from '../../../types/index';
import type { AdminSession } from '../adminSessionService';
import type { AdminAction } from '../adminActions';
import type { AiContext } from './aiContext';
import { AiError } from '../../../ai/eventIntent';
import { DraftInputError } from '../../../utils/input';
import { configurationChange } from '../../events/configuration';
import { eventRequestValues } from '../../events/eventRequest';
import { venueSummary } from '../../events/eventPresentation';
import { attendanceReviews } from '../../attendance/attendanceReviews';
import { eventDrafts } from '../../events/eventDrafts';
import { eventDiscovery } from '../../events/eventDiscovery';
import { eventLabel } from '../../events/eventDiscoveryValues';
import { adminSessions } from '../adminSessions';
import { useSession, button } from '../menu/context';
import { showForm } from '../menu/forms';
import { menuMessage } from '../../../utils/menuMessage';
import { handleAiAttendance } from '../../attendance/commands/aiAttendance';
import { handleAiSetup } from '../../organisations/commands/aiSetup';
import { handleAiQuestions } from './aiQuestions';
import { handleAiDelivery } from '../../delivery/commands/aiDelivery';
import { ask, review } from './aiConversation';

export async function dispatchAiAction(
  ctx: BotContext,
  session: AdminSession,
  intent: AdminAction,
  context: AiContext,
  request: string,
  referenceTime: string,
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
  } = context;

  if (intent.profilePatch || intent.family === 'profile') {
    throw new DraftInputError('Игровой ник настраивается отдельно в личном чате: /profile.');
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

    await review(ctx, session, proposal.kind, proposal.values, preview, request);

    return;
  }

  if (intent.action !== 'clarify' && (intent.settingsPatch || intent.venuePatch)) {
    throw new AiError('ai_invalid_response');
  }

  const venue = intent.venueRef
    ? venues[Number(intent.venueRef.slice(1)) - 1]
    : intent.action === 'create_event' && !intent.eventPatch?.location
      ? configuration.venues.find((row) => row.id === configuration.defaultVenueId)
      : undefined;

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

    if (full.ends_at && full.ends_at.getTime() <= Date.now()) {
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
}
