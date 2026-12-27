import { DraftInputError, object, text } from '../../../utils/input';
import {
  parseSettings,
  resolveEventDate,
  russianFieldName,
  torontoDate,
  torontoInstant,
  validateSchedule,
} from '../../events/eventDraftValues';
import type { Settings } from '../../events/eventDraftValues';
import type { AdminForm } from '../adminSessionService';

import { settingLabels } from '../../events/eventPresentation';
import { nextFutureTimePreset } from './quickSchedule';

export { settingLabels } from '../../events/eventPresentation';

export const eventLabels: Record<string, string> = {
  venue: '📍 Площадка',
  date: '🗓 Дата',
  endDate: '🗓 Дата окончания',
  registrationId: 'Чат регистрации',
  registrationText: 'Полный текст регистрации',
  ...settingLabels,
  notifications: 'Уведомления события',
  pins: 'Закрепление постов',
};

export const venueLabels: Record<string, string> = {
  name: 'Название',
  aliases: 'Альтернативные названия (через запятую)',
  address: 'Адрес',
  parking: 'Паркинг',
  contact: 'Контакт',
};

export function formFieldHint(field: string): string {
  const hints: Record<string, string> = {
    date: 'Форматы: 18.10, 18.10.2026 или 2026-10-18. Без года выбирается ближайшая дата; год будет показан перед публикацией.',
    endDate:
      'Например, 19.10 или 19.10.2026. Обычно игра заканчивается в день начала; другую дату укажите для ночной игры.',
    startTime:
      'Время начала (например, 6:00 PM или 18:00). Можно сразу ввести интервал, например 6:00 PM–10:00 PM или 18:00–22:00.',
    endTime: 'Время окончания (например, 10:00 PM или 22:00).',
    currency: 'Трёхбуквенный код валюты, например CAD или USD.',
    price: 'Сумма без символа валюты, например 20 (или 0 для бесплатной игры).',
    min: 'Минимальное число участников для проведения игры (от 1 до 500, не больше максимума).',
    max: 'Максимальное число участников, включая гостей (от 1 до 500, не меньше минимума).',
    payment:
      'Например: перевод на email@example.com. Необязательные переменные: {{price}}, {{currency}}.',
    template:
      'Вводный текст в начале поста регистрации (дата, время, адрес и стоимость подставляются автоматически ниже).\nНеобязательные переменные: {{date}}, {{venue}}.\nОтправьте «-» или нажмите кнопку ниже, чтобы вернуть стандартный текст.',
    announcementTemplate:
      'Необязательные переменные: {{date}}, {{startTime}}, {{venue}}, {{address}}.\nОтправьте «-» или нажмите кнопку ниже, чтобы вернуть стандартный текст анонса.',
    parking: 'Отправьте «-», чтобы убрать инструкции парковки.',
    contact: 'Отправьте «-», чтобы убрать контакт.',
    registrationText: 'Отправьте «-», чтобы использовать автоматический текст регистрации.',
    aliases: 'Названия через запятую. Отправьте «-», чтобы убрать альтернативные названия.',
    userId: 'Числовой Telegram ID пользователя (узнать можно, например, через @userinfobot).',
    playerName: 'Имя или ник игрока, который будет добавлен в список участников вручную.',
    query:
      'Введите дату (18.10, 18.10.2026, 2026-10-18), название площадки или слово из описания игры.',
  };

  return hints[field] ?? '';
}

export function requiresFutureSchedule(form: AdminForm): boolean {
  return form.requireFuture ?? form.kind === 'event';
}

export function formLabels(form: AdminForm): Record<string, string> {
  if (form.kind === 'event' || form.kind === 'edit') {
    return form.kind === 'edit'
      ? Object.fromEntries(
          Object.entries(eventLabels).filter(
            ([key]) => key !== 'registrationId' && key !== 'notifications' && key !== 'pins',
          ),
        )
      : eventLabels;
  }

  if (form.kind === 'defaults') {
    return settingLabels;
  }

  if (form.kind === 'venue') {
    return { ...venueLabels, startTime: settingLabels.startTime, endTime: settingLabels.endTime };
  }

  if (form.kind === 'org_create') {
    return { name: 'Название клуба', adminId: 'Первый администратор' };
  }

  if (form.kind === 'event_search') {
    return { query: 'Дата, площадка или текст описания' };
  }

  if (form.kind === 'player_add') {
    return { playerName: 'Имя игрока' };
  }

  if (form.kind === 'broadcast') {
    return { body: 'Текст сообщения в общий чат' };
  }

  if (form.kind === 'bind_wizard') {
    return { name: 'Название чата или темы' };
  }

  return { userId: 'Telegram ID администратора' };
}

export const advancedGroupFields: Record<'pricing' | 'limits' | 'delivery', string[]> = {
  pricing: ['price', 'currency', 'payment'],
  limits: ['min', 'max', 'endDate', 'template', 'registrationText'],
  delivery: ['announcementTemplate', 'announcementLink', 'notifications', 'pins'],
};

