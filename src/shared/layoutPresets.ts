import type { MediaHistoryItem, ThemeConfig, WallpaperType } from './types/config'
import type {
  EditableTabId,
  LayoutProfile,
  LayoutStateConfig,
  SidebarLayoutConfig,
  TabLayoutState,
  WidgetInstance,
  WidgetProps,
  WidgetStyleOverrides,
  WidgetType
} from './types/layout'

export const CURRENT_LAYOUT_VERSION = 6 as const

/** Базовые размеры окна, под которые рассчитаны дефолтные пресеты */
export const REF_VIEWPORT_W = 880
export const REF_VIEWPORT_H = 580

export function round5(n: number): number {
  return Math.round(n * 100_000) / 100_000
}

export function pxWidget(
  id: string,
  type: WidgetType,
  x: number,
  y: number,
  w: number,
  h: number,
  zIndex: number,
  opts?: {
    hasCustomSize?: boolean
    customTitle?: string
    customSubtitle?: string
    style?: WidgetStyleOverrides
    props?: WidgetProps
  }
): WidgetInstance {
  return {
    id,
    type,
    nx: round5(Math.max(0, x) / REF_VIEWPORT_W),
    ny: round5(Math.max(0, y) / REF_VIEWPORT_H),
    nw: round5(Math.max(24, w) / REF_VIEWPORT_W),
    nh: round5(Math.max(20, h) / REF_VIEWPORT_H),
    zIndex,
    hasCustomSize: opts?.hasCustomSize ?? false,
    ...(opts?.customTitle !== undefined ? { customTitle: opts.customTitle } : {}),
    ...(opts?.customSubtitle !== undefined ? { customSubtitle: opts.customSubtitle } : {}),
    ...(opts?.style !== undefined ? { style: opts.style } : {}),
    ...(opts?.props !== undefined ? { props: opts.props } : {})
  }
}

export const DEFAULT_SIDEBAR_CONFIG: SidebarLayoutConfig = {
  width: 196,
  hasCustomWidth: false,
  iconOnly: false,
  hiddenTabs: [],
  tabLabels: {}
}

export function createDefaultDashboardWidgets(): TabLayoutState['widgets'] {
  return [
    pxWidget('w-routing-mode', 'routing-mode-pill', 26, 12, 216, 38, 1),
    pxWidget('w-connect', 'connect-button', 16, 58, 236, 280, 2),
    pxWidget('w-active-info', 'active-server-info', 268, 16, 376, 86, 3),
    pxWidget('w-btn-speed', 'action-speedtest-btn', 656, 34, 100, 48, 4),
    pxWidget('w-btn-servers', 'action-servers-btn', 764, 34, 108, 48, 5),
    pxWidget('w-dl', 'metric-dl', 268, 114, 190, 92, 6),
    pxWidget('w-ul', 'metric-ul', 471, 114, 190, 92, 7),
    pxWidget('w-ping', 'metric-ping', 674, 114, 198, 92, 8),
    pxWidget('w-chart', 'traffic-chart', 268, 218, 604, 152, 9)
  ]
}

