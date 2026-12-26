import { DraftInputError } from '../src/utils/input';
import { NotificationService } from '../src/features/delivery/notificationService';
import {
  personalMenu,
  personalCallback,
  personalText,
  personalEventCallback,
} from '../src/features/administration/commands/personalAdmin';
import {
  applyFormInput,
  formFieldHint,
} from '../src/features/administration/commands/adminFormValues';
import { adminSessions } from '../src/features/administration/adminSessions';
import type { AdminSession } from '../src/features/administration/adminSessionService';
import { eventDrafts } from '../src/features/events/eventDrafts';
import { organisations } from '../src/features/organisations/organisations';
import { eventDiscovery } from '../src/features/events/eventDiscovery';
import { context, user, botInfo, message } from './fixtures';

const session: AdminSession = {
  actor_id: '123',
  chat_id: '123',
  organisation_id: 1,
  token: 'abcd1234abcd1234',
  revision: 1,
  form: null,
  form_expires_at: null,
};

function privateContext(text = '/menu') {
  return context({
    update_id: 1,
    message: {
      message_id: 10,
      date: 0,
      chat: { id: 123, type: 'private', first_name: 'Test' },
      from: user,
      text,
    },
  });
}

function privateCallback(data: string) {
  return context({
    update_id: 1,
    callback_query: {
      id: 'cb',
      from: user,
      chat_instance: 'private',
      data,
      message: {
        message_id: 10,
        date: 0,
        chat: { id: 123, type: 'private', first_name: 'Test' },
        text: 'Menu',
      },
    },
  });
}

function groupContext(text = '/menu') {
  const fixture = context({
    update_id: 1,
    message: { ...message, text, reply_to_message: undefined },
  });

  fixture.ctx.destination = { ...fixture.ctx.destination!, purposes: ['admin'], is_private: true };

  return fixture;
}

beforeEach(() => {
  jest.mocked(adminSessions.load).mockResolvedValue({ ...session });
  jest.mocked(adminSessions.change).mockImplementation(async (old, patch) => ({
    ...old,
    organisation_id:
      patch.organisationId === undefined ? old.organisation_id : patch.organisationId,
    form: patch.form === undefined ? old.form : patch.form,
    event_list: patch.eventList === undefined ? old.event_list : patch.eventList,
    revision: old.revision + 1,
    token: 'newtoken12345678',
  }));
  jest.mocked(organisations.list).mockResolvedValue([
    { id: 1, name: 'Club A' },
    { id: 2, name: 'Club B' },
  ]);
  jest.mocked(organisations.canManage).mockResolvedValue(true);
  jest.mocked(organisations.isAppAdmin).mockResolvedValue(false);
  jest.mocked(adminSessions.people).mockResolvedValue([]);
  jest
    .mocked(eventDrafts.configuration)
    .mockResolvedValue({ revision: 0, defaults: {}, venues: [], destinations: [] });
});

it('refreshes the claimed menu after an invalid preview so correction buttons remain usable', async () => {
  const form = { kind: 'event' as const, field: null, values: { venue: 'Hall' } };

  jest
    .mocked(adminSessions.load)
    .mockResolvedValueOnce({ ...session, form })
    .mockResolvedValueOnce({ ...session, form, token: 'newtoken12345678', revision: 2 });
  jest.mocked(eventDrafts.prepare).mockRejectedValueOnce(new DraftInputError('Укажите дату.'));
  const { ctx, telegram } = privateCallback(`ui:${session.token}:preview`);

  await personalCallback(ctx);
  expect(JSON.stringify(telegram.mock.calls)).toContain('Укажите дату');
  expect(JSON.stringify(telegram.mock.calls)).toContain('ui:newtoken12345678:field:date');
  expect(JSON.stringify(telegram.mock.calls)).toContain('editMessageText');
});

it.each(['revoked', 'newer-session'])(
  'does not replace a panel on recovery after %s',
  async (reason) => {
    const form = { kind: 'event' as const, field: null, values: { venue: 'Hall' } };

    jest.mocked(adminSessions.load).mockResolvedValueOnce({ ...session, form });

    if (reason === 'newer-session') {
      jest.mocked(adminSessions.load).mockRejectedValueOnce(new DraftInputError('Меню устарело.'));
    } else {
      jest
        .mocked(adminSessions.load)
        .mockResolvedValueOnce({ ...session, form, token: 'newtoken12345678' });
      jest.mocked(organisations.canManage).mockResolvedValue(false);
    }

    jest.mocked(eventDrafts.prepare).mockRejectedValueOnce(new DraftInputError('Укажите дату.'));
    const { ctx, telegram } = privateCallback(`ui:${session.token}:preview`);

    await personalCallback(ctx);
    expect(JSON.stringify(telegram.mock.calls)).not.toContain('editMessageText');
  },
);