export function visibleFormLabels(
  form: AdminForm,
  multipleDestinations = false,
): Record<string, string> {
  const labels = formLabels(form);

  if (!['event', 'edit', 'defaults'].includes(form.kind)) {
    return labels;
  }

  if (form.kind === 'defaults') {
    const basicDefaults = ['price', 'payment', 'min', 'max', 'startTime', 'endTime'];

    return Object.fromEntries(
      Object.entries(labels).filter(([key]) =>
        form.advanced ? !basicDefaults.includes(key) : basicDefaults.includes(key),
      ),
    );
  }

  if (form.advanced && form.advancedGroup && form.advancedGroup !== 'menu') {
    const allowed = advancedGroupFields[form.advancedGroup];

    return Object.fromEntries(Object.entries(labels).filter(([key]) => allowed.includes(key)));
  }

  const basic = [
    'venue',
    'date',
    'startTime',
    'endTime',
    ...(multipleDestinations ? ['registrationId'] : []),
  ];

  return Object.fromEntries(
    Object.entries(labels).filter(([key]) =>
      form.advanced ? !basic.includes(key) : basic.includes(key),
    ),
  );
}

type Hours = Partial<Pick<Settings, 'startTime' | 'endTime'>>;

export function formHours(
  form: AdminForm,
  defaults: Partial<Settings>,
  venues: { id: number; name: string; defaults: Partial<Settings> }[],
): Hours {
  const values = form.values;

  const explicit =
    form.kind === 'defaults' ? values : values[form.kind === 'venue' ? 'defaults' : 'settings'];

  const settings = object(explicit ?? {});

  const venue =
    form.kind === 'event' || form.kind === 'edit'
      ? venues.find((row) =>
          values.venueId !== undefined ? row.id === values.venueId : row.name === values.venue,
        )
      : undefined;

  return parseSettings({
    startTime: settings.startTime ?? venue?.defaults.startTime ?? defaults.startTime,
    endTime: settings.endTime ?? venue?.defaults.endTime ?? defaults.endTime,
  });
}

export function applyFormInput(
  form: AdminForm,
  raw: string,
  hours: Hours = {},
  now = new Date(Date.now()),
  defaults: Partial<Settings> = {},
): AdminForm {
  const field = form.field;

  if (!field || !Object.prototype.hasOwnProperty.call(formLabels(form), field)) {
    throw new DraftInputError('Выберите поле кнопкой.');
  }

  const trimmed = raw.trim();
  const values = { ...form.values };

  if (Object.prototype.hasOwnProperty.call(settingLabels, field)) {
    if (field === 'announcementLink') {
      throw new DraftInputError('Используйте переключатель.');
    }

    if (trimmed === '-' && ['template', 'announcementTemplate'].includes(field)) {
      if (form.kind === 'defaults') {
        values[field] = null;
      } else {
        const holder = form.kind === 'venue' ? 'defaults' : 'settings';
        const nextHolder = { ...object(values[holder] ?? {}) };

        delete nextHolder[field];
        values[holder] = nextHolder;
      }
    } else {
      let patch: Partial<Settings>;

      const intervalMatch =
        field === 'startTime' ? /^(\d{2}:\d{2})\s*[-–—]\s*(\d{2}:\d{2})$/.exec(trimmed) : null;

      if (intervalMatch) {
        patch = parseSettings({ startTime: intervalMatch[1], endTime: intervalMatch[2] });
      } else {
        const value = ['price', 'min', 'max'].includes(field) ? Number(trimmed) : raw;

        patch = parseSettings({ [field]: value });
      }

      if (form.kind === 'defaults') {
        Object.assign(values, patch);
      } else {
        const holder = form.kind === 'venue' ? 'defaults' : 'settings';

        values[holder] = {
          ...(typeof values[holder] === 'object' && values[holder] !== null ? values[holder] : {}),
          ...patch,
        };
      }

      if (field === 'min' || field === 'max') {
        const merged =
          form.kind === 'defaults'
            ? { ...defaults, ...values }
            : {
                ...defaults,
                ...object(values[form.kind === 'venue' ? 'defaults' : 'settings'] ?? {}),
              };

        const effectiveMin = typeof merged.min === 'number' ? merged.min : undefined;
        const effectiveMax = typeof merged.max === 'number' ? merged.max : undefined;

        if (
          effectiveMin !== undefined &&
          effectiveMax !== undefined &&
          effectiveMin > effectiveMax
        ) {
          throw new DraftInputError(
            `Минимум (${effectiveMin}) не может превышать максимум (${effectiveMax}).`,
          );
        }
      }
    }
  } else if (['adminId', 'userId'].includes(field)) {
    if (!/^[1-9]\d*$/.test(trimmed) || !Number.isSafeInteger(Number(trimmed))) {
      throw new DraftInputError('Нужен числовой Telegram ID.');
    }

    values[field] = Number(trimmed);
  } else if (field === 'aliases') {
    values.aliases =
      trimmed === '-' ? [] : raw.split(',').map((name) => text(name, 'название', 100));
  } else if (field === 'date' || field === 'endDate') {
    if (field === 'endDate' && typeof values.date !== 'string') {
      throw new DraftInputError('Сначала укажите дату начала.');
    }

    values[field] = resolveEventDate(
      trimmed,
      field === 'endDate' ? String(values.date) : torontoDate(now),
    );

    if (field === 'date') {
      values.endDate = values.date;
    }
  } else {
    values[field] = text(
      trimmed === '-' ? '' : raw,
      russianFieldName(field),
      field === 'registrationText' ? 2500 : field === 'name' ? 100 : 500,
      ['parking', 'contact', 'registrationText'].includes(field),
    );
  }

  if (
    (form.kind === 'event' || form.kind === 'edit') &&
    ['date', 'endDate', 'startTime', 'endTime'].includes(field)
  ) {
    const settings = object(values.settings ?? {});
    const requireFuture = requiresFutureSchedule(form);

    const { startTime, endTime } = parseSettings({
      startTime: settings.startTime ?? hours.startTime,
      endTime: settings.endTime ?? hours.endTime,
    });

    if (typeof values.date === 'string' && startTime) {
      const startsAt = torontoInstant(values.date, startTime);

      const endsAt = endTime
        ? torontoInstant(typeof values.endDate === 'string' ? values.endDate : values.date, endTime)
        : undefined;

      if (endsAt) {
        validateSchedule(startsAt, endsAt, requireFuture, now.getTime());
      } else if (requireFuture && Date.parse(startsAt) <= now.getTime()) {
        throw new DraftInputError(
          'Начало должно быть в будущем. Укажите другую дату или время начала.',
        );
      }
    }
  }

  return { ...form, field: null, values, draftId: undefined, reviewed: false, dirty: true };
}