export function createDefaultTabWidgets(tabId: EditableTabId): TabLayoutState['widgets'] {
  switch (tabId) {
    case 'dashboard':
      return createDefaultDashboardWidgets()
    case 'servers':
      return [
        pxWidget('w-srv-header', 'page-header', 0, 0, 440, 56, 1, {
          props: {
            defaultTitle: 'Серверы и подписки',
            defaultSubtitle: 'Перетаскивайте серверы в группы · джойстик назначает выделенный игровой сервер'
          }
        }),
        pxWidget('w-srv-actions', 'servers-actions', 456, 6, 408, 44, 2),
        pxWidget('w-srv-sub', 'subscription-input', 0, 68, 864, 106, 3),
        pxWidget('w-srv-list', 'servers-list', 0, 186, 864, 440, 4)
      ]
    case 'rules':
      return [
        pxWidget('w-rules-header', 'page-header', 0, 0, 864, 56, 1, {
          props: {
            defaultTitle: 'Маршрутизация',
            defaultSubtitle:
              'Раздельный трафик: управляйте тем, какие сайты и приложения идут через VPN, а какие напрямую или через Zapret'
          }
        }),
        pxWidget('w-rules-add', 'rules-add-form', 0, 68, 864, 112, 2),
        pxWidget('w-rules-domains', 'rules-domains-list', 0, 192, 864, 256, 3),
        pxWidget('w-rules-apps', 'rules-apps-list', 0, 460, 864, 220, 4),
        pxWidget('w-rules-game', 'rules-game-server', 0, 692, 864, 168, 5)
      ]
    case 'speed':
      return [
        pxWidget('w-speed-header', 'page-header', 0, 0, 512, 56, 1, {
          props: {
            defaultTitle: 'Тест скорости и UDP-пинга',
            defaultSubtitle: 'Cloudflare multi-stream + SOCKS5 UDP тест (проверка 1150B для Rocket League)'
          }
        }),
        pxWidget('w-speed-controls', 'speed-controls', 528, 4, 336, 48, 2),
        pxWidget('w-speed-results', 'speed-results', 0, 68, 864, 148, 3),
        pxWidget('w-speed-history', 'speed-history', 0, 228, 864, 320, 4)
      ]
    case 'extras':
      return [
        pxWidget('w-extras-header', 'page-header', 0, 0, 864, 56, 1, {
          props: {
            defaultTitle: 'Дополнительные функции',
            defaultSubtitle: 'Доктор / Автоподбор Zapret, защита Windows от утечек прокси, Rocket League TUN и ИИ-лаунчеры'
          }
        }),
        pxWidget('w-extras-zapret', 'extras-zapret-card', 0, 68, 864, 204, 2),
        pxWidget('w-extras-guard', 'extras-guard-card', 0, 284, 864, 196, 3),
        pxWidget('w-extras-rl', 'extras-rl-card', 0, 492, 864, 148, 4)
      ]
  }
}

function makeDefaultTabs(
  dashMode: 'flow' | 'freeform',
  dashWidgets: TabLayoutState['widgets']
): Record<EditableTabId, TabLayoutState> {
  return {
    dashboard: { mode: dashMode, widgets: dashWidgets },
    servers: { mode: 'flow', widgets: createDefaultTabWidgets('servers') },
    rules: { mode: 'flow', widgets: createDefaultTabWidgets('rules') },
    speed: { mode: 'flow', widgets: createDefaultTabWidgets('speed') },
    extras: { mode: 'flow', widgets: createDefaultTabWidgets('extras') }
  }
}

export const BUILTIN_LAYOUT_PROFILES: LayoutProfile[] = [
  {
    id: 'builtin-default',
    name: 'По умолчанию',
    builtin: true,
    sidebar: { ...DEFAULT_SIDEBAR_CONFIG },
    tabs: makeDefaultTabs('flow', createDefaultDashboardWidgets())
  },
  {
    id: 'builtin-minimal',
    name: 'Минимал (только кнопка)',
    builtin: true,
    sidebar: { ...DEFAULT_SIDEBAR_CONFIG, width: 72, iconOnly: true, hasCustomWidth: true },
    tabs: makeDefaultTabs('freeform', [
      pxWidget('w-min-routing', 'routing-mode-pill', 324, 72, 216, 38, 1),
      pxWidget('w-min-connect', 'connect-button', 312, 128, 240, 280, 2)
    ])
  },
  {
    id: 'builtin-detailed',
    name: 'Подробно (с быстрыми серверами)',
    builtin: true,
    sidebar: { ...DEFAULT_SIDEBAR_CONFIG },
    tabs: makeDefaultTabs('freeform', [
      ...createDefaultDashboardWidgets(),
      pxWidget('w-quick-srv', 'quick-server-picker', 16, 348, 236, 210, 10, { props: { serverIds: [] } }),
      pxWidget('w-zapret-mini', 'zapret-status', 268, 384, 292, 138, 11),
      pxWidget('w-rl-mini', 'rl-tun-status', 572, 384, 300, 138, 12)
    ])
  }
]

