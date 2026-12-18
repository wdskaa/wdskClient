import type { AppConfig, CursorColorMode, CursorEffectsConfig, CursorEffectType } from '../../shared/types/config'
import type { WdskThemePreset } from '../../shared/types/ipc'
import { DEFAULT_CONFIG } from '../../shared/constants'
import { migrateLayoutConfig } from '../../shared/layoutPresets'

const VALID_CURSOR_EFFECTS: ReadonlySet<CursorEffectType> = new Set([
  'antigravity',
  'orb-follow',
  'particles-trail',
  'ribbon',
  'constellation',
  'gravity-grid',
  'hearts',
  'sparkles'
])
const VALID_CURSOR_COLORS: ReadonlySet<CursorColorMode> = new Set(['accent', 'antigravity', 'rainbow'])

function clampNum(val: unknown, fallback: number, min: number, max: number): number {
  return typeof val === 'number' && Number.isFinite(val) ? Math.min(max, Math.max(min, val)) : fallback
}

function sanitizeCursorEffects(
  raw: unknown,
  fallback: CursorEffectsConfig
): CursorEffectsConfig {
  if (!raw || typeof raw !== 'object') return { ...fallback }
  const r = raw as Partial<CursorEffectsConfig>
  return {
    enabled: typeof r.enabled === 'boolean' ? r.enabled : fallback.enabled,
    effect: r.effect && VALID_CURSOR_EFFECTS.has(r.effect) ? r.effect : fallback.effect,
    colorMode: r.colorMode && VALID_CURSOR_COLORS.has(r.colorMode) ? r.colorMode : fallback.colorMode,
    layer: r.layer === 'behind-ui' || r.layer === 'over-ui' ? r.layer : fallback.layer,
    intensity: clampNum(r.intensity, fallback.intensity, 20, 100),
    radius: clampNum(r.radius, fallback.radius, 80, 360),
    speed: clampNum(r.speed, fallback.speed, 0.3, 2.5),
    size: clampNum(r.size, fallback.size, 0.5, 2.0),
    clickBurst: typeof r.clickBurst === 'boolean' ? r.clickBurst : fallback.clickBurst
  }
}

/**
 * Produces a privacy-safe design & layout preset without any subscriptions,
 * VPN servers/keys, routing rules, hotkeys, or private local file paths.
 */
export function sanitizeThemeForExport(config: AppConfig): WdskThemePreset {
  const theme = structuredClone(config.theme)

  const stripThemePaths = (t: AppConfig['theme']): void => {
    t.wallpaper.localPath = null
    t.wallpaper.type = 'none'
    t.wallpaper.connectedLocalPath = null
    t.wallpaper.connectedType = 'none'
    t.wallpaper.history = []
    t.wallpaper.connectedHistory = []

    t.connectButton.customSvgPath = null
    t.connectButton.customImagePath = null
    t.connectButton.connectedImagePath = null
    t.connectButton.history = []
    t.connectButton.connectedHistory = []
    t.ambilight.lastLiveAccentHex = null
  }

  stripThemePaths(theme)

  // Strip server-specific pinned server-pill widgets & local paths so nothing personal leaks
  const layout = structuredClone(config.layout)
  for (const profile of layout.profiles) {
    if (profile.themeSnapshot) {
      stripThemePaths(profile.themeSnapshot)
    }
    for (const tabKey of Object.keys(profile.tabs) as Array<keyof typeof profile.tabs>) {
      const tab = profile.tabs[tabKey]
      if (!tab || !Array.isArray(tab.widgets)) continue
      tab.widgets = tab.widgets
        .filter((w) => w.type !== 'server-pill' && w.type !== 'custom-media' && !w.props?.serverId)
        .map((w) => {
          if (w.props?.serverIds) {
            return { ...w, props: { ...w.props, serverIds: [] } }
          }
          return w
        })
    }
  }

  return {
    kind: 'wdsk-theme-preset',
    version: 1,
    exportedAt: Date.now(),
    uiScale: config.uiScale ?? 1,
    theme,
    layout
  }
}