it('opens an organisation-bound group menu with inline controls and no private navigation', async () => {
  const group = { ...session, chat_id: '-100123', topic_id: 5 };

  jest.mocked(adminSessions.load).mockResolvedValue(group);
  const { ctx, telegram } = groupContext();

  await personalMenu(ctx);
  expect(adminSessions.load).toHaveBeenCalledWith(123, -100123, undefined, 5);
  expect(ctx.adminActor).toMatchObject({ chatId: -100123, topicId: 5, privateChat: false });
  const output = JSON.stringify(telegram.mock.calls);

  expect(output).toContain('Создать игру');
  expect(output).toContain('message_thread_id');
  expect(output).not.toContain('is_persistent');
  expect(output).not.toContain('Сменить организацию');
});

it('uses a single reply prompt message for a group field with Back/Cancel and persists its ID', async () => {
  const group = {
    ...session,
    chat_id: '-100123',
    topic_id: 5,
    form: { kind: 'event' as const, field: 'date', values: {} },
  };

  jest.mocked(adminSessions.load).mockResolvedValue(group);
  const { ctx, telegram } = privateCallback(`ui:${session.token}:resume`);

  Object.assign(ctx.callbackQuery!.message!, { chat: message.chat, message_thread_id: 5 });
  ctx.destination = { ...ctx.destination!, purposes: ['admin'], is_private: true };

  await personalCallback(ctx);
  const output = JSON.stringify(telegram.mock.calls);

  expect(telegram).not.toHaveBeenCalledWith(
    expect.anything(),
    'sendMessage',
    expect.anything(),
    undefined,
  );
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'editMessageText',
    expect.anything(),
    undefined,
  );
  expect(output).toContain('← Назад');
  expect(output).toContain('✖ Отмена');
  expect(adminSessions.rememberPrompt).toHaveBeenCalledWith(
    expect.objectContaining({ topic_id: 5 }),
    10,
  );
});

it.each(['chatter', 'other-admin', 'old-prompt', 'other-topic', 'other-bot'])(
  'ignores group input from %s',
  async (kind) => {
    const { ctx, telegram } = groupContext('18.10');

    ctx.adminSession = {
      ...session,
      chat_id: '-100123',
      topic_id: 5,
      input_message_id: 20,
      form: { kind: 'event', field: 'date', values: {} },
    };
    ctx.message!.reply_to_message = { ...message, message_id: 20, from: botInfo };

    if (kind === 'chatter') {
      ctx.message!.reply_to_message = undefined;
    }

    if (kind === 'other-admin') {
      ctx.message!.from = { ...user, id: 456 };
    }

    if (kind === 'old-prompt') {
      ctx.message!.reply_to_message!.message_id = 19;
    }

    if (kind === 'other-topic') {
      ctx.message!.message_thread_id = 6;
    }

    if (kind === 'other-bot') {
      ctx.message!.reply_to_message!.from = { ...botInfo, id: 998 };
    }

    const next = jest.fn();

    await personalText(ctx, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(adminSessions.change).not.toHaveBeenCalled();
    expect(telegram).not.toHaveBeenCalled();
  },
);

it('accepts the owning admin reply after restart and renders the next panel in its topic', async () => {
  const { ctx, telegram } = groupContext('18.10');

  ctx.adminSession = {
    ...session,
    chat_id: '-100123',
    topic_id: 5,
    input_message_id: 20,
    form: { kind: 'event', field: 'date', values: {} },
  };
  ctx.message!.reply_to_message = { ...message, message_id: 20, from: botInfo };
  const next = jest.fn();

  await personalText(ctx, next);
  expect(next).not.toHaveBeenCalled();
  expect(adminSessions.change).toHaveBeenCalledWith(expect.anything(), {
    form: expect.objectContaining({
      field: null,
      values: expect.objectContaining({ date: expect.stringMatching(/-10-18$/) }),
    }),
  });
  expect(JSON.stringify(telegram.mock.calls)).toContain('"message_thread_id":5');
});

it('rejects organisation switching from a group even for app admins', async () => {
  jest.mocked(organisations.isAppAdmin).mockResolvedValue(true);
  jest
    .mocked(adminSessions.load)
    .mockResolvedValue({ ...session, chat_id: '-100123', topic_id: 5 });
  const { ctx, telegram } = privateCallback(`ui:${session.token}:select:2`);

  Object.assign(ctx.callbackQuery!.message!, { chat: message.chat, message_thread_id: 5 });
  ctx.destination = { ...ctx.destination!, purposes: ['admin'] };

  await personalCallback(ctx);
  expect(adminSessions.change).not.toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ organisationId: 2 }),
  );
  expect(JSON.stringify(telegram.mock.calls)).toContain('личном чате');
});

it('finishes group self-removal without attempting to switch its organisation', async () => {
  jest
    .mocked(adminSessions.load)
    .mockResolvedValue({ ...session, chat_id: '-100123', topic_id: 5 });
  jest.mocked(organisations.canManage).mockResolvedValue(false);
  const { ctx, telegram } = privateCallback(`ui:${session.token}:remove:123`);

  Object.assign(ctx.callbackQuery!.message!, { chat: message.chat, message_thread_id: 5 });
  ctx.destination = { ...ctx.destination!, purposes: ['admin'] };

  await personalCallback(ctx);
  expect(organisations.setAdmin).toHaveBeenCalledWith(123, 1, 123, false);
  expect(adminSessions.change).not.toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ organisationId: null }),
  );
  expect(JSON.stringify(telegram.mock.calls)).toContain('Администратор удалён');
  expect(JSON.stringify(telegram.mock.calls)).toContain('"message_thread_id":5');
});

