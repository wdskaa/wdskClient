import { ANIMATION_PRESETS } from './animationPresets'
import type { AnimationPresetId, AppConfig, MediaHistoryItem, WallpaperType } from './types/config'
import type { DeepPartial } from './types/ipc'

export type OnboardingScreenId =
  | 'welcome'
  | 'ask-setup'
  | 'overview'
  | 'wizard'
  | 'layout'
  | 'animations'
  | 'wallpaper'
  | 'farewell'

export type BuiltinLayoutProfileId = 'builtin-default' | 'builtin-minimal' | 'builtin-detailed'
export type BuiltinAnimationPresetId = Exclude<AnimationPresetId, 'custom'>

export interface StagedWallpaper {
  path: string
  type: Exclude<WallpaperType, 'none'>
  ambilightEnabled: boolean
}

export interface OnboardingStagedChanges {
  layoutProfileId?: BuiltinLayoutProfileId
  animationPreset?: BuiltinAnimationPresetId
  wallpaper?: StagedWallpaper
}

const MAX_WALLPAPER_HISTORY = 10

function sameMediaPath(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase()
}

function mergeWallpaperHistory(
  existingHistory: ReadonlyArray<MediaHistoryItem> | undefined,
  prevPath: string | null,
  prevType: WallpaperType,
  nextPath: string,
  now: number
): MediaHistoryItem[] {
  const filtered = (existingHistory ?? []).filter((item) => !sameMediaPath(item.path, nextPath))
  const out: MediaHistoryItem[] = []

  if (prevPath && prevType !== 'none' && !sameMediaPath(prevPath, nextPath)) {
    out.push({ path: prevPath, type: prevType, addedAt: now })
  }

  for (const item of filtered) {
    if (out.some((x) => sameMediaPath(x.path, item.path))) continue
    out.push(item)
    if (out.length >= MAX_WALLPAPER_HISTORY) break
  }

  return out.slice(0, MAX_WALLPAPER_HISTORY)
}

/**
 * Builds a single atomic config patch for completing the onboarding flow.
 * Strictly preserves any settings the user did not explicitly change.
 */
export function buildOnboardingCommitPatch(
  currentConfig: AppConfig,
  staged: OnboardingStagedChanges,
  now = Date.now()
): DeepPartial<AppConfig> {
  const patch: DeepPartial<AppConfig> = {
    onboardingCompleted: true
  }

  if (staged.layoutProfileId) {
    const profileExists = (currentConfig.layout?.profiles ?? []).some(
      (p) => p.id === staged.layoutProfileId
    )
    if (profileExists) {
      patch.layout = {
        activeProfileId: staged.layoutProfileId
      }
    }
  }

  const themePatch: NonNullable<DeepPartial<AppConfig>['theme']> = {}
  let hasThemeChanges = false

  if (staged.animationPreset) {
    themePatch.animations = {
      enabled: true,
      preset: staged.animationPreset,
      ...ANIMATION_PRESETS[staged.animationPreset]
    }
    themePatch.surface = {
      animations: true
    }
    hasThemeChanges = true
  }

  if (staged.wallpaper) {
    const wp = currentConfig.theme.wallpaper
    const nextHistory = mergeWallpaperHistory(
      wp.history,
      wp.localPath,
      wp.type,
      staged.wallpaper.path,
      now
    )
    themePatch.wallpaper = {
      type: staged.wallpaper.type,
      localPath: staged.wallpaper.path,
      history: nextHistory
    }
    themePatch.ambilight = {
      enabled: staged.wallpaper.ambilightEnabled
    }
    hasThemeChanges = true
  }

  if (hasThemeChanges) {
    patch.theme = themePatch
  }

  return patch
}
