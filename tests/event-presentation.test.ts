import {
  renderEvent,
  renderAnnouncement,
  resolveSettings,
  type EventSnapshot,
} from '../src/services/eventDraftValues';
import {
  defaultEventTemplate,
  defaultAnnouncementTemplate,
  settingsSummary,
  venueSummary,
} from '../src/services/eventPresentation';

const snapshot: EventSnapshot = {
  presentationVersion: 2,
  venue: {
    name: 'Test Hall',
    address: '1 Test Road',
    parking: 'Visitor parking',
    contact: '@test_contact',
    aliases: [],
    defaults: {},
  },
  settings: {
    startTime: '17:00',
    endTime: '22:00',
    price: 20,
    currency: 'CAD',
    payment: 'Synthetic payment instructions',
    min: 12,
    max: 20,
    template: defaultEventTemplate,
    announcementTemplate: defaultAnnouncementTemplate,
  },
  date: '2026-10-11',
  endDate: '2026-10-11',
  startsAt: '2026-10-11T21:00:00.000Z',
  endsAt: '2026-10-12T02:00:00.000Z',
};

it('renders example-like Russian sections from saved facts, with no invented payment or deadline', () => {
  const result = renderEvent(snapshot);

  expect(result).toContain('Следующий игровой вечер состоится 11 октября 2026!');
  expect(result).toContain('🗓 воскресенье, 11 октября 2026');
  expect(result).toContain('🕐 17:00–22:00 (Toronto)');
  expect(result).toContain('📍 Локация: Test Hall\nАдрес: 1 Test Road');
  expect(result).toContain('💰 Стоимость: 20 CAD');
  expect(result).toContain('🚗 Паркинг: Visitor parking');
  expect(result).toContain('💳 Оплата:\nSynthetic payment instructions');
  expect(result).toContain('👥 Минимум участников: 12. Максимум: 20.');
  expect(result).not.toMatch(/High Park|soulfulmafia|пятниц|Предварительный состав/);
});

it('omits empty parking/contact and prints one date for a same-day interval', () => {
  const result = renderEvent({
    ...snapshot,
    settings: { ...snapshot.settings, template: '' },
    venue: { ...snapshot.venue, parking: '', contact: '' },
  });

  expect(result).not.toMatch(/🚗|Контакт/);
  expect(result.match(/11 октября/g)).toHaveLength(1);
  expect(result).not.toContain('2026-10-11');
});

it('shows both full dates for an overnight interval including the year boundary', () => {
  const result = renderEvent({
    ...snapshot,
    date: '2026-12-31',
    endDate: '2027-01-01',
    settings: { ...snapshot.settings, startTime: '22:00', endTime: '02:00', template: '' },
  });

  expect(result).toContain('31 декабря 2026');
  expect(result).toContain('1 января 2027');
  expect(result).toContain('22:00–02:00 (Toronto)');
});

it('preserves old snapshot rendering and custom template placeholder semantics', () => {
  const { presentationVersion: _version, ...legacy } = snapshot;

  const custom = {
    ...legacy,
    settings: {
      ...snapshot.settings,
      template: '<{{venue}}> {{date}}',
      announcementTemplate: 'Custom {{date}} {{venue}} {{startTime}}',
    },
  };

  expect(renderEvent(custom)).toContain('<Test Hall> 2026-10-11');
  expect(renderEvent(custom)).toContain(
    'Дата: 2026-10-11, 17:00 — 2026-10-11, 22:00 (America/Toronto)',
  );
  expect(renderEvent({ ...custom, presentationVersion: 2 })).toContain('<Test Hall> 2026-10-11');
  expect(renderAnnouncement({ ...custom, presentationVersion: 2 })).toBe(
    'Custom 2026-10-11 Test Hall 17:00',
  );
});

it('uses friendly default announcement dates and keeps interpolated user text literal', () => {
  expect(renderAnnouncement(snapshot)).toContain('воскресенье, 11 октября 2026');

  const result = renderEvent({
    ...snapshot,
    venue: { ...snapshot.venue, name: '<Hall>{{date}} & friends' },
  });

  expect(result).toContain('<Hall>{{date}} & friends');
  expect(result).not.toContain('&lt;');
});

it('provides neutral defaults only when templates are omitted and labels settings/venues without JSON', () => {
  const {
    template: _template,
    announcementTemplate: _announcement,
    ...settings
  } = snapshot.settings;

  expect(resolveSettings(settings, {}, {}).template).toBe(defaultEventTemplate);
  expect(resolveSettings(settings, {}, { template: '' }).template).toBe('');
  expect(settingsSummary({ startTime: '17:00', announcementLink: false, price: 0 })).toContain(
    '🕐 Начало (HH:mm): 17:00',
  );
  expect(settingsSummary({ announcementLink: false })).toContain('Ссылка в анонсе: нет');
  expect(
    venueSummary({ ...snapshot.venue, aliases: ['hall'], defaults: { startTime: '18:00' } }),
  ).toContain('Альтернативные названия: hall');
  expect(venueSummary(snapshot.venue)).not.toContain('"defaults"');
});
