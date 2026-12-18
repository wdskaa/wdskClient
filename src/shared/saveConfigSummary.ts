import { DEFAULT_CONFIG } from './constants'
import { BUILTIN_LAYOUT_PROFILES, stableStringify } from './layoutPresets'
import type { ThemeConfig } from './types/config'
import type { LayoutProfile } from './types/layout'

export type SaveSummaryKind =
  | 'layout'
  | 'wallpaper'
  | 'color'
  | 'button'
  | 'cursor'
  | 'animations'
  | 'surface'
  | 'scale'

export interface SaveSummaryItem {
  kind: SaveSummaryKind
  label: string
}

export interface SaveConfigSummary {
  mode: 'new' | 'overwrite'
  targetName?: string
  items: SaveSummaryItem[]
}

function stripWallpaperHistory(w: ThemeConfig['wallpaper']) {
  return {
    type: w.type,
    localPath: w.localPath,
    dualModeEnabled: Boolean(w.dualModeEnabled),
    connectedType: w.connectedType,
    connectedLocalPath: w.connectedLocalPath,
    dimOpacity: w.dimOpacity,
    blurPx: w.blurPx,
    pauseWhenHidden: w.pauseWhenHidden
  }
}

function stripAmbilightVolatile(a: ThemeConfig['ambilight']) {
  return {
    enabled: a.enabled,
    intervalMs: a.intervalMs,
    smoothingAlpha: a.smoothingAlpha,
    manualAccentHex: a.manualAccentHex.trim().toLowerCase()
  }
}

function stripConnectButtonHistory(b: ThemeConfig['connectButton']) {
  return {
    shape: b.shape,
    customSvgPath: b.customSvgPath ?? null,
    customImagePath: b.customImagePath ?? null,
    dualModeEnabled: Boolean(b.dualModeEnabled),
    connectedImagePath: b.connectedImagePath ?? null,
    customImagePulseAutoColor: Boolean(b.customImagePulseAutoColor),
    neonGlow: b.neonGlow,
    pulseRing: b.pulseRing
  }
}

function stripSurfaceVolatile(s: ThemeConfig['surface']) {
  return {
    cleanMode: s.cleanMode,
    cardOpacity: s.cardOpacity,
    glassBlur: s.glassBlur,
    lightEffects: s.lightEffects,
    glowStrength: s.glowStrength
  }
}

function layoutSig(profile: Pick<LayoutProfile, 'sidebar' | 'tabs'>): string {
  return stableStringify({ sidebar: profile.sidebar, tabs: profile.tabs })
}

const DEFAULT_LAYOUT_SIG = layoutSig(BUILTIN_LAYOUT_PROFILES[0])

/**
 * Вычисляет реальный список изменённых разделов, которые будут сохранены в конфиг:
 * - Для нового конфига: сравнивает текущее состояние с заводским профилем и дефолтной темой.
 * - При перезаписи существующего: сравнивает с уже сохранённым снимком этого конфига.
 */
export function computeSaveConfigSummary(params: {
  activeProfile: LayoutProfile
  theme: ThemeConfig
  uiScale: number
  overwriteTarget?: LayoutProfile | null
}): SaveConfigSummary {
  const { activeProfile, theme, uiScale, overwriteTarget } = params
  const isOverwrite = Boolean(overwriteTarget && !overwriteTarget.builtin)
  const baseTheme = isOverwrite && overwriteTarget?.themeSnapshot
    ? overwriteTarget.themeSnapshot
    : DEFAULT_CONFIG.theme
  const baseScale = isOverwrite && typeof overwriteTarget?.uiScale === 'number'
    ? overwriteTarget.uiScale
    : 1
  const baseLayoutSig = isOverwrite && overwriteTarget
    ? layoutSig(overwriteTarget)
    : DEFAULT_LAYOUT_SIG

  const items: SaveSummaryItem[] = []

  if (layoutSig(activeProfile) !== baseLayoutSig) {
    items.push({ kind: 'layout', label: 'Раскладка и виджеты' })
  }

  if (
    stableStringify(stripWallpaperHistory(theme.wallpaper)) !==
    stableStringify(stripWallpaperHistory(baseTheme.wallpaper))
  ) {
    items.push({ kind: 'wallpaper', label: 'Обои' })
  }

  if (
    stableStringify(stripAmbilightVolatile(theme.ambilight)) !==
    stableStringify(stripAmbilightVolatile(baseTheme.ambilight))
  ) {
    items.push({ kind: 'color', label: 'Цвета / Ambilight' })
  }

  if (
    stableStringify(stripConnectButtonHistory(theme.connectButton)) !==
    stableStringify(stripConnectButtonHistory(baseTheme.connectButton))
  ) {
    items.push({ kind: 'button', label: 'Кнопка VPN' })
  }

  if (stableStringify(theme.cursorEffects) !== stableStringify(baseTheme.cursorEffects)) {
    items.push({ kind: 'cursor', label: 'Эффект курсора' })
  }

  if (stableStringify(theme.animations) !== stableStringify(baseTheme.animations)) {
    items.push({ kind: 'animations', label: 'Анимации' })
  }

  if (
    stableStringify(stripSurfaceVolatile(theme.surface)) !==
    stableStringify(stripSurfaceVolatile(baseTheme.surface))
  ) {
    items.push({ kind: 'surface', label: 'Панели и стекло' })
  }

  const normalizedScale = Number.isFinite(uiScale) ? uiScale : 1
  if (Math.abs(normalizedScale - baseScale) > 0.001) {
    items.push({ kind: 'scale', label: `Масштаб ${Math.round(normalizedScale * 100)}%` })
  }

  return {
    mode: isOverwrite ? 'overwrite' : 'new',
    ...(isOverwrite && overwriteTarget ? { targetName: overwriteTarget.name } : {}),
    items
  }
}
