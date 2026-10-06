import { Commands } from './commands';

export const ButtonText = {
  Register: '👍 Записаться',
  Unregister: '🚫 Отменить запись',
  AddGuest: '➕ +1',
  RemoveGuest: '➖ -1',
};

export const MessageText = {
  Welcome: `Привет! Я Soufult Bot. Используйте /${Commands.Event} для создания нового события.`,
  Help: `📋 <b>Доступные команды:</b>

<b>Основные:</b>
/${Commands.Start} - Приветственное сообщение
/${Commands.Help} - Показать список команд
/${Commands.Event} "Описание" &lt;количество&gt; - Создать новое событие

<b>Для записи:</b>
Используйте кнопки "👍 Записаться" и "🚫 Отменить запись" в сообщениях с событиями`,
  HelpAdmin: `📋 <b>Доступные команды:</b>

<b>Основные:</b>
/${Commands.Start} - Приветственное сообщение
/${Commands.Help} - Показать список команд
/${Commands.Event} "Описание" &lt;количество&gt; - Создать новое событие

<b>Админ команды:</b>
/${Commands.AddAdmin} &lt;user_id&gt; - Добавить админа
/${Commands.RemoveAdmin} &lt;user_id&gt; - Удалить админа
/${Commands.AddPlayer} &lt;имя&gt; - Добавить игрока (ответить на сообщение события)
/${Commands.RemovePlayer} &lt;имя&gt; - Удалить игрока (ответить на сообщение события)
/${Commands.UpdateDescription} "Новое описание" - Обновить описание события (ответить на сообщение события)
/${Commands.UpdateMax} &lt;количество&gt; - Обновить максимальное количество участников (ответить на сообщение события)
/${Commands.NotifyAll} "Текст" - Уведомить всех зарегистрированных участников (ответить на сообщение события)

<b>Для записи:</b>
Используйте кнопки "👍 Записаться" и "🚫 Отменить запись" в сообщениях с событиями`,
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
