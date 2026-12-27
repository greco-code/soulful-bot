import { InlineKeyboard } from 'grammy';
import { friendlyDate } from '../events/eventPresentation';
import type {
  PlayerEventDetails,
  PlayerEventSummary,
  PlayerHomeSummary,
} from './playerEventService';

export type PlayerEventBackSource = 'h' | 'ev' | 'my';

export interface RenderedPanel {
  text: string;
  keyboard: InlineKeyboard;
}

const TORONTO_TZ = 'America/Toronto';

function capitalise(value: string): string {
  return value ? value.charAt(0).toLocaleUpperCase('ru-RU') + value.slice(1) : value;
}

function shortDateTime(startsAt: Date | null): string {
  if (!startsAt) {
    return 'Дата уточняется';
  }

  const weekday = capitalise(
    startsAt
      .toLocaleDateString('ru-RU', { timeZone: TORONTO_TZ, weekday: 'short' })
      .replace(/\.$/, ''),
  );

  const dayMonth = startsAt
    .toLocaleDateString('ru-RU', { timeZone: TORONTO_TZ, day: 'numeric', month: 'short' })
    .replace(/\.$/, '');

  const time = startsAt.toLocaleTimeString('ru-RU', {
    timeZone: TORONTO_TZ,
    hour: '2-digit',
    minute: '2-digit',
  });

  return `${weekday}, ${dayMonth} · ${time}`;
}

function formatPrice(price: number): string {
  return price.toLocaleString('ru-RU', {
    maximumFractionDigits: 2,
    minimumFractionDigits: Number.isInteger(price) ? 0 : 2,
  });
}

function compactVenue(event: Pick<PlayerEventSummary, 'venueName' | 'description'>): string {
  if (event.venueName) {
    return event.venueName;
  }

  const firstLine = event.description.split('\n')[0]?.trim() || 'Игра';

  return firstLine.length > 28 ? `${firstLine.slice(0, 27)}…` : firstLine;
}

function nextEventLine(event: PlayerEventSummary | null): string {
  if (!event) {
    return 'Ближайшая игра: пока нет запланированных игр';
  }

  return `Ближайшая игра: ${shortDateTime(event.startsAt)} — ${compactVenue(event)} (${event.attendance}/${event.maxAttendees})`;
}

export function renderPlayerHome(
  firstName: string,
  nickname: string | null,
  summary: PlayerHomeSummary,
  isAdmin: boolean,
): RenderedPanel {
  const nicknameLine = nickname
    ? `Игровой ник: ${nickname}`
    : 'Игровой ник: не задан (используется имя Telegram)';

  const header = isAdmin ? `🎭 ${summary.clubTitle} · Режим игрока` : `🎭 ${summary.clubTitle}`;

  const text = [
    header,
    `Здравствуйте, ${firstName}!`,
    `${nicknameLine}\n${nextEventLine(summary.nextEvent)}`,
    'Выберите раздел:',
  ].join('\n\n');

  const keyboard = new InlineKeyboard()
    .text('🗓 Ближайшие игры', 'p:ev:0')
    .row()
    .text(`✅ Мои записи (${summary.registeredCount})`, 'p:my:0')
    .row()
    .text('🎭 Игровой ник', 'p:nick')
    .text('❓ Помощь', 'p:help');

  if (isAdmin) {
    keyboard.row().text('⚙️ Панель администратора', 'profile:menu');
  }

  return { text, keyboard };
}

export function renderUpcomingEvents(
  items: PlayerEventSummary[],
  page: number,
  hasNext: boolean,
): RenderedPanel {
  const keyboard = new InlineKeyboard();

  for (const item of items) {
    const badge = item.registered ? ' ✅' : '';
    const label = `${shortDateTime(item.startsAt)} · ${compactVenue(item)} (${item.attendance}/${item.maxAttendees})${badge}`;

    keyboard.text(label, `p:c:${item.id}:ev:${page}`).row();
  }

  if (page > 0 || hasNext) {
    if (page > 0) {
      keyboard.text('← Пред.', `p:ev:${page - 1}`);
    }

    if (hasNext) {
      keyboard.text('След. →', `p:ev:${page + 1}`);
    }

    keyboard.row();
  }

  keyboard.text('← Назад', 'p:home');

  const header = page > 0 || hasNext ? `🗓 Ближайшие игры · стр. ${page + 1}` : '🗓 Ближайшие игры';

  const body = items.length
    ? 'Выберите игру, чтобы посмотреть детали и записаться:'
    : 'Пока нет ближайших игр.';

  return {
    text: `${header}\n\n${body}`,
    keyboard,
  };
}

