import { DraftInputError } from '../../utils/input';
import type { EventIntent } from '../../ai/eventIntent';
import { AiError } from '../../ai/eventIntent';
import type { EventDraftService } from './eventDraftService';
import { normalizeCurrencyPatch } from './nlEventParser';

type Configuration = Awaited<ReturnType<EventDraftService['configuration']>>;

// Provider proposals contain changes only. Saved private text is merged locally.
export function configurationChange(
  intent: EventIntent,
  saved: Configuration,
  request: string,
): {
  kind: 'venue' | 'defaults';
  values: Record<string, unknown>;
  question?: string;
} {
  if (intent.eventRef || intent.date || intent.endDate || intent.startTime || intent.endTime) {
    throw new AiError('ai_invalid_response');
  }

  if (intent.action === 'update_defaults') {
    if (intent.venueRef || intent.venuePatch) {
      throw new AiError('ai_invalid_response');
    }

    const values = normalizeCurrencyPatch(intent.settingsPatch ?? {}, request);

    exactText(values, request);

    return {
      kind: 'defaults',
      values,
      ...(Object.keys(values).length
        ? {}
        : {
            question:
              'Какие общие настройки изменить? Укажите новое значение стоимости, оплаты, лимитов или текста.',
          }),
    };
  }

  if (intent.action !== 'save_venue' || intent.settingsPatch) {
    throw new AiError('ai_invalid_response');
  }

  const existing = intent.venueRef
    ? saved.venues.slice(0, 40)[Number(intent.venueRef.slice(1)) - 1]
    : undefined;

  if (intent.venueRef && !existing) {
    throw new DraftInputError('Площадка не найдена. Укажите уникальное сохранённое название.');
  }

  const patch = intent.venuePatch ?? {};

  exactText(patch, request);

  if (existing && patch.name && patch.name !== existing.name) {
    throw new DraftInputError(
      'Переименование площадки пока недоступно. Измените её адрес, инструкции или время.',
    );
  }

  if (
    !existing &&
    patch.name &&
    saved.venues.some((venue) =>
      [venue.name, ...venue.aliases].some(
        (name) => name.toLocaleLowerCase('en-CA') === patch.name!.toLocaleLowerCase('en-CA'),
      ),
    )
  ) {
    throw new DraftInputError(
      'Такая площадка уже сохранена. Укажите, что изменить в существующей площадке.',
    );
  }

  const { startTime, endTime, inheritHours, ...details } = patch;

  const { id: _id, ...base } = existing ?? {
    id: 0,
    name: '',
    address: '',
    aliases: [],
    parking: '',
    contact: '',
    defaults: {},
  };

  const defaults = {
    ...base.defaults,
    ...(startTime ? { startTime } : {}),
    ...(endTime ? { endTime } : {}),
  };

  for (const hour of inheritHours ?? []) {
    if (patch[hour] !== undefined) {
      throw new AiError('ai_invalid_response');
    }

    delete defaults[hour];
  }

  const values = {
    ...base,
    ...details,
    defaults,
  };

  const question = !values.name
    ? 'Как назвать новую площадку?'
    : !values.address
      ? 'Укажите адрес новой площадки.'
      : existing && !Object.keys(patch).length
        ? 'Что изменить в площадке: адрес, парковку, контакт или время?'
        : undefined;

  return { kind: 'venue', values, ...(question ? { question } : {}) };
}

export function exactText(values: Record<string, unknown>, request: string): void {
  for (const key of [
    'name',
    'address',
    'parking',
    'contact',
    'payment',
    'template',
    'announcementTemplate',
    'registrationText',
    'aliases',
  ]) {
    const value = values[key];
    const texts = typeof value === 'string' ? [value] : Array.isArray(value) ? value : [];

    for (const text of texts) {
      if (
        typeof text !== 'string' ||
        (text
          ? !request.includes(text)
          : !/(clear|remove|empty|очист|убер|удал|пуст)/i.test(request))
      ) {
        throw new DraftInputError(
          'Новый текст должен быть указан явно. Пришлите точный адрес, инструкции, реквизиты или шаблон без изменений.',
        );
      }
    }
  }
}