it('previews group creation using the group source and keeps publication confirmation in its topic', async () => {
  const group = {
    ...session,
    chat_id: '-100123',
    topic_id: 5,
    form: { kind: 'event' as const, field: null, values: { venue: 'Hall', date: '2099-10-18' } },
  };

  jest.mocked(adminSessions.load).mockResolvedValue(group);
  jest.mocked(eventDrafts.prepare).mockResolvedValue({ id: 'group-draft', text: 'Reviewed event' });
  const { ctx, telegram } = privateCallback(`ui:${session.token}:preview`);

  Object.assign(ctx.callbackQuery!.message!, { chat: message.chat, message_thread_id: 5 });
  ctx.destination = { ...ctx.destination!, purposes: ['admin'] };

  await personalCallback(ctx);
  expect(eventDrafts.prepare).toHaveBeenCalledWith(
    expect.objectContaining({ chatId: -100123, topicId: 5, privateChat: false }),
    'event',
    group.form.values,
  );
  expect(JSON.stringify(telegram.mock.calls)).toContain('Опубликовать');
  expect(ctx.adminSession?.form?.draftId).toBe('group-draft');
});

it('shows organisation-labelled buttons and uses current access before showing a selected org', async () => {
  const { ctx, telegram } = privateContext();

  await personalMenu(ctx);
  expect(JSON.stringify(telegram.mock.calls)).toContain('Club A');
  expect(JSON.stringify(telegram.mock.calls)).toContain('Создать игру');
  expect(JSON.stringify(telegram.mock.calls)).not.toContain('Подключить чат/тему');
  expect(ctx.adminActor).toEqual({
    organisationId: 1,
    actorId: 123,
    chatId: 123,
    topicId: 0,
    privateChat: true,
  });
  expect(adminSessions.change).toHaveBeenCalledWith(expect.anything(), {});
});

it('places organisation administration under Settings with contextual navigation', async () => {
  const { ctx, telegram } = privateCallback(`ui:${session.token}:settings`);

  await personalCallback(ctx);
  const output = JSON.stringify(telegram.mock.calls);

  expect(output).toContain('Администраторы');
  expect(output).toContain('Подключить чат/тему');
  expect(output).toContain('Параметры событий');
  expect(output).toContain('← Назад');
});

it('does not intercept a group message named Menu as private administration', async () => {
  const { ctx, telegram } = context({
    update_id: 1,
    message: {
      message_id: 10,
      date: 0,
      chat: { id: -100123, type: 'supergroup', title: 'Test club' },
      from: user,
      text: 'Меню',
    },
  });
  const next = jest.fn();

  await personalText(ctx, next);
  expect(next).toHaveBeenCalledTimes(1);
  expect(telegram).not.toHaveBeenCalled();
});

it('preserves the active form without sending obsolete remove_keyboard when returning Home', async () => {
  const form = { kind: 'event' as const, field: 'date', values: { venue: 'Hall' } };

  jest.mocked(adminSessions.load).mockResolvedValue({ ...session, form });
  const { ctx, telegram } = privateContext('/menu');

  await personalMenu(ctx);
  expect(JSON.stringify(telegram.mock.calls)).not.toContain('"remove_keyboard":true');
  expect(JSON.stringify(telegram.mock.calls)).toContain('Продолжить черновик');
  expect(adminSessions.change).not.toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ form: null }),
  );
});

it('handles the bottom Menu button before date input without altering form values', async () => {
  const form = { kind: 'event' as const, field: 'date', values: { venue: 'Hall' } };

  jest.mocked(adminSessions.load).mockResolvedValue({ ...session, form });
  const { ctx, telegram } = privateContext('Меню');

  ctx.adminSession = { ...session, form };

  await personalText(ctx, jest.fn());
  expect(JSON.stringify(telegram.mock.calls)).toContain('Продолжить черновик');
  expect(JSON.stringify(telegram.mock.calls)).not.toContain('Некорректная дата');
  expect(adminSessions.change).not.toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ form: null }),
  );
});

it.each(['date', 'startTime', 'currency', 'price', 'address', 'name'])(
  'does not show unrelated clearing instructions for %s',
  (field) => {
    expect(formFieldHint(field)).not.toContain('«-»');
    expect(formFieldHint(field)).not.toContain('Паркинг');
  },
);

it('explains clearing only for fields which support it', () => {
  expect(formFieldHint('parking')).toContain('«-»');
  expect(formFieldHint('contact')).toContain('«-»');
  expect(formFieldHint('registrationText')).toContain('автоматический');
  expect(formFieldHint('aliases')).toContain('«-»');
});

