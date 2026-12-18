export interface ChangelogRelease {
  version: string // Short display version: 'v1.7', 'v1.6'
  subtitle: string
  added?: string[]
  changed?: string[]
  fixed?: string[]
}

export interface WhatsNewGateInput {
  currentVersion: string
  lastSeenVersion: string | null | undefined
  onboardingCompleted: boolean | undefined
  onboardingOpen: boolean
  windowHidden: boolean
  ready: boolean
  hasChangelogForCurrent: boolean
}

/**
 * Formats SemVer strings into short user-facing tags:
 * '1.7.0' -> 'v1.7', '1.7.1' -> 'v1.7.1', 'v2.0.0' -> 'v2.0', '1.7.0-rc.1' -> 'v1.7-rc.1'
 */
export function formatDisplayVersion(raw: string): string {
  const clean = raw.trim().replace(/^v/i, '')
  if (!clean) return 'v1.0'
  const dashIdx = clean.indexOf('-')
  const core = dashIdx >= 0 ? clean.slice(0, dashIdx) : clean
  const pre = dashIdx >= 0 ? clean.slice(dashIdx + 1) : ''
  const parts = core.split('.')
  const shortCore = parts.length === 3 && parts[2] === '0' ? `${parts[0]}.${parts[1]}` : core
  return `v${pre ? `${shortCore}-${pre}` : shortCore}`
}

/**
 * Pure gate deciding whether the post-update "What's New" modal should open automatically.
 */
export function shouldShowWhatsNew(input: WhatsNewGateInput): boolean {
  if (!input.ready) return false
  if (!input.hasChangelogForCurrent) return false
  if (input.windowHidden) return false
  if (!input.onboardingCompleted || input.onboardingOpen) return false
  const cur = formatDisplayVersion(input.currentVersion)
  const seen = input.lastSeenVersion ? formatDisplayVersion(input.lastSeenVersion) : null
  return seen !== cur
}

export const CHANGELOG_RELEASES: ChangelogRelease[] = [
  {
    version: 'v1.9',
    subtitle: 'Неизменяемые встроенные пресеты и новое окно сохранения конфигов',
    added: [
      'Отдельное модальное окно «Сохранить конфиг» в синхроне с живым цветом темы (открывается из Настроек и редактора интерфейса) с быстрым выбором существующего профиля для обновления.',
      'Динамический список изменений внутри окна сохранения: показывает только те разделы (раскладка, обои, цвета, кнопка VPN, курсор, анимации, панели, масштаб), которые реально изменились.',
      'Выделенное предупреждение в Layout Studio и статус «не сохранён» на карточке изменённого встроенного пресета.'
    ],
    changed: [
      'Встроенные пресеты («По умолчанию», «Минимал», «Подробно») больше не перезаписываются пользовательскими правками — после сохранения своего конфига или переключения на другой пресет они всегда возвращаются к чистому заводскому виду.',
      'Переключение на встроенный пресет меняет только раскладку и виджеты — обои, цвета, эффекты и масштаб сохраняются.'
    ],
    fixed: [
      'Неактивные «грязные» встроенные пресеты из прошлых версий автоматически очищаются при запуске (не затрагивая активные несохранённые правки и сохранённые профили).',
      'Кнопка сброса вкладки (↺) на «Минимале» возвращает именно заводскую раскладку «Минимала», а не 9 виджетов «По умолчанию».'
    ]
  },
  {
    version: 'v1.8',
    subtitle: 'Автообновление в 1 клик, видимость виджетов по статусу VPN и двойные медиа',
    added: [
      'Встроенное автообновление: при выходе новой версии правее номера версии в шапке появляется пульсирующая кнопка «Update», которая тихо скачивает, проверяет и устанавливает апдейт с автоперезапуском.',
      'В инспекторе любого виджета (двойной клик / ПКМ) появился тумблер «Состояние активности (VPN)» — можно задавать, виден ли элемент при выключенном или включённом VPN.',
      'Двойной режим для своих медиа-виджетов (фото / GIF / видео): отдельные файлы для состояний OFF и ON с плавным переходом и автопаузой скрытого видео.',
      'В режиме редактирования скрытые в текущем статусе элементы остаются полупрозрачными «призраками» с бейджем «Только ON» / «Только OFF», а в обычном режиме клики проходят сквозь них на нижние виджеты.'
    ]
  },
  {
    version: 'v1.7',
    subtitle: 'Стартовая плашка автоподключения и журнал обновлений',
    added: [
      'HUD-плашка поверх экрана при автоподключении VPN на старте — сразу видно, что туннель поднялся и какой сервер активен.',
      'Окно «Что нового» при первом запуске после обновления в синхроне с живым цветом клиента.',
      'В шапке вместо «Ambilight» теперь актуальная версия клиента — по клику можно открыть список изменений в любой момент.'
    ],
    changed: [
      'Последний живой цвет обоев (Live Ambilight) запоминается между запусками, чтобы стартовая плашка сразу вылетала в нужном цвете даже из трея.',
      'В настройках под «Автоподключение VPN при старте» появился тумблер для стартовой HUD-плашки.'
    ]
  },
  {
    version: 'v1.6',
    subtitle: 'Игровой HUD-оверлей в стиле NVIDIA',
    added: [
      'Выезжающая HUD-плашка поверх экрана при автосвапе игрового сервера (вход, актуальный сервер и возврат после закрытия игры).',
      'Выбор любого из 4 углов экрана, автосинхрон цвета с Live Ambilight и кнопки быстрого теста.'
    ],
    changed: [
      'Если основной и игровой сервер совпадают, автосвап не переподключает VPN — при входе показывается плашка «Актуальный сервер», а при выходе VPN спокойно продолжает работу.'
    ]
  }
]