export const DEFAULT_LAYOUT_CONFIG: LayoutStateConfig = {
  layoutVersion: CURRENT_LAYOUT_VERSION,
  activeProfileId: 'builtin-default',
  snapToGrid: true,
  gridSize: 16,
  profiles: structuredClone(BUILTIN_LAYOUT_PROFILES)
}

const BUILTIN_PROFILE_MAP: ReadonlyMap<string, LayoutProfile> = new Map(
  BUILTIN_LAYOUT_PROFILES.map((p) => [p.id, p])
)

/**
 * Возвращает чистую заводскую копию встроенного пресета (без themeSnapshot и uiScale).
 */
export function getFreshBuiltinProfile(id: string): LayoutProfile | null {
  const tpl = BUILTIN_PROFILE_MAP.get(id)
  return tpl ? structuredClone(tpl) : null
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return (
      '[' +
      value.map((item) => (item === undefined ? 'null' : stableStringify(item))).join(',') +
      ']'
    )
  }
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(obj[k])).join(',') + '}'
}

const BUILTIN_FACTORY_SIGNATURES: ReadonlyMap<string, string> = new Map(
  BUILTIN_LAYOUT_PROFILES.map((p) => [p.id, stableStringify({ sidebar: p.sidebar, tabs: p.tabs })])
)

/**
 * Проверяет, отличается ли раскладка встроенного пресета (сайдбар или виджеты вкладок)
 * от его чистого заводского состояния.
 */
export function isBuiltinProfileModified(profile: LayoutProfile): boolean {
  if (!profile.builtin) return false
  const factorySig = BUILTIN_FACTORY_SIGNATURES.get(profile.id)
  if (factorySig === undefined) return false
  return stableStringify({ sidebar: profile.sidebar, tabs: profile.tabs }) !== factorySig
}

/**
 * Восстанавливает встроенные пресеты раскладки к их чистым заводским значениям.
 * Если передан `preserveActiveId`, активный встроенный пресет сохраняет свои текущие
 * несохранённые правки (чтобы они не пропали при рестарте), при этом все неактивные
 * встроенные пресеты очищаются до заводских.
 */
export function restoreBuiltinProfiles(
  profiles: LayoutProfile[],
  opts?: { preserveActiveId?: string }
): { profiles: LayoutProfile[]; changed: boolean } {
  let changed = false
  const preserveId = opts?.preserveActiveId

  const next = profiles.map((p) => {
    const factory = BUILTIN_PROFILE_MAP.get(p.id)
    if (!factory) return p

    if (preserveId && p.id === preserveId) {
      if (p.themeSnapshot !== undefined || p.uiScale !== undefined || !p.builtin) {
        changed = true
        const cleaned = structuredClone(p)
        cleaned.builtin = true
        delete cleaned.themeSnapshot
        delete cleaned.uiScale
        return cleaned
      }
      return p
    }

    const dirty =
      !p.builtin ||
      p.name !== factory.name ||
      p.themeSnapshot !== undefined ||
      p.uiScale !== undefined ||
      isBuiltinProfileModified(p)
    if (!dirty) return p

    changed = true
    return structuredClone(factory)
  })

  return { profiles: changed ? next : profiles, changed }
}

export type SaveLayoutProfileResult =
  | { status: 'empty' }
  | { status: 'builtin-conflict'; name: string }
  | { status: 'ok'; existed: boolean; name: string; targetId: string; nextLayout: LayoutStateConfig }

/**
 * Сохраняет текущую раскладку + оформление как пользовательский конфиг, переключает его
 * в активные и возвращает все встроенные пресеты в чистое заводское состояние.
 */