it('clears revoked navigation state rather than showing an old form and offers only authorised orgs', async () => {
  jest.mocked(organisations.canManage).mockResolvedValue(false);
  jest.mocked(organisations.list).mockResolvedValue([]);
  const { ctx, telegram } = privateContext();

  await personalMenu(ctx);
  expect(adminSessions.change).toHaveBeenCalledWith(expect.anything(), {
    organisationId: null,
    form: null,
  });
  expect(JSON.stringify(telegram.mock.calls)).toContain('Нет доступных организаций');
  expect(JSON.stringify(telegram.mock.calls)).not.toContain('Создать игру');
  expect(JSON.stringify(telegram.mock.calls)).not.toContain('is_persistent');
});

it('rejects stale/unowned panel tokens before creating a form or committing a draft', async () => {
  jest.mocked(adminSessions.load).mockRejectedValue(new DraftInputError('Меню устарело.'));
  const { ctx, telegram } = privateCallback('ui:oldtoken:confirm');

  await personalCallback(ctx);
  expect(eventDrafts.confirm).not.toHaveBeenCalled();
  expect(adminSessions.change).not.toHaveBeenCalled();
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'answerCallbackQuery',
    expect.anything(),
    undefined,
  );
});

it('persists prompted input and invalidates the previously reviewed draft', async () => {
  const { ctx } = privateContext('30');

  ctx.adminSession = {
    ...session,
    form: {
      kind: 'edit',
      field: 'price',
      values: { eventId: 7, revision: 2, settings: { max: 20 } },
      draftId: 'old-preview',
    },
  };
  const next = jest.fn();

  await personalText(ctx, next);
  expect(adminSessions.change).toHaveBeenCalledWith(expect.anything(), {
    form: expect.objectContaining({
      field: null,
      draftId: undefined,
      values: { eventId: 7, revision: 2, settings: { max: 20, price: 30 } },
    }),
  });
  expect(next).not.toHaveBeenCalled();
});

it('never consumes group chatter or commands as form values', async () => {
  const { ctx } = privateContext('/events');

  ctx.adminSession = { ...session, form: { kind: 'event', field: 'date', values: {} } };
  const next = jest.fn();

  await personalText(ctx, next);
  expect(next).toHaveBeenCalledTimes(1);
  expect(adminSessions.change).not.toHaveBeenCalled();
});

it('displays effective venue hours after selection and retains explicit event hours', async () => {
  jest.mocked(eventDrafts.configuration).mockResolvedValue({
    revision: 0,
    defaults: { startTime: '17:00', endTime: '22:00' },
    venues: [
      {
        id: 2,
        name: 'Venue B',
        aliases: [],
        address: 'Test Road',
        parking: '',
        contact: '',
        defaults: { startTime: '18:00', endTime: '23:00' },
      },
    ],
    destinations: [],
  });
  jest.mocked(adminSessions.load).mockResolvedValue({
    ...session,
    form: { kind: 'event', field: null, values: { settings: { startTime: '19:00' } } },
  });
  const { ctx, telegram } = privateCallback(`ui:${session.token}:venuepick:2`);

  await personalCallback(ctx);
  expect(JSON.stringify(telegram.mock.calls)).toContain('Начало (HH:mm): 19:00');
  expect(JSON.stringify(telegram.mock.calls)).toContain('Конец (HH:mm): 23:00 (наследуется)');
  expect(ctx.adminSession?.form?.values.settings).toEqual({ startTime: '19:00' });
});

it('normalises dates before persisting and leaves rejected past input out of the form', async () => {
  const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-08T21:00:00Z'));

  try {
    jest.mocked(eventDrafts.configuration).mockResolvedValue({
      revision: 0,
      defaults: { startTime: '17:00', endTime: '22:00' },
      venues: [],
      destinations: [],
    });
    const { ctx } = privateContext('11.10');

    ctx.adminSession = { ...session, form: { kind: 'event', field: 'date', values: {} } };
    await personalText(ctx, jest.fn());
    expect(ctx.adminSession.form?.values.date).toBe('2026-10-11');
    jest.mocked(adminSessions.change).mockClear();
    const rejected = privateContext('8.10');

    rejected.ctx.adminSession = { ...session, form: { kind: 'event', field: 'date', values: {} } };
    await personalText(rejected.ctx, jest.fn());
    expect(adminSessions.change).not.toHaveBeenCalled();
    expect(JSON.stringify(rejected.telegram.mock.calls)).toContain('будущем');
  } finally {
    clock.mockRestore();
  }
});

it('keeps invalid inputs out of durable forms and validates explicit external Telegram IDs', () => {
  expect(() => applyFormInput({ kind: 'event', field: 'max', values: {} }, '0')).toThrow();
  expect(() =>
    applyFormInput({ kind: 'admin_add', field: 'userId', values: {} }, '@someone'),
  ).toThrow('числовой');
  expect(applyFormInput({ kind: 'venue', field: 'parking', values: {} }, '-').values.parking).toBe(
    '',
  );
  expect(
    applyFormInput({ kind: 'event', field: 'price', values: { settings: { max: 20 } } }, '25')
      .values.settings,
  ).toEqual({ max: 20, price: 25 });
  expect(() => applyFormInput({ kind: 'venue', field: 'price', values: {} }, '25')).toThrow(
    'Выберите поле',
  );
});

