import { DraftInputError } from '../../../utils/input';
import { InlineKeyboard } from 'grammy';
import type { BotContext } from '../../../types/index';
import { AiError, type EventIntent } from '../../../ai/eventIntent';
import type { AdminSession } from '../adminSessionService';
import type { EventCard } from '../../events/eventDiscoveryService';
import { adminSessions } from '../adminSessions';

import { menuMessage } from '../../../utils/menuMessage';
import { actor, button, useSession } from '../menu/context';
import { eventDiscovery } from '../../events/eventDiscovery';
import { formatCompactEventButton } from '../../events/eventDiscoveryValues';
import {
  showAttendanceSummary,
  showHistory,
  showRoster,
} from '../../events/commands/eventDiscovery';

const QUERY_KIND_CODE: Record<'summary' | 'roster' | 'history' | 'cancellations', string> = {
  roster: 'r',
  summary: 's',
  history: 'h',
  cancellations: 'c',
};

export async function handleAiQuestions(
  ctx: BotContext,
  session: AdminSession,
  intent: EventIntent,
  events: EventCard[],
  request: string,
): Promise<boolean> {
  if (
    intent.action !== 'attendance_query' &&
    !(intent.action === 'clarify' && intent.attendanceQuery)
  ) {
    return false;
  }

  if (
    intent.venueRef ||
    intent.date ||
    intent.endDate ||
    intent.startTime ||
    intent.endTime ||
    intent.settingsPatch ||
    intent.venuePatch ||
    intent.eventPatch ||
    intent.attendance ||
    intent.setup ||
    intent.notificationPatch ||
    intent.pinPatch ||
    intent.deliveryScope ||
    intent.discovery
  ) {
    throw new AiError('ai_invalid_response');
  }

  const selected = intent.eventRef ? events[Number(intent.eventRef.slice(1)) - 1] : undefined;

  if (intent.eventRef && !selected) {
    throw new DraftInputError(
      'Событие не найдено. Укажите дату и площадку или ответьте на его карточку.',
    );
  }

  if (!selected || !intent.attendanceQuery) {
    const current = await adminSessions.change(session, {
      newForm: !session.form,
      form: { kind: 'defaults', field: null, values: {}, ai: { request } },
    });

    useSession(ctx, current);

    const activeCandidates = events.filter(
      (event) => !event.cancelled && !event.registration_deleted,
    );
    const pickerEvents = (activeCandidates.length ? activeCandidates : events).slice(0, 6);
    const keyboard = new InlineKeyboard();
    const showEventPicker = !selected && Boolean(intent.attendanceQuery) && pickerEvents.length > 0;

    if (showEventPicker && intent.attendanceQuery) {
      const code = QUERY_KIND_CODE[intent.attendanceQuery.kind];

      for (const candidate of pickerEvents) {
        keyboard
          .text(formatCompactEventButton(candidate), `ev:qpick:${code}:${candidate.id}`)
          .row();
      }
    }

    keyboard.text('✖ Отмена', button(current, 'cancel'));

    const text = showEventPicker
      ? 'Выберите игру или укажите дату:'
      : !selected
        ? 'Какое событие? Укажите дату и площадку или ответьте на его карточку.\n\nОтветьте на это сообщение.'
        : 'Что показать: количество участников, состав, выходы или историю записей?\n\nОтветьте на это сообщение.';

    const ids = await menuMessage(ctx, text, keyboard);
    const lastId = ids[ids.length - 1];

    await adminSessions.rememberAiMessage(current, lastId);

    if (showEventPicker) {
      await eventDiscovery.saveCard(actor(current), lastId, null);
    }

    return true;
  }

  const { kind, page } = intent.attendanceQuery;

  if (kind === 'summary') {
    await showAttendanceSummary(ctx, selected.id);
  } else if (kind === 'roster') {
    await showRoster(ctx, selected.id, page);
  } else {
    await showHistory(ctx, selected.id, kind === 'cancellations', page);
  }

  if (session.form?.ai) {
    ctx.adminSession = await adminSessions.change(ctx.adminSession ?? session, { form: null });
  }

  return true;
}