export function buildSavedLayoutProfileUpdate(
  layout: LayoutStateConfig,
  active: LayoutProfile,
  theme: ThemeConfig,
  uiScale: number,
  rawName: string,
  now = Date.now()
): SaveLayoutProfileResult {
  const trimmed = rawName.trim()
  if (!trimmed) return { status: 'empty' }

  const existingIdx = layout.profiles.findIndex(
    (p) => p.name.trim().toLowerCase() === trimmed.toLowerCase()
  )
  const existing = existingIdx >= 0 ? layout.profiles[existingIdx] : null

  if (existing?.builtin) {
    return { status: 'builtin-conflict', name: trimmed }
  }

  const targetId = existing ? existing.id : `profile-${now.toString(36)}`
  const snapshot: LayoutProfile = {
    ...structuredClone(active),
    id: targetId,
    name: trimmed,
    builtin: false,
    themeSnapshot: structuredClone(theme),
    uiScale: uiScale ?? 1
  }

  const mergedProfiles =
    existingIdx >= 0
      ? layout.profiles.map((p, i) => (i === existingIdx ? snapshot : p))
      : [...layout.profiles, snapshot]

  const { profiles: nextProfiles } = restoreBuiltinProfiles(mergedProfiles)

  return {
    status: 'ok',
    existed: Boolean(existing),
    name: trimmed,
    targetId,
    nextLayout: {
      ...layout,
      activeProfileId: targetId,
      profiles: nextProfiles
    }
  }
}

const MAX_PRESERVED_MEDIA_HISTORY = 10

function sameMediaPath(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false
  return a.trim().toLowerCase() === b.trim().toLowerCase()
}

function mergeWallpaperHistoryLists(
  currentActive: { path: string | null | undefined; type: WallpaperType | undefined },
  currentHistory: ReadonlyArray<MediaHistoryItem> | undefined,
  nextHistory: ReadonlyArray<MediaHistoryItem> | undefined,
  nextActivePath: string | null | undefined,
  now: number
): MediaHistoryItem[] {
  const out: MediaHistoryItem[] = []
  const push = (item: MediaHistoryItem): void => {
    if (!item.path || sameMediaPath(item.path, nextActivePath)) return
    if (out.some((x) => sameMediaPath(x.path, item.path))) return
    out.push(item)
  }

  if (currentActive.path && currentActive.type && currentActive.type !== 'none') {
    push({ path: currentActive.path, type: currentActive.type, addedAt: now })
  }
  for (const item of currentHistory ?? []) push(item)
  for (const item of nextHistory ?? []) push(item)
  return out.slice(0, MAX_PRESERVED_MEDIA_HISTORY)
}

function mergeImageHistoryLists(
  currentActivePath: string | null | undefined,
  currentHistory: ReadonlyArray<string> | undefined,
  nextHistory: ReadonlyArray<string> | undefined,
  nextActivePath: string | null | undefined
): string[] {
  const out: string[] = []
  const push = (p: string | null | undefined): void => {
    if (!p || sameMediaPath(p, nextActivePath)) return
    if (out.some((x) => sameMediaPath(x, p))) return
    out.push(p)
  }

  push(currentActivePath)
  for (const p of currentHistory ?? []) push(p)
  for (const p of nextHistory ?? []) push(p)
  return out.slice(0, MAX_PRESERVED_MEDIA_HISTORY)
}

/**
 * Сохраняет глобальную историю загруженных обоев и иконок кнопки при смене конфиг-профиля
 * или сбросе оформления: предыдущие активные медиа добавляются в начало истории, а новые
 * записи из текущей сессии никогда не затираются старым снапшотом профиля.
 */