it('opens edits only from owned, org-scoped event cards', async () => {
  jest
    .mocked(eventDiscovery.mapping)
    .mockResolvedValue({ event_id: 7, draft_id: null, search: '' });
  jest
    .mocked(eventDrafts.editable)
    .mockResolvedValue({ eventId: 7, revision: 3, date: '2099-10-04' });
  const { ctx } = privateCallback('ev:edit:7');

  await personalEventCallback(ctx);
  expect(eventDiscovery.mapping).toHaveBeenCalledWith(
    expect.objectContaining({ privateChat: true, organisationId: 1 }),
    10,
    true,
  );
  expect(adminSessions.change).toHaveBeenCalledWith(expect.anything(), {
    form: expect.objectContaining({
      kind: 'edit',
      field: null,
      values: { eventId: 7, revision: 3, date: '2099-10-04' },
    }),
    newForm: true,
  });
});

it('creates a reviewed preview before showing a confirmation button', async () => {
  jest.mocked(adminSessions.load).mockResolvedValue({
    ...session,
    form: { kind: 'event', field: null, values: { venue: 'High Park', date: '2099-10-04' } },
  });
  jest
    .mocked(eventDrafts.prepare)
    .mockResolvedValue({ id: 'draft-uuid', text: 'Reviewed synthetic event' });
  const { ctx, telegram } = privateCallback(`ui:${session.token}:preview`);

  await personalCallback(ctx);
  expect(eventDrafts.prepare).toHaveBeenCalledWith(
    expect.objectContaining({ privateChat: true, actorId: 123, organisationId: 1 }),
    'event',
    { venue: 'High Park', date: '2099-10-04' },
  );
  expect(JSON.stringify(telegram.mock.calls)).toContain('Опубликовать');
  expect(adminSessions.change).toHaveBeenCalledWith(expect.anything(), {
    form: expect.objectContaining({ draftId: 'draft-uuid' }),
  });
  expect(eventDrafts.confirm).not.toHaveBeenCalled();
});

it('selection changes cancel the previous form and stale panels cannot act in the next org', async () => {
  const { ctx } = privateCallback(`ui:${session.token}:select:2`);

  await personalCallback(ctx);
  expect(adminSessions.change).toHaveBeenCalledWith(expect.anything(), {
    organisationId: 2,
    form: null,
  });
  expect(ctx.adminActor?.organisationId).toBe(2);
});

it('confirms event content only through the scoped draft service and does not republish announcements for edits', async () => {
  jest.mocked(adminSessions.load).mockResolvedValue({
    ...session,
    form: {
      kind: 'edit',
      field: null,
      values: { eventId: 7, revision: 3 },
      draftId: 'reviewed-draft',
    },
  });
  jest.mocked(eventDrafts.confirm).mockResolvedValue({ eventId: 7, edited: true });
  jest.mocked(eventDiscovery.event).mockResolvedValue({
    revision: 0,
    id: 7,
    starts_at: null,
    ends_at: null,
    venue: null,
    description: 'Edited event',
    max_attendees: 12,
    attendance: 3,
    registration_deleted: false,
  });
  const { ctx } = privateCallback(`ui:${session.token}:confirm`);

  await personalCallback(ctx);
  expect(eventDrafts.confirm).toHaveBeenCalledWith(
    expect.objectContaining({ privateChat: true, organisationId: 1, actorId: 123 }),
    'reviewed-draft',
  );
  expect(adminSessions.change).toHaveBeenCalledWith(expect.anything(), { form: null });
});

it('requires reviewed administrator changes and keeps last-admin errors actionable', async () => {
  jest.mocked(adminSessions.load).mockResolvedValue({
    ...session,
    form: { kind: 'admin_add', field: null, values: { userId: 456 } },
  });
  const first = privateCallback(`ui:${session.token}:confirm`);

  await personalCallback(first.ctx);
  expect(organisations.setAdmin).not.toHaveBeenCalled();
  jest
    .mocked(organisations.setAdmin)
    .mockRejectedValue(new Error('Нельзя удалить последнего администратора организации'));
  const last = privateCallback(`ui:${session.token}:remove:123`);

  await personalCallback(last.ctx);
  expect(JSON.stringify(last.telegram.mock.calls)).toContain('последнего администратора');
});

it('restores a form after restart and supports Back and Cancel without losing committed data', async () => {
  jest.mocked(adminSessions.load).mockResolvedValue({
    ...session,
    form: { kind: 'event', field: 'date', values: { venue: 'High Park' } },
  });
  const menu = privateContext();

  await personalMenu(menu.ctx);
  expect(JSON.stringify(menu.telegram.mock.calls)).toContain('Продолжить черновик');
  const resume = privateCallback('ui:newtoken12345678:resume');

  await personalCallback(resume.ctx);
  expect(JSON.stringify(resume.telegram.mock.calls)).toContain('Введите: 🗓 Дата');
  expect(JSON.stringify(resume.telegram.mock.calls)).not.toContain('«-»');
  const back = privateCallback(`ui:${session.token}:back`);

  await personalCallback(back.ctx);
  expect(adminSessions.change).toHaveBeenCalledWith(expect.anything(), {
    form: expect.objectContaining({ field: null, values: { venue: 'High Park' } }),
  });
  const cancel = privateCallback(`ui:${session.token}:cancel`);

  await personalCallback(cancel.ctx);
  expect(adminSessions.change).toHaveBeenCalledWith(expect.anything(), { form: null });
  expect(eventDrafts.confirm).not.toHaveBeenCalled();
});