export function renderMyRegistrations(
  items: PlayerEventSummary[],
  page: number,
  hasNext: boolean,
): RenderedPanel {
  const keyboard = new InlineKeyboard();

  for (const item of items) {
    const guests = item.guestCount > 0 ? ` (+${item.guestCount})` : '';
    const label = `${shortDateTime(item.startsAt)} · ${compactVenue(item)}${guests}`;

    keyboard.text(label, `p:c:${item.id}:my:${page}`).row();
  }

  if (page > 0 || hasNext) {
    if (page > 0) {
      keyboard.text('← Пред.', `p:my:${page - 1}`);
    }

    if (hasNext) {
      keyboard.text('След. →', `p:my:${page + 1}`);
    }

    keyboard.row();
  }

  if (!items.length) {
    keyboard.text('🗓 Ближайшие игры', 'p:ev:0').row();
  }

  keyboard.text('← Назад', 'p:home');

  const header = page > 0 || hasNext ? `✅ Мои записи · стр. ${page + 1}` : '✅ Мои записи';

  const body = items.length
    ? 'Ваши предстоящие игры:'
    : 'Вы пока не записаны ни на одну ближайшую игру.';

  return {
    text: `${header}\n\n${body}`,
    keyboard,
  };
}

function formatEventSchedule(event: PlayerEventDetails): string {
  if (event.date && event.startTime && event.endTime) {
    const startDate = friendlyDate(event.date, true, true);

    const dateLine =
      event.endDate && event.endDate !== event.date
        ? `${startDate} — ${friendlyDate(event.endDate, true, false)}`
        : startDate;

    return `🗓 ${dateLine}\n🕐 ${event.startTime}–${event.endTime} (по Торонто)`;
  }

  if (event.startsAt) {
    const date = capitalise(
      event.startsAt.toLocaleDateString('ru-RU', {
        timeZone: TORONTO_TZ,
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      }),
    ).replace(/\s*г\.$/, '');

    const startTime = event.startsAt.toLocaleTimeString('ru-RU', {
      timeZone: TORONTO_TZ,
      hour: '2-digit',
      minute: '2-digit',
    });

    const endTime = event.endsAt
      ? event.endsAt.toLocaleTimeString('ru-RU', {
          timeZone: TORONTO_TZ,
          hour: '2-digit',
          minute: '2-digit',
        })
      : null;

    return `🗓 ${date}\n🕐 ${endTime ? `${startTime}–${endTime}` : startTime} (по Торонто)`;
  }

  return event.description.split('\n')[0]?.trim() || 'Дата уточняется';
}

function formatPlayerRoster(roster: NonNullable<PlayerEventDetails['roster']>): string {
  if (!roster.length) {
    return 'Пока никого нет';
  }

  const maxVisible = 25;
  let index = 0;

  const lines = roster
    .slice(0, maxVisible)
    .map((entry) => (entry.guest ? `   └─ ${entry.name}` : `${++index}. ${entry.name}`));

  if (roster.length > maxVisible) {
    lines.push(`… и ещё ${roster.length - maxVisible}`);
  }

  return lines.join('\n');
}

export function renderPlayerEventCard(
  event: PlayerEventDetails,
  from: PlayerEventBackSource,
  page: number,
  notice?: string,
): RenderedPanel {
  const lines: string[] = [];

  if (notice) {
    lines.push(notice);
  }

  lines.push(`🎲 ${event.organisationName}`);

  if (event.title && event.title.toLowerCase() !== event.organisationName.toLowerCase()) {
    lines.push(`📝 ${event.title}`);
  }

  lines.push(formatEventSchedule(event));

  const sameAddress =
    Boolean(event.venueName && event.address) &&
    event.venueName!.trim().toLowerCase() === event.address!.trim().toLowerCase();

  const venueParts = [
    event.venueName ? `📍 ${event.venueName}` : '',
    event.address && !sameAddress ? `Адрес: ${event.address}` : '',
  ].filter(Boolean);

  if (venueParts.length) {
    lines.push(venueParts.join('\n'));
  } else if (!event.date && event.description) {
    lines.push(event.description);
  }

  if (event.parking) {
    lines.push(`🚗 Паркинг: ${event.parking}`);
  }

  if (event.contact) {
    lines.push(`☎️ Контакт: ${event.contact}`);
  }

  if (event.price !== null && event.currency) {
    const formattedPrice = formatPrice(event.price);

    const priceLine =
      event.price === 0
        ? '💰 Стоимость: бесплатно'
        : `💰 Стоимость: $${formattedPrice} ${event.currency}`;

    if (event.price > 0 && event.payment) {
      const paymentText = event.payment.replace(/\{\{(price|currency)\}\}/g, (_, field: string) =>
        field === 'price' ? formattedPrice : event.currency!,
      );

      lines.push(`${priceLine}\n💳 Оплата: ${paymentText}`);
    } else {
      lines.push(priceLine);
    }
  }

  const isFull = event.attendance >= event.maxAttendees;

  const statusLine = event.registered
    ? `✅ Вы записаны · гостей: ${event.guestCount}`
    : isFull
      ? '🔴 Мест нет'
      : 'Вы не записаны';

  const occupancyHeader = `👥 Участников: ${event.attendance}/${event.maxAttendees}${isFull ? ' (мест нет)' : ''}`;

  if (event.roster !== undefined) {
    lines.push(`${occupancyHeader}\n${formatPlayerRoster(event.roster)}\n\n${statusLine}`);
  } else {
    lines.push(`${occupancyHeader}\n${statusLine}`);
  }

  if (event.postLink) {
    lines.push(`🔗 Пост в чате:\n${event.postLink}`);
  }

  const keyboard = new InlineKeyboard();
  const suffix = `${event.id}:${from}:${page}`;

  if (event.registered) {
    const canAddGuest = !isFull;
    const canRemoveGuest = event.guestCount > 0;

    if (canAddGuest) {
      keyboard.text('➕ +1', `p:a:g:${suffix}`);
    }

    if (canRemoveGuest) {
      keyboard.text('➖ -1', `p:a:d:${suffix}`);
    }

    if (canAddGuest || canRemoveGuest) {
      keyboard.row();
    }

    keyboard.text('🚫 Отменить запись', `p:a:u:${suffix}`).row();
  } else if (!isFull) {
    keyboard.text('👍 Записаться', `p:a:r:${suffix}`).row();
  }

  const backCallback = from === 'ev' ? `p:ev:${page}` : from === 'my' ? `p:my:${page}` : 'p:home';

  keyboard.text('🔄 Обновить', `p:a:f:${suffix}`).text('← Назад', backCallback);

  return {
    text: lines.join('\n\n'),
    keyboard,
  };
}

