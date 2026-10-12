import { DraftInputError, object, keys, text, integer, positiveId } from '../src/utils/input';

it('keeps object validation and unknown-field rejection explicit without inventing fallback data', () => {
  const input = { name: 'Hall', nested: { price: 0 } };

  expect(object(input)).toBe(input);
  expect(keys(input, ['name', 'nested'])).toBeUndefined();
  expect(() => keys(input, ['name'])).toThrow('Неизвестное поле.');

  for (const invalid of [null, undefined, [], 'name', 1, false]) {
    expect(() => object(invalid)).toThrow(DraftInputError);
    expect(() => object(invalid)).toThrow('Нужен JSON-объект.');
  }
});

it('preserves text trimming, optional emptiness and the original input-length limit', () => {
  expect(text(' Hall ', 'name', 6)).toBe('Hall');
  expect(text('  ', 'name', 2, true)).toBe('');
  expect(text('😀', 'name', 2)).toBe('😀');

  for (const invalid of ['', '  ', 'long name', null, 42]) {
    expect(() => text(invalid, 'name', 6)).toThrow('Укажите name (до 6 символов).');
  }

  expect(() => text(' Hall ', 'name', 4)).toThrow(DraftInputError);
  expect(() => text('😀', 'name', 1)).toThrow(DraftInputError);
});

it('preserves distinct numeric-setting and Telegram-ID ranges and error contracts', () => {
  for (const value of [1, 2147483647]) {
    expect(integer(value, 'count')).toBe(value);
  }

  for (const invalid of [0, -1, 1.5, 2147483648, NaN, Infinity, '1']) {
    expect(() => integer(invalid, 'count')).toThrow('Укажите положительное целое count.');
  }

  expect(positiveId('001')).toBe(1);
  expect(positiveId('9007199254740991')).toBe(Number.MAX_SAFE_INTEGER);

  for (const invalid of ['0', '-1', '+1', ' 1', '1.5', '1e2', 'NaN', '9007199254740992']) {
    expect(() => positiveId(invalid)).toThrow('Некорректный ID');
  }
});