export function mergeThemeMediaHistories(
  currentTheme: ThemeConfig,
  nextTheme: ThemeConfig,
  now = Date.now()
): ThemeConfig {
  const merged = structuredClone(nextTheme)
  const curWp = currentTheme.wallpaper
  const nxtWp = merged.wallpaper
  if (curWp && nxtWp) {
    nxtWp.history = mergeWallpaperHistoryLists(
      { path: curWp.localPath, type: curWp.type },
      curWp.history,
      nxtWp.history,
      nxtWp.localPath,
      now
    )
    nxtWp.connectedHistory = mergeWallpaperHistoryLists(
      { path: curWp.connectedLocalPath, type: curWp.connectedType },
      curWp.connectedHistory,
      nxtWp.connectedHistory,
      nxtWp.connectedLocalPath,
      now
    )
  }

  const curBtn = currentTheme.connectButton
  const nxtBtn = merged.connectButton
  if (curBtn && nxtBtn) {
    nxtBtn.history = mergeImageHistoryLists(
      curBtn.customImagePath,
      curBtn.history,
      nxtBtn.history,
      nxtBtn.customImagePath
    )
    nxtBtn.connectedHistory = mergeImageHistoryLists(
      curBtn.connectedImagePath,
      curBtn.connectedHistory,
      nxtBtn.connectedHistory,
      nxtBtn.connectedImagePath
    )
  }

  return merged
}

export interface SwitchLayoutProfileResult {
  target: LayoutProfile
  nextLayout: LayoutStateConfig
  theme?: ThemeConfig
  uiScale?: number
}

/**
 * Переключает активный профиль раскладки.
 * - Повторный клик по уже активному встроенному пресету игнорируется (не стирает несохранённые правки).
 * - При переключении все встроенные пресеты возвращаются к заводским значениям.
 * - Встроенные пресеты никогда не возвращают theme/uiScale (сбрасывается только раскладка и виджеты).
 * - При применении сохранённого профиля глобальная история обоев и иконок бережно сохраняется.
 */
export function buildSwitchLayoutProfileUpdate(
  layout: LayoutStateConfig,
  id: string,
  currentTheme?: ThemeConfig,
  now = Date.now()
): SwitchLayoutProfileResult | null {
  const target = layout.profiles.find((p) => p.id === id)
  if (!target) return null
  if (id === layout.activeProfileId && target.builtin) return null

  const { profiles: nextProfiles } = restoreBuiltinProfiles(layout.profiles)
  const resolvedTarget = nextProfiles.find((p) => p.id === id) ?? target

  const result: SwitchLayoutProfileResult = {
    target: resolvedTarget,
    nextLayout: {
      ...layout,
      activeProfileId: id,
      profiles: nextProfiles
    }
  }

  if (!resolvedTarget.builtin) {
    if (resolvedTarget.themeSnapshot) {
      result.theme = currentTheme
        ? mergeThemeMediaHistories(currentTheme, resolvedTarget.themeSnapshot, now)
        : structuredClone(resolvedTarget.themeSnapshot)
    }
    if (typeof resolvedTarget.uiScale === 'number' && Number.isFinite(resolvedTarget.uiScale)) {
      result.uiScale = resolvedTarget.uiScale
    }
  }

  return result
}

/**
 * Удаляет пользовательский профиль, не затрагивая несохранённые правки на активном встроенном пресете.
 */
export function buildDeleteLayoutProfileUpdate(
  layout: LayoutStateConfig,
  id: string
): LayoutStateConfig | null {
  const target = layout.profiles.find((p) => p.id === id)
  if (!target || target.builtin) return null
  const remaining = layout.profiles.filter((p) => p.id !== id)
  const nextActive =
    layout.activeProfileId === id ? remaining[0]?.id ?? 'builtin-default' : layout.activeProfileId
  const { profiles: cleanedRemaining } = restoreBuiltinProfiles(remaining, {
    preserveActiveId: layout.activeProfileId === id ? undefined : nextActive
  })
  return {
    ...layout,
    activeProfileId: nextActive,
    profiles: cleanedRemaining
  }
}