export function applyQuickDate(
  form: AdminForm,
  isoDate: string,
  hours: Hours = {},
  now = new Date(Date.now()),
): AdminForm {
  if (form.kind !== 'event' && form.kind !== 'edit') {
    throw new DraftInputError('Выбор даты доступен только для игры.');
  }

  const requireFuture = requiresFutureSchedule(form);
  const validated = resolveEventDate(isoDate, torontoDate(now));
  const values: Record<string, unknown> = { ...form.values, date: validated, endDate: validated };
  const settings = { ...object(values.settings ?? {}) };

  let { startTime, endTime } = parseSettings({
    startTime: settings.startTime ?? hours.startTime,
    endTime: settings.endTime ?? hours.endTime,
  });

  if (requireFuture && startTime) {
    let startsAtMs = Number.NaN;

    try {
      startsAtMs = Date.parse(torontoInstant(validated, startTime));
    } catch {
      startsAtMs = Number.NaN;
    }

    if (!Number.isFinite(startsAtMs) || startsAtMs <= now.getTime()) {
      const nextPreset = nextFutureTimePreset(validated, now);

      if (nextPreset) {
        startTime = nextPreset.startTime;
        endTime = nextPreset.endTime;
        settings.startTime = nextPreset.startTime;
        settings.endTime = nextPreset.endTime;
        values.settings = settings;
      }
    }
  }

  if (startTime) {
    const startsAt = torontoInstant(validated, startTime);
    const endsAt = endTime ? torontoInstant(validated, endTime) : undefined;

    if (endsAt) {
      validateSchedule(startsAt, endsAt, requireFuture, now.getTime());
    } else if (requireFuture && Date.parse(startsAt) <= now.getTime()) {
      throw new DraftInputError(
        'Начало должно быть в будущем. Выберите другую дату или измените время начала.',
      );
    }
  }

  return { ...form, field: null, values, draftId: undefined, reviewed: false, dirty: true };
}

export function applyQuickTime(
  form: AdminForm,
  startTime: string,
  endTime: string,
  now = new Date(Date.now()),
): AdminForm {
  const patch = parseSettings({ startTime, endTime });
  const values = { ...form.values };

  if (form.kind === 'defaults') {
    Object.assign(values, patch);
  } else {
    const holder = form.kind === 'venue' ? 'defaults' : 'settings';

    values[holder] = {
      ...(typeof values[holder] === 'object' && values[holder] !== null ? values[holder] : {}),
      ...patch,
    };
  }

  if ((form.kind === 'event' || form.kind === 'edit') && typeof values.date === 'string') {
    const startsAt = torontoInstant(values.date, startTime);

    const endsAt = torontoInstant(
      typeof values.endDate === 'string' ? values.endDate : values.date,
      endTime,
    );

    validateSchedule(startsAt, endsAt, requiresFutureSchedule(form), now.getTime());
  }

  return { ...form, field: null, values, draftId: undefined, reviewed: false, dirty: true };
}
