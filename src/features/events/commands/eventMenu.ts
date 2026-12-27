import { InlineKeyboard } from 'grammy';
import type { BotContext } from '../../../types/index';
import type { AdminSession, AdminForm } from '../../administration/adminSessionService';
import { adminSessions } from '../../administration/adminSessions';
import { DraftInputError } from '../../../utils/input';
import { actor, button, panel, useSession } from '../../administration/menu/context';
import { object } from '../../../utils/input';
import { eventDrafts } from '../eventDrafts';
import { eventDiscovery } from '../eventDiscovery';
import { attendance } from '../../attendance/attendance';
import { publications } from '../../delivery/publications';
import { publicationReport } from '../../delivery/publicationValues';
import { updateAttendeeList } from '../../../utils/updateList';
import { logger } from '../../../utils/logger';
import { showEvents, showEvent } from './eventDiscovery';
import { showVenueCard, showVenues } from '../../administration/menu/screens';
import { showForm, startForm } from '../../administration/menu/forms';

export async function eventMenuAction(
  ctx: BotContext,
  session: AdminSession,
  action: string,
  value?: string,
): Promise<void> {
  const form = session.form;

  switch (action) {
    case 'events': {
      await showEvents(ctx);

      return;
    }

    case 'new': {
      await startForm(ctx, session, 'event');

      return;
    }

    case 'newvenue': {
      await startForm(ctx, session, 'venue', {
        aliases: [],
        parking: '',
        contact: '',
        defaults: {},
      });

      return;
    }

    case 'venues': {
      await showVenues(ctx, session);

      return;
    }

    case 'venueview': {
      await showVenueCard(ctx, session, Number(value));

      return;
    }

    case 'venuedef': {
      await eventDrafts.setDefaultVenue(actor(session), Number(value));
      ctx.resultNotice = '✅ Площадка по умолчанию обновлена';
      await showVenueCard(ctx, session, Number(value));

      return;
    }

    case 'venuedel': {
      const config = await eventDrafts.configuration(actor(session));
      const venueId = Number(value);
      const venue = config.venues.find((row) => row.id === venueId);

      if (!venue) {
        throw new DraftInputError('Площадка недоступна.');
      }

      if (config.defaultVenueId === venueId) {
        throw new DraftInputError(
          'Нельзя удалить площадку по умолчанию. Сначала выберите другую площадку по умолчанию.',
        );
      }

      await panel(
        ctx,
        `🗑 Удалить площадку «${venue.name}»?\n\nУже опубликованные игры не изменятся, но площадку больше нельзя будет выбрать для новых игр.`,
        new InlineKeyboard()
          .text('🗑 Да, удалить', button(session, `venuedelok:${venue.id}`))
          .text('← Назад', button(session, `venueview:${venue.id}`)),
      );

      return;
    }

    case 'venuedelok': {
      await eventDrafts.deleteVenue(actor(session), Number(value));
      ctx.resultNotice = '✅ Площадка удалена';
      await showVenues(ctx, session);

      return;
    }

    case 'defvenuepick': {
      const config = await eventDrafts.configuration(actor(session));
      const keyboard = new InlineKeyboard();

      for (const venue of config.venues) {
        const isDefault = venue.id === config.defaultVenueId;

        keyboard
          .text(
            `${isDefault ? '⭐ ' : ''}${venue.name}`,
            button(session, `defvenueset:${venue.id}`),
          )
          .row();
      }

      keyboard
        .text('Без площадки по умолчанию', button(session, 'defvenueset:0'))
        .row()
        .text('← Назад', button(session, 'back'));

      await panel(ctx, '📍 Выберите площадку по умолчанию для новых игр:', keyboard);

      return;
    }

    case 'defvenueset': {
      const venueId = Number(value) || null;

      await eventDrafts.setDefaultVenue(actor(session), venueId);
      ctx.resultNotice = '✅ Площадка по умолчанию обновлена';
      await showForm(ctx, session);

      return;
    }

    case 'venueform': {
      const venue = (await eventDrafts.configuration(actor(session))).venues.find(
        (row) => row.id === Number(value),
      );

      if (!venue) {
        throw new DraftInputError('Площадка недоступна.');
      }

      const { id: _id, ...values } = venue;

      await startForm(ctx, session, 'venue', values);

      return;
    }

    case 'pinevent': {
      await showEvent(ctx, Number(value));

      return;
    }

    case 'defaults': {
      await startForm(ctx, session, 'defaults', {
        ...(await eventDrafts.configuration(actor(session))).defaults,
      });

      return;
    }

    case 'venuepick':

    case 'destpick': {
      if (!form) {
        throw new DraftInputError('Нет активной формы.');
      }

      const config = await eventDrafts.configuration(actor(session));
      const values = { ...form.values };

      if (action === 'venuepick') {
        const venue = config.venues.find((row) => row.id === Number(value));

        if (!venue) {
          throw new DraftInputError('Площадка недоступна.');
        }

        values.venue = venue.name;
        values.venueId = venue.id;
      } else {
        if (
          !config.destinations.some(
            (row) => row.id === Number(value) && row.purposes.includes('registrations'),
          )
        ) {
          throw new DraftInputError('Назначение недоступно.');
        }

        values.registrationId = Number(value);
      }

      session = await adminSessions.change(session, {
        form: { ...form, values, field: null, draftId: undefined, reviewed: false, dirty: true },
      });
      useSession(ctx, session);
      await showForm(ctx, session);

      return;
    }

    default:
      throw new DraftInputError('Некорректное действие.');
  }
}