/**
 * Возвращает сброшенное состояние конкретной вкладки (для встроенных — их заводской шаблон).
 */
export function buildResetTabState(profile: LayoutProfile, tabId: EditableTabId): TabLayoutState {
  const freshBuiltin = profile.builtin ? getFreshBuiltinProfile(profile.id) : null
  if (freshBuiltin) {
    return freshBuiltin.tabs[tabId]
  }
  return {
    mode: 'freeform',
    widgets: createDefaultTabWidgets(tabId)
  }
}

const LEGACY_MONOLITH_TYPES: ReadonlySet<WidgetType> = new Set([
  'servers-page-block',
  'rules-page-block',
  'speed-page-block',
  'extras-page-block'
])

const ALL_EDITABLE_TABS: EditableTabId[] = ['dashboard', 'servers', 'rules', 'speed', 'extras']

export interface LegacyWidgetShape {
  x?: number
  y?: number
  w?: number
  h?: number
  nx?: number
  ny?: number
  nw?: number
  nh?: number
  [key: string]: unknown
}

export interface LegacyTabShape {
  mode: 'flow' | 'freeform'
  widgets: LegacyWidgetShape[]
  designWidth?: number
}

/**
 * Конвертирует пиксельные виджеты (v2/v3) в нормализованные доли (v4).
 * Включает детектор залипшего designWidth (когда designWidth > maxRight * 1.3),
 * чтобы старые конфиги после бага с фуллскрином автоматически чинились.
 */
export function migrateTabToNormalized(tab: LegacyTabShape): TabLayoutState {
  const widgets = Array.isArray(tab.widgets) ? tab.widgets : []
  if (widgets.length === 0) return { mode: tab.mode, widgets: [] }

  const isNormalizedWidget = (w: LegacyWidgetShape): boolean =>
    Number.isFinite(w.nx) &&
    Number.isFinite(w.ny) &&
    Number.isFinite(w.nw) &&
    Number.isFinite(w.nh) &&
    (w.nw as number) > 0 &&
    (w.nh as number) > 0

  const allNormalized = widgets.every(isNormalizedWidget)
  if (allNormalized) {
    return {
      mode: tab.mode,
      widgets: widgets.map((w) => {
        const cleaned = { ...w }
        delete cleaned.x
        delete cleaned.y
        delete cleaned.w
        delete cleaned.h
        return cleaned as unknown as WidgetInstance
      })
    }
  }

  let maxRight = 0
  let maxBottom = 0
  let hasNormalized = false
  for (const w of widgets) {
    if (isNormalizedWidget(w)) {
      hasNormalized = true
      continue
    }
    const r = (Number.isFinite(w.x) ? (w.x as number) : 0) + (Number.isFinite(w.w) ? (w.w as number) : 160)
    const b = (Number.isFinite(w.y) ? (w.y as number) : 0) + (Number.isFinite(w.h) ? (w.h as number) : 80)
    if (r > maxRight) maxRight = r
    if (b > maxBottom) maxBottom = b
  }

  const dw = Number.isFinite(tab.designWidth) ? (tab.designWidth as number) : 0
  const designWidthLooksStale = !hasNormalized && dw > 0 && maxRight > 0 && dw > maxRight * 1.3
  const refW = designWidthLooksStale
    ? Math.max(REF_VIEWPORT_W, maxRight + 16)
    : Math.max(dw || REF_VIEWPORT_W, maxRight + 16)

  const refH = maxBottom <= 640 ? REF_VIEWPORT_H : Math.min(980, maxBottom + 24)

  const migrated: WidgetInstance[] = widgets.map((w) => {
    if (isNormalizedWidget(w)) {
      const cleaned = { ...w }
      delete cleaned.x
      delete cleaned.y
      delete cleaned.w
      delete cleaned.h
      return cleaned as unknown as WidgetInstance
    }
    const { x = 0, y = 0, w: pw = 160, h: ph = 80, ...rest } = w
    const safeX = Number.isFinite(x) ? x : 0
    const safeY = Number.isFinite(y) ? y : 0
    const safeW = Number.isFinite(pw) ? pw : 160
    const safeH = Number.isFinite(ph) ? ph : 80
    return {
      ...(rest as Omit<WidgetInstance, 'nx' | 'ny' | 'nw' | 'nh'>),
      nx: round5(Math.max(0, safeX) / refW),
      ny: round5(Math.max(0, safeY) / refH),
      nw: round5(Math.max(24, safeW) / refW),
      nh: round5(Math.max(20, safeH) / refH)
    }
  })

  return { mode: tab.mode, widgets: migrated }
}

