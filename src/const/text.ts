import { Commands } from './commands';

export const ButtonText = {
  Register: '👍 Записаться',
  Unregister: '🚫 Отменить запись',
  AddGuest: '➕ +1',
  RemoveGuest: '➖ -1',
};

export const MessageText = {
  Welcome:
    'Привет! Я Soulful Bot. Записываться на игры можно кнопками под постом регистрации, а в личном чате со мной доступны ближайшие игры и настройка игрового ника.',
  Help: `🎭 <b>Как пользоваться Soulful Bot</b>

• Записывайтесь на игры кнопками под постом в чате или в разделе «Ближайшие игры» в личном чате.
• Кнопки <b>➕ +1</b> и <b>➖ -1</b> добавляют или убирают вашего гостя.
• В личном чате можно посмотреть свои записи, адрес площадки, паркинг и условия оплаты.
• Команда /profile в личном чате позволяет задать игровой ник для новых записей.
• Команды в личном чате: /start, /events, /profile, /help.`,
  HelpAdmin: `📋 <b>Команды администратора</b>

<b>Основные:</b>
/${Commands.Start} — открыть панель управления
/menu — открыть панель управления
/events — список событий
/${Commands.Help} — показать справку
/${Commands.Event} "Описание" &lt;количество&gt; — создать событие

<b>Управление в группе (ответом на пост события):</b>
/${Commands.AddAdmin} &lt;user_id&gt; — добавить администратора
/${Commands.RemoveAdmin} &lt;user_id&gt; — удалить администратора
/${Commands.AddPlayer} &lt;имя&gt; — добавить игрока
/${Commands.RemovePlayer} &lt;имя&gt; — удалить игрока
/${Commands.UpdateDescription} "Новое описание" — обновить описание
/${Commands.UpdateMax} &lt;количество&gt; — обновить максимум участников
/${Commands.NotifyAll} "Текст" — уведомить записавшихся участников`,
  ProvideEventInfo: 'Пожалуйста, укажите описание события и максимальное количество участников.',
  InvalidNumber: 'Пожалуйста, укажите допустимое количество участников.',
  AlreadyRegistered: 'Вы уже записались.',
  EventFull: 'Места закончились. Вы не можете записаться.',
  NotRegistered: 'Вы ещё не записаны.',
  RSVPConfirmed: 'Вы записаны.',
  RSVCanceled: 'Ваша запись отменена.',
  GuestAdded: '+1 добавлен.',
  GuestRemoved: '+1 удалён.',
  NoGuestToRemove: 'У вас нет +1 для удаления.',
  NotRegisteredForGuest: 'Сначала зарегистрируйтесь на событие.',
  EventNotFound: 'Событие не найдено.',
  AttendeeList: 'Предварительный состав:',
  InvalidAction: 'Несуществующая команда.',
  UserNotFound: 'Пользователь не найден.',
  NoAccess: 'У вас нет доступа.',
  InvalidUserId: 'Неправильный ID пользователя.',
  AdminAdded: 'Админ добавлен.',
  AdminRemoved: 'Админ удалён.',
  AdminAlreadyAdded: 'Такой админ уже есть.',
  AdminNotExist: 'Такого админа нет.',
  LastAdmin: 'Нельзя удалить единственного админа.',
  Error: 'Произошла ошибка.',
  InvalidAddCommand: `Неверная команда. Используйте /${Commands.AddPlayer} <имя>`,
  ReplyToEventMessage: 'Вам нужно ответить на сообщение с событием с этой командой.',
  PlayerAlreadyInList: 'Этот игрок уже в списке.',
  PlayerAdded: 'Игрок успешно добавлен.',
  InvalidRemoveCommand: `Неверная команда. Используйте /${Commands.RemovePlayer} <имя>`,
  PlayerNotInList: 'Этого игрока нет в списке.',
  PlayerRemoved: 'Игрок успешно удалён.',
  NewDescriptionNeeded: 'Пожалуйста, укажите новое описание.',
  InputTooLong: 'Введённый текст слишком длинный (максимум 100 символов).',
  UnknownCommand: `❌ Неизвестная команда. Используйте /${Commands.Help} для просмотра доступных команд.`,
};

// Validation limits
export const Limits = {
  MaxPlayerNameLength: 100,
  MaxDescriptionLength: 500,
};
