import { describe, expect, it } from 'vitest'
import { DEFAULT_CONFIG } from '../src/shared/constants'
import { BUILTIN_LAYOUT_PROFILES } from '../src/shared/layoutPresets'
import { computeSaveConfigSummary } from '../src/shared/saveConfigSummary'
import type { LayoutProfile } from '../src/shared/types/layout'

describe('computeSaveConfigSummary', () => {
  it('returns empty items when nothing differs from factory defaults', () => {
    const cfg = structuredClone(DEFAULT_CONFIG)
    const active = cfg.layout.profiles[0]
    const res = computeSaveConfigSummary({
      activeProfile: active,
      theme: cfg.theme,
      uiScale: cfg.uiScale
    })
    expect(res.mode).toBe('new')
    expect(res.items).toEqual([])
  })

  it('reports ONLY wallpaper and cursor effect when user changed only those two', () => {
    const cfg = structuredClone(DEFAULT_CONFIG)
    const active = cfg.layout.profiles[0]
    cfg.theme.wallpaper.type = 'image'
    cfg.theme.wallpaper.localPath = 'C:\\wall\\custom.png'
    cfg.theme.cursorEffects.effect = 'constellation'

    const res = computeSaveConfigSummary({
      activeProfile: active,
      theme: cfg.theme,
      uiScale: 1
    })
    expect(res.mode).toBe('new')
    expect(res.items.map((i) => i.kind)).toEqual(['wallpaper', 'cursor'])
  })

  it('ignores volatile wallpaper history and lastLiveAccentHex noise', () => {
    const cfg = structuredClone(DEFAULT_CONFIG)
    const active = cfg.layout.profiles[0]
    cfg.theme.wallpaper.history = [{ path: 'C:\\old.png', type: 'image', addedAt: 1 }]
    cfg.theme.ambilight.lastLiveAccentHex = '#ff0088'

    const res = computeSaveConfigSummary({
      activeProfile: active,
      theme: cfg.theme,
      uiScale: 1
    })
    expect(res.items).toEqual([])
  })

  it('diffs only actual changes against target profile when overwriting', () => {
    const baseTheme = structuredClone(DEFAULT_CONFIG.theme)
    baseTheme.wallpaper.type = 'image'
    baseTheme.wallpaper.localPath = 'C:\\wall\\v1.png'
    baseTheme.ambilight.enabled = true

    const existing: LayoutProfile = {
      ...structuredClone(BUILTIN_LAYOUT_PROFILES[1]),
      id: 'profile-test',
      name: 'TestStyle',
      builtin: false,
      themeSnapshot: structuredClone(baseTheme),
      uiScale: 1
    }

    // Identical state -> 0 changed items
    const same = computeSaveConfigSummary({
      activeProfile: structuredClone(existing),
      theme: structuredClone(baseTheme),
      uiScale: 1,
      overwriteTarget: existing
    })
    expect(same.mode).toBe('overwrite')
    expect(same.targetName).toBe('TestStyle')
    expect(same.items).toEqual([])

    // Change only cursor effect and scale -> reports ONLY cursor + scale
    const editedTheme = structuredClone(baseTheme)
    editedTheme.cursorEffects.effect = 'hearts'
    const changed = computeSaveConfigSummary({
      activeProfile: structuredClone(existing),
      theme: editedTheme,
      uiScale: 1.15,
      overwriteTarget: existing
    })
    expect(changed.mode).toBe('overwrite')
    expect(changed.items.map((i) => i.kind)).toEqual(['cursor', 'scale'])
    expect(changed.items[1].label).toBe('Масштаб 115%')
  })
})