export function renderCancelRegistrationConfirm(
  event: PlayerEventDetails,
  from: PlayerEventBackSource,
  page: number,
): RenderedPanel {
  const suffix = `${event.id}:${from}:${page}`;
  const venueLine = event.venueName ? `📍 ${event.venueName}` : '';

  const guestWarning =
    event.guestCount > 0
      ? `⚠️ Вместе с вашей записью будут отменены ваши гости (+${event.guestCount}). Всего освободится мест: ${1 + event.guestCount}.`
      : 'Вы всегда сможете записаться снова, пока есть свободные места.';

  const text = [
    '🚫 Отменить запись на игру?',
    [formatEventSchedule(event), venueLine].filter(Boolean).join('\n'),
    guestWarning,
  ].join('\n\n');

  const keyboard = new InlineKeyboard()
    .text('🚫 Да, отменить', `p:a:uk:${suffix}`)
    .text('← Назад', `p:c:${suffix}`);

  return { text, keyboard };
}

export function renderNicknameScreen(
  nickname: string | null,
  notice?: string,
  registeredCount?: number,
): RenderedPanel {
  const sections = [
    notice ?? '',
    '🎭 Игровой ник',
    `Текущий ник: ${nickname ?? 'не задан (используется имя Telegram)'}`,
    registeredCount !== undefined ? `Активных записей на игры: ${registeredCount}` : '',
    'Используется для новых записей. Прошлые списки не меняются.',
  ].filter(Boolean);

  const keyboard = new InlineKeyboard().text('✏️ Изменить ник', 'p:nick:edit');

  if (nickname) {
    keyboard.row().text('🗑 Удалить ник', 'p:nick:del');
  }

  if (registeredCount !== undefined) {
    keyboard.row().text(`✅ Мои записи (${registeredCount})`, 'p:my:0');
  }

  keyboard.row().text('← Меню игрока', 'p:home');

  return {
    text: sections.join('\n\n'),
    keyboard,
  };
}

export function renderNicknamePrompt(errorNotice?: string): RenderedPanel {
  const sections = [
    errorNotice ? `⚠️ ${errorNotice}` : '',
    '✏️ Изменение игрового ника',
    'Пришлите новый игровой ник одним сообщением (от 1 до 40 символов).',
    'Используется для новых записей. Прошлые списки не меняются.',
  ].filter(Boolean);

  return {
    text: sections.join('\n\n'),
    keyboard: new InlineKeyboard().text('✖ Отмена', 'p:nick:cancel'),
  };
}

export function renderNicknameDeleteConfirm(nickname: string): RenderedPanel {
  return {
    text: [
      '🗑 Удалить игровой ник?',
      `Текущий ник: ${nickname}`,
      'После удаления для новых записей будет использоваться ваше имя в Telegram.',
    ].join('\n\n'),
    keyboard: new InlineKeyboard().text('🗑 Удалить', 'p:nick:delok').text('← Назад', 'p:nick'),
  };
}

export function renderPlayerHelp(): RenderedPanel {
  const text = [
    '❓ Как пользоваться Soulful Bot',
    [
      '• Записывайтесь на игры кнопками под постом в чате или в разделе «Ближайшие игры».',
      '• Кнопки «➕ +1» и «➖ -1» добавляют или убирают вашего гостя.',
      '• В карточке каждой игры указаны адрес, паркинг, стоимость и оплата.',
      '• В разделе «Игровой ник» (/profile) можно задать имя для новых записей.',
      '• Быстрые команды: /start, /events, /profile, /help.',
    ].join('\n'),
  ].join('\n\n');

  return {
    text,
    keyboard: new InlineKeyboard().text('← Назад', 'p:home'),
  };
}