it('keeps creation notification changes in the form until reviewed publication', async () => {
  const configure = jest.spyOn(NotificationService.prototype, 'configure').mockResolvedValue({
    defaults: {},
    overrides: {},
    effective: {
      announcement: { enabled: true },
      minimum_reached: { enabled: false },
      below_minimum: { enabled: false },
    },
  });

  try {
    jest.mocked(adminSessions.load).mockResolvedValue({
      ...session,
      form: { kind: 'event', field: null, values: { venue: 'High Park', date: '2099-10-04' } },
    });
    const { ctx } = privateCallback(`ui:${session.token}:fnt:announcement`);

    await personalCallback(ctx);
    expect(adminSessions.change).toHaveBeenCalledWith(expect.anything(), {
      form: expect.objectContaining({
        values: expect.objectContaining({ notifications: { announcement: { enabled: false } } }),
      }),
    });
    expect(configure.mock.calls.every((call) => call[2] === undefined)).toBe(true);
    expect(eventDrafts.confirm).not.toHaveBeenCalled();
  } finally {
    configure.mockRestore();
  }
});

it('uses scoped service toggles immediately and rejects foreign notification destinations', async () => {
  const configure = jest.spyOn(NotificationService.prototype, 'configure').mockResolvedValue({
    defaults: {},
    overrides: {},
    effective: {
      announcement: { enabled: true },
      minimum_reached: { enabled: false },
      below_minimum: { enabled: false },
    },
  });

  try {
    const { ctx } = privateCallback(`ui:${session.token}:toggle:7:minimum_reached`);

    await personalCallback(ctx);
    expect(configure).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: 123, organisationId: 1, privateChat: true }),
      7,
      { minimum_reached: { enabled: true } },
    );
    configure.mockClear();
    await personalCallback(privateCallback(`ui:${session.token}:nd:7:minimum_reached:999`).ctx);
    expect(configure.mock.calls.every((call) => call[2] === undefined)).toBe(true);
  } finally {
    configure.mockRestore();
  }
});

it('rejects inherited object keys as form fields', () => {
  expect(() =>
    applyFormInput({ kind: 'event', field: 'constructor', values: {} }, 'value'),
  ).toThrow('Выберите поле');
  expect(() =>
    applyFormInput({ kind: 'defaults', field: '__proto__', values: {} }, 'value'),
  ).toThrow('Выберите поле');
});

it('edits the existing menu on button navigation, acknowledges first and does not send another panel', async () => {
  const { ctx, telegram } = privateCallback(`ui:${session.token}:events`);

  jest.mocked(eventDiscovery.list).mockResolvedValue([]);
  const send = jest.spyOn(ctx.api, 'sendMessage');
  const edit = jest.spyOn(ctx.api, 'editMessageText');

  await personalCallback(ctx);
  expect(send).not.toHaveBeenCalled();
  expect(edit).toHaveBeenCalledTimes(1);
  expect(telegram).toHaveBeenNthCalledWith(
    1,
    expect.anything(),
    'answerCallbackQuery',
    expect.anything(),
    undefined,
  );
  expect(eventDiscovery.saveCard).toHaveBeenCalledWith(
    expect.objectContaining({ actorId: 123 }),
    10,
    null,
    null,
    '',
    { past: false, page: 0, search: '' },
  );
});

it('offers separate opt-in pins and keeps draft toggles local until reviewed confirmation', async () => {
  const { PinService } = await import('../src/features/delivery/pinService');

  const configure = jest.spyOn(PinService.prototype, 'configure').mockResolvedValue({
    defaults: {},
    overrides: {},
    effective: { registration: false, announcement: false },
  });
  const active = { ...session, form: { kind: 'event' as const, field: null, values: {} } };

  jest.mocked(adminSessions.load).mockResolvedValue(active);
  const { ctx, telegram } = privateCallback(`ui:${session.token}:pin:draft:registration`);

  await personalCallback(ctx);
  expect(adminSessions.change).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      form: expect.objectContaining({ values: { pins: { registration: true } } }),
    }),
  );
  expect(configure.mock.calls.every((call) => call.length === 2)).toBe(true);
  expect(JSON.stringify(telegram.mock.calls)).toContain('📌 Пост регистрации');
  expect(eventDrafts.confirm).not.toHaveBeenCalled();
});