export function migrateLayoutConfig(raw: Partial<LayoutStateConfig> | undefined | null): {
  layout: LayoutStateConfig
  migrated: boolean
} {
  if (!raw || !Array.isArray(raw.profiles) || raw.profiles.length === 0) {
    return { layout: structuredClone(DEFAULT_LAYOUT_CONFIG), migrated: true }
  }
  if (raw.layoutVersion === CURRENT_LAYOUT_VERSION) {
    const typed = raw as LayoutStateConfig
    const { profiles: cleanedProfiles, changed } = restoreBuiltinProfiles(typed.profiles, {
      preserveActiveId: typed.activeProfileId
    })
    if (!changed) {
      return { layout: typed, migrated: false }
    }
    return {
      layout: { ...typed, profiles: cleanedProfiles },
      migrated: true
    }
  }

  const injectV5Enhancements = (prof: LayoutProfile): void => {
    // 1. Add routing-mode-pill above connect button on dashboard if missing
    const dash = prof.tabs.dashboard
    if (dash && !dash.widgets.some((w) => w.type === 'routing-mode-pill')) {
      const btn = dash.widgets.find((w) => w.type === 'connect-button' || w.type === 'connect-orb-only')
      const pillNw = round5(216 / REF_VIEWPORT_W)
      const pillNh = round5(38 / REF_VIEWPORT_H)
      const pillNx = btn
        ? round5(Math.max(0.01, Math.min(1 - pillNw - 0.01, btn.nx + (btn.nw - pillNw) / 2)))
        : round5(26 / REF_VIEWPORT_W)
      const pillNy = btn ? round5(Math.max(0.01, btn.ny - pillNh - 0.015)) : round5(12 / REF_VIEWPORT_H)
      const maxZ = dash.widgets.reduce((m, w) => Math.max(m, w.zIndex), 1)
      dash.widgets.unshift({
        id: `w-routing-mode-${prof.id}`,
        type: 'routing-mode-pill',
        nx: pillNx,
        ny: pillNy,
        nw: pillNw,
        nh: pillNh,
        zIndex: maxZ + 1,
        hasCustomSize: false
      })
    }
    // 2. Refresh default title/subtitle of rules page header if still on legacy text
    const rulesTab = prof.tabs.rules
    if (rulesTab) {
      for (const w of rulesTab.widgets) {
        if (w.type === 'page-header' && w.props?.defaultTitle === 'Сайты и Игры') {
          w.props = {
            ...w.props,
            defaultTitle: 'Маршрутизация',
            defaultSubtitle:
              'Раздельный трафик: управляйте тем, какие сайты и приложения идут через VPN, а какие напрямую или через Zapret'
          }
        }
      }
      // 3. v6: Add dedicated Game Server board right below Apps list on Routing tab if missing
      const hasGameBoard = rulesTab.widgets.some((w) => w.type === 'rules-game-server')
      const appsBoard = rulesTab.widgets.find((w) => w.type === 'rules-apps-list')
      if (!hasGameBoard && appsBoard) {
        const maxZ = rulesTab.widgets.reduce((m, w) => Math.max(m, w.zIndex), 1)
        const nextNy = round5(appsBoard.ny + appsBoard.nh + 12 / REF_VIEWPORT_H)
        rulesTab.widgets.push({
          id: `w-rules-game-${prof.id}`,
          type: 'rules-game-server',
          nx: appsBoard.nx,
          ny: nextNy,
          nw: appsBoard.nw,
          nh: round5(168 / REF_VIEWPORT_H),
          zIndex: maxZ + 1,
          hasCustomSize: false
        })
      }
    }
  }

  const nextProfiles: LayoutProfile[] = raw.profiles.map((prof) => {
    const cloned = structuredClone(prof)
    if (!cloned.builtin) {
      // Preserve custom user profiles 1-to-1; normalize coordinates and ensure missing tabs exist
      for (const tabId of ALL_EDITABLE_TABS) {
        const tab = cloned.tabs[tabId] as unknown as LegacyTabShape | undefined
        if (!tab) {
          cloned.tabs[tabId] = { mode: 'flow', widgets: createDefaultTabWidgets(tabId) }
        } else {
          cloned.tabs[tabId] = migrateTabToNormalized(tab)
        }
      }
      injectV5Enhancements(cloned)
      return cloned
    }

    // Built-in profiles: upgrade legacy monolith/v2 dashboards first, then normalize all tabs to v5
    for (const tabId of ALL_EDITABLE_TABS) {
      const tab = cloned.tabs[tabId] as unknown as LegacyTabShape | undefined
      if (!tab || !Array.isArray(tab.widgets) || tab.widgets.length === 0) {
        cloned.tabs[tabId] = { mode: 'flow', widgets: createDefaultTabWidgets(tabId) }
        continue
      }
      const isLegacyMonolith =
        tab.widgets.length === 1 && LEGACY_MONOLITH_TYPES.has(tab.widgets[0].type as WidgetType)
      const isLegacyDefaultDashboard =
        tabId === 'dashboard' &&
        tab.mode === 'flow' &&
        tab.widgets.some((w) => w.type === 'active-server-card')

      if (isLegacyMonolith || isLegacyDefaultDashboard) {
        if (cloned.id === 'builtin-minimal' && tabId === 'dashboard') {
          cloned.tabs[tabId] = migrateTabToNormalized(tab)
          continue
        }
        if (cloned.id === 'builtin-detailed' && tabId === 'dashboard') {
          const hasLegacyCard = tab.widgets.some((w) => w.type === 'active-server-card')
          if (hasLegacyCard) {
            const legacyExtras = tab.widgets.filter(
              (w) =>
                !['connect-button', 'active-server-card', 'metric-dl', 'metric-ul', 'metric-ping', 'traffic-chart'].includes(
                  String(w.type)
                )
            )
            const normalizedExtras = migrateTabToNormalized({
              mode: tab.mode,
              widgets: legacyExtras,
              designWidth: tab.designWidth
            }).widgets
            cloned.tabs[tabId] = {
              mode: tab.mode,
              widgets: [...createDefaultDashboardWidgets(), ...normalizedExtras]
            }
          } else {
            cloned.tabs[tabId] = migrateTabToNormalized(tab)
          }
          continue
        }
        cloned.tabs[tabId] = {
          mode: tab.mode,
          widgets: createDefaultTabWidgets(tabId)
        }
        continue
      }

      cloned.tabs[tabId] = migrateTabToNormalized(tab)
    }
    injectV5Enhancements(cloned)
    return cloned
  })

  const activeProfileId = raw.activeProfileId || 'builtin-default'
  const { profiles: cleanedProfiles } = restoreBuiltinProfiles(nextProfiles, {
    preserveActiveId: activeProfileId
  })

  return {
    layout: {
      layoutVersion: CURRENT_LAYOUT_VERSION,
      activeProfileId,
      snapToGrid: raw.snapToGrid ?? true,
      gridSize: raw.gridSize ?? 16,
      profiles: cleanedProfiles
    },
    migrated: true
  }
}
