import { parseEventIntent } from '../src/ai/eventIntent';

const query = {
  action: 'attendance_query',
  attendanceQuery: { kind: 'summary', page: 0 },
  eventRef: 'E1',
  venueRef: null,
  date: null,
  endDate: null,
  startTime: null,
  endTime: null,
  missing: null,
};

it('accepts bounded typed queries and rejects identity/SQL or mixed mutation fields', () => {
  expect(parseEventIntent(query)).toEqual(query);
  expect(() =>
    parseEventIntent({ ...query, attendanceQuery: { kind: 'history', page: -1 } }),
  ).toThrow();
  expect(() =>
    parseEventIntent({ ...query, attendanceQuery: { kind: 'roster', page: 0, userId: 123 } }),
  ).toThrow();
  expect(() => parseEventIntent({ ...query, attendance: { kind: 'register' } })).toThrow();
});

import { showRoster, showHistory } from '../src/features/events/commands/eventDiscovery';
import { eventDiscovery } from '../src/features/events/eventDiscovery';
import { organisations } from '../src/features/organisations/organisations';
import { context, message } from './fixtures';

it.each(['roster', 'history'])(
  'checks actual Telegram group visibility before loading %s names',
  async (kind) => {
    const { ctx } = context({ update_id: 1, message: { ...message, text: 'Names' } });

    ctx.destination = { ...ctx.destination!, purposes: ['admin'], is_private: true };
    jest.mocked(organisations.canManage).mockResolvedValue(true);
    jest.spyOn(ctx.api, 'getChat').mockResolvedValue({
      id: message.chat.id,
      type: 'supergroup',
      title: 'Admins',
      active_usernames: ['public_alias'],
      accent_color_id: 0,
      max_reaction_count: 0,
    });

    await expect(kind === 'roster' ? showRoster(ctx, 7) : showHistory(ctx, 7)).rejects.toThrow(
      'публичной',
    );
    expect(eventDiscovery.event).not.toHaveBeenCalled();
    expect(eventDiscovery.roster).not.toHaveBeenCalled();
    expect(eventDiscovery.history).not.toHaveBeenCalled();
  },
);

it('rejects mixed query/mutation data and arbitrary filters rather than broadening the requested scope', () => {
  expect(() => parseEventIntent({ ...query, settingsPatch: { price: 0 } })).toThrow();
  expect(() =>
    parseEventIntent({ ...query, attendanceQuery: { kind: 'history', page: 0, name: 'Vesper' } }),
  ).toThrow();
  expect(() => parseEventIntent({ ...query, date: '2099-01-01' })).toThrow();
});