it('returns from a venue form to venues without discarding values and offers resume from Menu', async () => {
  const form = {
    kind: 'venue' as const,
    field: null,
    values: { name: 'Edited Hall' },
    returnTo: 'venues' as const,
  };

  jest.mocked(adminSessions.load).mockResolvedValue({ ...session, form });
  const back = privateCallback(`ui:${session.token}:formparent`);

  await personalCallback(back.ctx);
  expect(JSON.stringify(back.telegram.mock.calls)).toContain('Сохранённые площадки');
  expect(back.ctx.adminSession?.form?.values.name).toBe('Edited Hall');
  const menu = privateCallback(`ui:${session.token}:home`);

  await personalCallback(menu.ctx);
  expect(JSON.stringify(menu.telegram.mock.calls)).toContain('Продолжить черновик');
  expect(menu.ctx.adminSession?.form?.values.name).toBe('Edited Hall');
});

it('returns organisation notifications to Settings and event notifications to the event', async () => {
  const configure = jest.spyOn(NotificationService.prototype, 'configure').mockResolvedValue({
    defaults: {},
    overrides: {},
    effective: {
      announcement: { enabled: true },
      minimum_reached: { enabled: false },
      below_minimum: { enabled: false },
    },
  });

  try {
    const org = privateCallback(`ui:${session.token}:notifications:0`);

    await personalCallback(org.ctx);
    expect(JSON.stringify(org.telegram.mock.calls)).toContain(':settings');
    const event = privateCallback(`ui:${session.token}:notifications:7`);

    await personalCallback(event.ctx);
    expect(JSON.stringify(event.telegram.mock.calls)).toContain(':pinevent:7');
  } finally {
    configure.mockRestore();
  }
});

it('puts validation errors and correction controls below input without changing the form', async () => {
  const { ctx, telegram } = privateContext('0');

  ctx.adminSession = {
    ...session,
    panel_message_id: 42,
    form: { kind: 'event', field: 'max', values: { settings: { max: 25 } } },
  };

  await personalText(ctx, jest.fn());
  expect(adminSessions.change).not.toHaveBeenCalled();
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'sendMessage',
    expect.objectContaining({
      text: expect.stringContaining('положительное'),
      reply_markup: expect.anything(),
    }),
    undefined,
  );
  expect(telegram).not.toHaveBeenCalledWith(
    expect.anything(),
    'editMessageText',
    expect.anything(),
    undefined,
  );
  expect(eventDiscovery.retireCard).toHaveBeenCalledWith(expect.anything(), 42);
  expect(ctx.adminSession.form?.values.settings).toEqual({ max: 25 });
});

it('recovers gracefully on an old panel even if buttons use the current session token', async () => {
  jest.mocked(adminSessions.load).mockResolvedValue({ ...session, panel_message_id: 99 });
  const { ctx, telegram } = privateCallback(`ui:${session.token}:new`);

  await personalCallback(ctx);
  expect(adminSessions.change).not.toHaveBeenCalled();
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'answerCallbackQuery',
    expect.objectContaining({ text: 'Меню обновилось' }),
    undefined,
  );
  expect(JSON.stringify(telegram.mock.calls)).toContain('🏠 Открыть меню');
  expect(JSON.stringify(telegram.mock.calls)).toContain('nav:home');
});

it('replaces the preview with one compact completion card and event controls', async () => {
  jest.mocked(adminSessions.load).mockResolvedValue({
    ...session,
    form: { kind: 'edit', field: null, values: { eventId: 7 }, draftId: 'reviewed' },
  });
  jest.mocked(eventDrafts.confirm).mockResolvedValue({ eventId: 7, edited: true });
  jest.mocked(eventDiscovery.event).mockResolvedValue({
    revision: 0,
    id: 7,
    starts_at: null,
    ends_at: null,
    venue: null,
    description: 'Event',
    max_attendees: 25,
    attendance: 2,
    registration_deleted: false,
  });
  const { ctx, telegram } = privateCallback(`ui:${session.token}:confirm`);

  await personalCallback(ctx);
  expect(telegram).toHaveBeenCalledWith(
    expect.anything(),
    'editMessageText',
    expect.objectContaining({ message_id: 10, text: expect.stringContaining('✅ Сохранено') }),
    undefined,
  );
  expect(telegram).not.toHaveBeenCalledWith(
    expect.anything(),
    'sendMessage',
    expect.anything(),
    undefined,
  );
  expect(ctx.adminSession?.form).toBeNull();
});

