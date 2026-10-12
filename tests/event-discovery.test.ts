import { eventsCommand, discoveryCallback } from '../src/features/events/commands/eventDiscovery';
import { eventIdCommand } from '../src/features/attendance/commands/history';
import { eventDiscovery } from '../src/features/events/eventDiscovery';
import { eventLabel } from '../src/features/events/eventDiscoveryValues';
import { publicationReport } from '../src/features/delivery/publicationValues';
import { context, callback, message, destination } from './fixtures';
import type { EventCard } from '../src/features/events/eventDiscoveryService';

const card: EventCard = {
  revision: 0,
  id: 7,
  starts_at: new Date('2099-10-04T21:00Z'),
  ends_at: new Date('2099-10-05T02:00Z'),
  venue: 'High Park',
  description: '<b>Evening</b>',
  max_attendees: 12,
  attendance: 4,
  registration_deleted: false,
};

beforeEach(() => {
  jest.mocked(eventDiscovery.list).mockResolvedValue([card]);
  jest.mocked(eventDiscovery.event).mockResolvedValue(card);
  jest
    .mocked(eventDiscovery.mapping)
    .mockResolvedValue({ event_id: null, draft_id: null, search: 'High Park' });
});

it('lists ten labelled choices and navigation, retaining search in the persisted card', async () => {
  jest
    .mocked(eventDiscovery.list)
    .mockResolvedValue(Array.from({ length: 11 }, (_, index) => ({ ...card, id: index + 1 })));

  const { ctx, telegram } = context({
    update_id: 1,
    message: { ...message, text: '/events High Park' },
  });

  ctx.destination = { ...destination, purposes: ['admin'] };
  await eventsCommand(ctx);
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'sendMessage',
    expect.objectContaining({ text: expect.stringContaining('High Park'), message_thread_id: 5 }),
    undefined,
  );
  const text = JSON.stringify(telegram.mock.calls);

  expect(text).not.toContain(',[],');
  expect(text).not.toContain('\"inline_keyboard\":[[]');
  expect(text).toContain('ev:card:10');
  expect(text).not.toContain('ev:card:11');
  expect(text).toContain('ev:list:0:1');
  expect(eventDiscovery.saveCard).toHaveBeenCalledWith(
    expect.objectContaining({ actorId: 123, topicId: 5 }),
    99,
    null,
    null,
    'High Park',
    { past: false, page: 0, search: 'High Park' },
  );
});

it('event_id without a reply opens selection and date searches remain unambiguous choices', async () => {
  const { ctx } = context({ update_id: 1, message: { ...message, text: '/event_id' } });

  await eventIdCommand(ctx);
  expect(eventDiscovery.list).toHaveBeenCalledWith(
    expect.objectContaining({ actorId: 123 }),
    false,
    0,
    '',
  );
  const date = context({ update_id: 2, message: { ...message, text: '/events 2099-10-04' } });

  await eventsCommand(date.ctx);
  expect(eventDiscovery.list).toHaveBeenLastCalledWith(expect.anything(), false, 0, '2099-10-04');
});

it('navigation uses the trusted mapping search and originating actor/source', async () => {
  const { ctx } = callback('ev:list:0:1');

  await discoveryCallback(ctx);
  expect(eventDiscovery.mapping).toHaveBeenCalledWith(
    { organisationId: 1, actorId: 123, chatId: -100123, topicId: 5 },
    10,
    true,
  );
  expect(eventDiscovery.list).toHaveBeenCalledWith(expect.anything(), false, 1, 'High Park');
});

it('returns from an event to its persisted search, past view and page after restart', async () => {
  jest.mocked(eventDiscovery.mapping).mockResolvedValue({
    event_id: 7,
    draft_id: null,
    search: '',
    list_position: { past: true, page: 2, search: 'High Park' },
  });
  const { ctx, telegram } = callback('ev:return');

  await discoveryCallback(ctx);
  expect(eventDiscovery.list).toHaveBeenCalledWith(expect.anything(), true, 2, 'High Park');
  const rendered = JSON.stringify(telegram.mock.calls);

  expect(rendered).toContain('Предыдущая');
  expect(rendered).toContain('Страница 3');
});

it('keeps event list context while navigating to the card and status', async () => {
  jest.mocked(eventDiscovery.mapping).mockResolvedValue({
    event_id: null,
    draft_id: null,
    search: 'Park',
    list_position: { past: false, page: 1, search: 'Park' },
  });
  const { ctx } = callback('ev:card:7');

  await discoveryCallback(ctx);
  expect(eventDiscovery.saveCard).toHaveBeenCalledWith(expect.anything(), 10, 7, null, '', {
    past: false,
    page: 1,
    search: 'Park',
  });
});

it('rejects forged/unowned card callbacks before event retrieval and always acknowledges', async () => {
  jest.mocked(eventDiscovery.mapping).mockResolvedValue(null);
  const { ctx, telegram } = callback('ev:card:7');

  await discoveryCallback(ctx);
  expect(eventDiscovery.event).not.toHaveBeenCalled();
  expect(eventDiscovery.list).not.toHaveBeenCalled();
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'answerCallbackQuery',
    expect.anything(),
    undefined,
  );
});

it('shows a plain-text event card with useful ID fallback, history and status buttons', async () => {
  const { ctx, telegram } = callback('ev:card:7');

  await discoveryCallback(ctx);
  const value = JSON.stringify(telegram.mock.calls);

  expect(value).toContain('ID события: 7');
  expect(value).toContain('High Park');
  expect(value).toContain('4/12');
  expect(value).toContain('ev:history:7:1:0');
  expect(value).toContain('Публикации');
  expect(value).not.toContain('Статус доставки');
  expect(value).not.toContain('parse_mode');
});

it('formats Toronto dates and handles undated legacy events without guessing', () => {
  expect(eventLabel(card)).toContain('17:00–22:00');
  expect(eventLabel({ ...card, starts_at: null, ends_at: null })).toContain('Дата не указана');
});

it('summarises sent deliveries while destination details remain available', () => {
  const status = {
    eventId: 7,
    deleted: false,
    destinations: [
      {
        id: '1',
        event_id: 7,
        organisation_id: 1,
        destination_id: 1,
        destination_name: 'Test group — Players',
        chat_id: '-1001',
        topic_id: 3,
        kind: 'registration' as const,
        body: 'Test',
        include_link: false,
        state: 'sent' as const,
        message_id: '9',
        error_code: null,
        retry_at: null,
      },
    ],
  };

  expect(publicationReport(status)).toContain('✅ Опубликовано');
  expect(publicationReport(status)).not.toContain('Test group');
  expect(publicationReport(status, true)).toContain('Test group — Players');
  expect(publicationReport(status, true)).not.toContain('тема 3');
});

it('labels an overnight event with the actual Toronto end date', () => {
  expect(eventLabel({ ...card, ends_at: new Date('2099-10-05T06:00Z') })).toContain(
    '5 октября, 02:00',
  );
});
