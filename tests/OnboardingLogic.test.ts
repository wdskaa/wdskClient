import { describe, expect, it } from 'vitest'
import { DEFAULT_CONFIG } from '../src/shared/constants'
import { ANIMATION_PRESETS } from '../src/shared/animationPresets'
import { buildOnboardingCommitPatch } from '../src/shared/onboardingLogic'
import { detectWallpaperType } from '../src/renderer/services/mediaHistory'

describe('buildOnboardingCommitPatch', () => {
  it('returns only onboardingCompleted when user did not stage any visual changes', () => {
    const patch = buildOnboardingCommitPatch(structuredClone(DEFAULT_CONFIG), {})
    expect(patch).toEqual({ onboardingCompleted: true })
  })

  it('commits staged layout profile and animation preset without clobbering profiles array', () => {
    const cfg = structuredClone(DEFAULT_CONFIG)
    const patch = buildOnboardingCommitPatch(cfg, {
      layoutProfileId: 'builtin-minimal',
      animationPreset: 'energetic'
    })

    expect(patch.onboardingCompleted).toBe(true)
    expect(patch.layout).toEqual({ activeProfileId: 'builtin-minimal' })
    expect(patch.theme?.animations).toEqual({
      enabled: true,
      preset: 'energetic',
      ...ANIMATION_PRESETS.energetic
    })
    expect(patch.theme?.surface).toEqual({ animations: true })
    expect(patch.theme?.wallpaper).toBeUndefined()
  })

  it('commits staged wallpaper, updates deduplicated history (max 10), and sets ambilight', () => {
    const cfg = structuredClone(DEFAULT_CONFIG)
    cfg.theme.wallpaper.type = 'image'
    cfg.theme.wallpaper.localPath = 'C:\\old.png'
    cfg.theme.wallpaper.history = [
      { path: 'C:\\new.mp4', type: 'video', addedAt: 100 },
      { path: 'C:\\prev2.jpg', type: 'image', addedAt: 200 }
    ]

    const patch = buildOnboardingCommitPatch(
      cfg,
      {
        wallpaper: {
          path: 'C:\\new.mp4',
          type: 'video',
          ambilightEnabled: true
        }
      },
      9999
    )

    expect(patch.theme?.wallpaper?.type).toBe('video')
    expect(patch.theme?.wallpaper?.localPath).toBe('C:\\new.mp4')
    expect(patch.theme?.wallpaper?.history).toEqual([
      { path: 'C:\\old.png', type: 'image', addedAt: 9999 },
      { path: 'C:\\prev2.jpg', type: 'image', addedAt: 200 }
    ])
    expect(patch.theme?.ambilight).toEqual({ enabled: true })
  })

  it('ignores unknown layoutProfileId safely', () => {
    const cfg = structuredClone(DEFAULT_CONFIG)
    cfg.layout.profiles = cfg.layout.profiles.filter((p) => p.id !== 'builtin-detailed')
    const patch = buildOnboardingCommitPatch(cfg, {
      layoutProfileId: 'builtin-detailed'
    })
    expect(patch.layout).toBeUndefined()
  })
})

describe('detectWallpaperType', () => {
  it('detects images, gifs, and videos including extended formats', () => {
    expect(detectWallpaperType('C:\\wall\\pic.png')).toBe('image')
    expect(detectWallpaperType('C:\\wall\\pic.avif')).toBe('image')
    expect(detectWallpaperType('C:\\wall\\pic.BMP')).toBe('image')
    expect(detectWallpaperType('C:\\wall\\anim.GIF')).toBe('gif')
    expect(detectWallpaperType('C:\\wall\\clip.mp4')).toBe('video')
    expect(detectWallpaperType('C:\\wall\\clip.webm')).toBe('video')
    expect(detectWallpaperType('C:\\wall\\clip.MOV')).toBe('video')
  })
})