it('keeps uncommon settings in grouped advanced screens with organisation inheritance', async () => {
  jest.mocked(eventDrafts.configuration).mockResolvedValue({
    revision: 0,
    defaults: { price: 20, currency: 'CAD', payment: 'Synthetic payment', min: 12, max: 25 },
    venues: [],
    destinations: [],
  });

  const form = {
    kind: 'event' as const,
    field: null,
    values: { venue: 'Hall', date: '2099-10-04' },
  };

  jest.mocked(adminSessions.load).mockResolvedValue({ ...session, form });
  const basic = privateContext();

  await personalMenu(basic.ctx);
  const resumed = privateCallback('ui:newtoken12345678:resume');

  await personalCallback(resumed.ctx);
  expect(JSON.stringify(resumed.telegram.mock.calls)).toContain('⚙️ Дополнительно');
  expect(JSON.stringify(basic.telegram.mock.calls)).not.toContain('field:payment');
  const advanced = privateCallback(`ui:${session.token}:advanced`);

  await personalCallback(advanced.ctx);
  expect(advanced.ctx.adminSession?.form?.advanced).toBe(true);
  expect(advanced.ctx.adminSession?.form?.advancedGroup).toBe('menu');
  expect(JSON.stringify(advanced.telegram.mock.calls)).toContain('💰 Цена и оплата');
  expect(JSON.stringify(advanced.telegram.mock.calls)).toContain('👥 Лимиты и текст');
  expect(JSON.stringify(advanced.telegram.mock.calls)).toContain('🔔 Анонсы и закрепления');

  jest.mocked(adminSessions.load).mockResolvedValue(advanced.ctx.adminSession!);
  const pricing = privateCallback('ui:newtoken12345678:adv:pricing');

  await personalCallback(pricing.ctx);
  expect(JSON.stringify(pricing.telegram.mock.calls)).toContain('field:payment');

  jest.mocked(adminSessions.load).mockResolvedValue(pricing.ctx.adminSession!);
  const limits = privateCallback('ui:newtoken12345678:adv:limits');

  await personalCallback(limits.ctx);
  expect(JSON.stringify(limits.telegram.mock.calls)).toContain('Максимум: 25 (наследуется)');

  jest.mocked(adminSessions.load).mockResolvedValue(limits.ctx.adminSession!);
  const back = privateCallback('ui:newtoken12345678:basic');

  await personalCallback(back.ctx);
  expect(back.ctx.adminSession?.form?.values).toEqual(form.values);
  expect(back.ctx.adminSession?.form?.advanced).toBe(false);
});

it('auto-selects the sole club on first open and hides club switcher for single-club admins', async () => {
  jest.mocked(organisations.list).mockResolvedValue([{ id: 1, name: 'Soulful Mafclub' }]);
  jest.mocked(adminSessions.load).mockResolvedValue({ ...session, organisation_id: null });
  const { ctx, telegram } = privateContext('/start');

  await personalMenu(ctx);
  expect(adminSessions.change).toHaveBeenCalledWith(expect.anything(), {
    organisationId: 1,
    form: null,
  });
  const output = JSON.stringify(telegram.mock.calls);

  expect(output).toContain('⚙️ Soulful Mafclub · Админ-панель');
  expect(output).toContain('➕ Создать игру');
  expect(output).not.toContain('🔁 Сменить клуб');
});

it('silently replaces an unmodified form and prompts 3-button decision for a modified form', async () => {
  jest.mocked(adminSessions.load).mockResolvedValue({
    ...session,
    form: { kind: 'venue', field: null, values: {}, dirty: false },
  });
  const cleanSwitch = privateCallback(`ui:${session.token}:new`);

  await personalCallback(cleanSwitch.ctx);
  expect(cleanSwitch.ctx.adminSession?.form?.kind).toBe('event');
  expect(JSON.stringify(cleanSwitch.telegram.mock.calls)).not.toContain('незавершённый черновик');

  jest.mocked(adminSessions.load).mockResolvedValue({
    ...session,
    form: { kind: 'venue', field: null, values: { name: 'Edited' }, dirty: true },
  });
  const dirtySwitch = privateCallback(`ui:${session.token}:new`);

  await personalCallback(dirtySwitch.ctx);
  const promptOut = JSON.stringify(dirtySwitch.telegram.mock.calls);

  expect(promptOut).toContain('У вас есть незавершённый черновик «Площадка»');
  expect(promptOut).toContain('Продолжить черновик');
  expect(promptOut).toContain('Начать заново');
  expect(promptOut).toContain('← Назад');

  jest.mocked(adminSessions.load).mockResolvedValue(dirtySwitch.ctx.adminSession!);
  const startFresh = privateCallback('ui:newtoken12345678:swnew');

  await personalCallback(startFresh.ctx);
  expect(startFresh.ctx.adminSession?.form?.kind).toBe('event');
  expect(startFresh.ctx.adminSession?.form?.dirty).toBe(false);
});

it('applies quick date chips and time presets cleanly on event creation', async () => {
  jest.mocked(eventDrafts.configuration).mockResolvedValue({
    revision: 0,
    defaults: {
      startTime: '17:00',
      endTime: '22:00',
      price: 20,
      currency: 'CAD',
      min: 11,
      max: 25,
    },
    venues: [],
    destinations: [],
  });
  jest.mocked(adminSessions.load).mockResolvedValue({
    ...session,
    form: { kind: 'event', field: null, values: { venue: 'Hall' }, dirty: false },
  });

  const dateTap = privateCallback(`ui:${session.token}:dp:2099-10-04`);

  await personalCallback(dateTap.ctx);
  expect(dateTap.ctx.adminSession?.form?.values.date).toBe('2099-10-04');
  expect(dateTap.ctx.adminSession?.form?.dirty).toBe(true);

  jest.mocked(adminSessions.load).mockResolvedValue(dateTap.ctx.adminSession!);
  const timeTap = privateCallback('ui:newtoken12345678:tp:1800-2300');

  await personalCallback(timeTap.ctx);
  expect(timeTap.ctx.adminSession?.form?.values.settings).toEqual({
    startTime: '18:00',
    endTime: '23:00',
  });
});
