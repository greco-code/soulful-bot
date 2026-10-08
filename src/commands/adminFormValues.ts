import { DraftInputError, parseSettings, text } from '../services/eventDraftValues';
import type { AdminForm } from '../services/adminSessionService';

export const settingLabels: Record<string, string> = {
  startTime: 'Начало (HH:mm)',
  endTime: 'Конец (HH:mm)',
  price: 'Стоимость',
  currency: 'Валюта',
  payment: 'Оплата',
  min: 'Минимум',
  max: 'Максимум',
  template: 'Шаблон события',
  announcementTemplate: 'Текст анонса',
  announcementLink: 'Ссылка в анонсе',
};

export const eventLabels: Record<string, string> = {
  venue: 'Площадка',
  date: 'Дата (YYYY-MM-DD)',
  endDate: 'Дата окончания',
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
    return { ...venueLabels, ...settingLabels };
  }

  if (form.kind === 'org_create') {
    return { name: 'Название организации', adminId: 'Первый администратор' };
  }

  return { userId: 'Telegram ID администратора' };
}

export function applyFormInput(form: AdminForm, raw: string): AdminForm {
  const field = form.field;

  if (!field || !Object.prototype.hasOwnProperty.call(formLabels(form), field)) {
    throw new DraftInputError('Выберите поле кнопкой.');
  }

  const values = { ...form.values };

  if (Object.prototype.hasOwnProperty.call(settingLabels, field)) {
    if (field === 'announcementLink') {
      throw new DraftInputError('Используйте переключатель.');
    }

    const value = ['price', 'min', 'max'].includes(field) ? Number(raw) : raw;
    const patch = parseSettings({ [field]: value });

    if (form.kind === 'defaults') {
      Object.assign(values, patch);
    } else {
      const holder = form.kind === 'venue' ? 'defaults' : 'settings';

      values[holder] = {
        ...(typeof values[holder] === 'object' && values[holder] !== null ? values[holder] : {}),
        ...patch,
      };
    }
  } else if (['adminId', 'userId'].includes(field)) {
    if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
      throw new DraftInputError('Нужен числовой Telegram ID.');
    }

    values[field] = Number(raw);
  } else if (field === 'aliases') {
    values.aliases = raw === '-' ? [] : raw.split(',').map((name) => text(name, 'название', 100));
  } else {
    values[field] = text(
      raw === '-' ? '' : raw,
      field,
      field === 'registrationText' ? 2500 : field === 'date' || field === 'endDate' ? 10 : 500,
      ['parking', 'contact', 'registrationText'].includes(field),
    );

    if (field === 'date') {
      values.endDate = values.date;
    }
  }

  return { ...form, field: null, values, draftId: undefined, reviewed: false };
}
