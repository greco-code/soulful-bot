export class DraftInputError extends Error {}

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new DraftInputError('Нужен JSON-объект.');
  }

  return value as Record<string, unknown>;
}

export function keys(value: Record<string, unknown>, allowed: string[]): void {
  if (Object.keys(value).some((key) => !allowed.includes(key))) {
    throw new DraftInputError('Неизвестное поле.');
  }
}

export function text(value: unknown, field: string, maximum = 500, empty = false): string {
  if (typeof value !== 'string' || (!empty && !value.trim()) || value.length > maximum) {
    throw new DraftInputError(`Укажите ${field} (до ${maximum} символов).`);
  }

  return value.trim();
}

export function integer(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 2147483647) {
    throw new DraftInputError(`Укажите положительное целое ${field}.`);
  }

  return value;
}

export function positiveId(value: string): number {
  const id = Number(value);

  if (!/^\d+$/.test(value) || !Number.isSafeInteger(id) || id < 1) {
    throw new Error('Некорректный ID');
  }

  return id;
}