export function validateAndMergeThemePreset(raw: unknown, currentConfig: AppConfig): AppConfig {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Файл пресета повреждён или не является JSON-объектом')
  }
  const obj = raw as Partial<WdskThemePreset>
  if (obj.kind !== 'wdsk-theme-preset' || obj.version !== 1 || !obj.theme || !obj.layout) {
    throw new Error('Неверный формат файла — ожидается пресет темы wdskClient')
  }

  if (typeof obj.theme !== 'object' || !Array.isArray(obj.layout.profiles)) {
    throw new Error('Повреждённая структура темы или раскладки в файле пресета')
  }

  const defTheme = structuredClone(DEFAULT_CONFIG.theme)
  const rawTheme = structuredClone(obj.theme)
  const deepMergedTheme: AppConfig['theme'] = {
    ...defTheme,
    wallpaper: {
      ...defTheme.wallpaper,
      ...(rawTheme.wallpaper && typeof rawTheme.wallpaper === 'object' ? rawTheme.wallpaper : {})
    },
    ambilight: {
      ...defTheme.ambilight,
      ...(rawTheme.ambilight && typeof rawTheme.ambilight === 'object' ? rawTheme.ambilight : {})
    },
    surface: {
      ...defTheme.surface,
      ...(rawTheme.surface && typeof rawTheme.surface === 'object' ? rawTheme.surface : {})
    },
    connectButton: {
      ...defTheme.connectButton,
      ...(rawTheme.connectButton && typeof rawTheme.connectButton === 'object'
        ? rawTheme.connectButton
        : {})
    },
    animations: {
      ...defTheme.animations,
      ...(rawTheme.animations && typeof rawTheme.animations === 'object' ? rawTheme.animations : {})
    },
    cursorEffects: sanitizeCursorEffects(rawTheme.cursorEffects, defTheme.cursorEffects)
  }

  const sanitizedTheme = sanitizeThemeForExport({
    ...structuredClone(DEFAULT_CONFIG),
    uiScale:
      typeof obj.uiScale === 'number' &&
      Number.isFinite(obj.uiScale) &&
      obj.uiScale >= 0.75 &&
      obj.uiScale <= 1.3
        ? obj.uiScale
        : currentConfig.uiScale,
    theme: deepMergedTheme,
    layout: structuredClone(obj.layout)
  })

  const { layout: migratedLayout } = migrateLayoutConfig(sanitizedTheme.layout)

  // Preserve current user's local media paths/history if imported preset has none,
  // while applying colors, surface, animations, button shape, and layout!
  const mergedTheme = sanitizedTheme.theme
  mergedTheme.wallpaper = {
    ...mergedTheme.wallpaper,
    type: currentConfig.theme.wallpaper.type,
    localPath: currentConfig.theme.wallpaper.localPath,
    connectedType: currentConfig.theme.wallpaper.connectedType,
    connectedLocalPath: currentConfig.theme.wallpaper.connectedLocalPath,
    history: [...(currentConfig.theme.wallpaper.history ?? [])],
    connectedHistory: [...(currentConfig.theme.wallpaper.connectedHistory ?? [])]
  }
  mergedTheme.ambilight = {
    ...mergedTheme.ambilight,
    lastLiveAccentHex: currentConfig.theme.ambilight.lastLiveAccentHex ?? null
  }
  mergedTheme.connectButton = {
    ...mergedTheme.connectButton,
    customImagePath: currentConfig.theme.connectButton.customImagePath,
    connectedImagePath: currentConfig.theme.connectButton.connectedImagePath,
    customSvgPath: currentConfig.theme.connectButton.customSvgPath,
    history: [...(currentConfig.theme.connectButton.history ?? [])],
    connectedHistory: [...(currentConfig.theme.connectButton.connectedHistory ?? [])]
  }

  return {
    ...structuredClone(currentConfig),
    uiScale: sanitizedTheme.uiScale,
    theme: mergedTheme,
    layout: migratedLayout
  }
}