export async function eventFormField(
  ctx: BotContext,
  session: AdminSession,
  form: AdminForm,
  name: string,
): Promise<boolean> {
  if (name === 'venue' || name === 'registrationId') {
    const config = await eventDrafts.configuration(actor(session));
    const keyboard = new InlineKeyboard();

    if (name === 'venue') {
      for (const venue of config.venues) {
        keyboard.text(venue.name, button(session, `venuepick:${venue.id}`)).row();
      }
    } else {
      for (const destination of config.destinations.filter((d) =>
        d.purposes.includes('registrations'),
      )) {
        keyboard
          .text(
            `${destination.chat_title || ''} ${destination.name}`.trim(),
            button(session, `destpick:${destination.id}`),
          )
          .row();
      }
    }

    keyboard.text('← Назад', button(session, 'back'));
    await panel(
      ctx,
      name === 'venue' ? 'Выберите сохранённую площадку:' : 'Выберите чат/тему регистрации:',
      keyboard,
    );

    return true;
  }

  if (name === 'announcementLink') {
    const holder =
      form.kind === 'defaults'
        ? form.values
        : object(form.values[form.kind === 'venue' ? 'defaults' : 'settings'] ?? {});
    const changed = { ...holder, announcementLink: !(holder.announcementLink ?? true) };

    const values =
      form.kind === 'defaults'
        ? changed
        : { ...form.values, [form.kind === 'venue' ? 'defaults' : 'settings']: changed };

    const next = await adminSessions.change(session, {
      form: { ...form, values, draftId: undefined, dirty: true },
    });

    useSession(ctx, next);
    await showForm(ctx, next);

    return true;
  }

  return false;
}

export async function previewEventForm(
  ctx: BotContext,
  session: AdminSession,
  form: AdminForm,
  kind: 'event' | 'edit' | 'venue' | 'defaults',
): Promise<void> {
  const result = await eventDrafts.prepare(actor(session), kind, form.values);

  const next = await adminSessions.change(session, {
    form: { ...form, field: null, draftId: result.id },
  });

  useSession(ctx, next);

  const keyboard = new InlineKeyboard()
    .text(form.kind === 'event' ? '🚀 Опубликовать' : '✅ Сохранить', button(next, 'confirm'))
    .row();

  if (form.kind === 'event') {
    keyboard.text('💾 Сохранить черновик', button(next, 'savedraft')).row();
  }

  keyboard.text('✏️ Изменить', button(next, 'back')).text('✖ Отмена', button(next, 'cancel'));

  const autoRegisterNote =
    form.kind === 'event' && form.autoRegister
      ? `\n\n👤 После публикации вы будете автоматически записаны${
          form.autoRegister.guests
            ? ` (+${form.autoRegister.guests} ${
                form.autoRegister.guests === 1
                  ? 'гость'
                  : form.autoRegister.guests <= 4
                    ? 'гостя'
                    : 'гостей'
              })`
            : ''
        }.`
      : '';

  await panel(ctx, `${result.text}${autoRegisterNote}`, keyboard, result.id);
}

// A displayed event card completes navigation; other drafts return their cleared session.
export async function confirmEventForm(
  ctx: BotContext,
  session: AdminSession,
  form: AdminForm,
): Promise<AdminSession | null> {
  if (!form.draftId) {
    throw new DraftInputError('Сначала откройте предпросмотр.');
  }

  const user = actor(session);
  const result = await eventDrafts.confirm(user, form.draftId, form.kind !== 'event');

  session = await adminSessions.change(session, { form: null });
  useSession(ctx, session);

  if (result.eventId !== null) {
    let notice =
      form.kind === 'event'
        ? publicationReport(await publications.publish(user, result.eventId, ctx.api), false, false)
        : '✅ Сохранено';

    if (form.kind === 'event' && form.autoRegister && ctx.from) {
      try {
        const published = await eventDiscovery.event(user, result.eventId);

        if (published.chat_id && published.message_id) {
          const actorName =
            `${ctx.from.first_name} ${ctx.from.last_name || ''}`.trim() ||
            ctx.from.username ||
            'Участник';
          const guests = form.autoRegister.guests;

          const regResult = await attendance.change({
            organisationId: user.organisationId,
            eventId: result.eventId,
            actorId: ctx.from.id,
            actorName,
            actorUsername: ctx.from.username,
            requestKey: `auto-register:${result.eventId}:${ctx.from.id}`,
            source: {
              chatId: Number(published.chat_id),
              topicId: published.topic_id ?? 0,
              messageId: Number(published.message_id),
            },
            action: guests
              ? { kind: 'register', name: actorName, guests }
              : { kind: 'register', name: actorName },
          });

          if (regResult.status === 'changed') {
            await updateAttendeeList(
              ctx,
              result.eventId,
              Number(published.chat_id),
              Number(published.message_id),
              user.organisationId,
            );

            const addedGuests = Math.max(0, regResult.after - regResult.before - 1);

            const guestText = addedGuests
              ? ` (+${addedGuests} ${addedGuests === 1 ? 'гость' : addedGuests <= 4 ? 'гостя' : 'гостей'})`
              : '';

            notice = `${notice}\n✅ Вы автоматически записаны${guestText} (${regResult.after}/${regResult.maxAttendees ?? '?'}).`;
          } else if (regResult.status === 'full') {
            notice = `${notice}\n⚠️ Не удалось автоматически записаться: недостаточно свободных мест.`;
          }
        }
      } catch (error) {
        logger.warn('Auto-register after event publish failed', {
          error,
          eventId: result.eventId,
          actorId: ctx.from.id,
          operation: 'event_auto_register',
        });
        notice = `${notice}\n⚠️ Событие опубликовано, но автоматическая запись не удалась — запишитесь вручную.`;
      }
    }

    await showEvent(ctx, result.eventId, notice);

    return null;
  } else {
    ctx.resultNotice = '✅ Сохранено';
  }

  return session;
}
