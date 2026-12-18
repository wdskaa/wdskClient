import { describe, expect, it } from 'vitest'
import { DEFAULT_CONFIG } from '../src/shared/constants'
import {
  buildDeleteLayoutProfileUpdate,
  buildResetTabState,
  buildSavedLayoutProfileUpdate,
  buildSwitchLayoutProfileUpdate,
  isBuiltinProfileModified,
  mergeThemeMediaHistories
} from '../src/shared/layoutPresets'
import type { LayoutProfile, LayoutStateConfig } from '../src/shared/types/layout'

function activeProfileOf(layout: LayoutStateConfig): LayoutProfile {
  return layout.profiles.find((p) => p.id === layout.activeProfileId)!
}

describe('built-in layout profile transitions', () => {
  it('saves modified builtin-minimal into a custom profile and immediately resets builtin-minimal without touching theme', () => {
    const cfg = structuredClone(DEFAULT_CONFIG)
    cfg.theme.ambilight.manualAccentHex = '#ff2e93'
    cfg.theme.wallpaper.type = 'image'
    cfg.theme.wallpaper.localPath = 'C:\\wall\\anime.png'
    cfg.uiScale = 1.1

    // 1. Switch to builtin-minimal
    const toMin = buildSwitchLayoutProfileUpdate(cfg.layout, 'builtin-minimal')!
    expect(toMin).not.toBeNull()
    expect(toMin.theme).toBeUndefined()
    expect(toMin.uiScale).toBeUndefined()
    cfg.layout = toMin.nextLayout
    expect(cfg.layout.activeProfileId).toBe('builtin-minimal')

    // 2. Customize layout while on builtin-minimal
    const liveMin = activeProfileOf(cfg.layout)
    liveMin.tabs.dashboard.widgets[0].nx = 0.08
    liveMin.tabs.dashboard.widgets.push({
      id: 'w-custom-gif',
      type: 'custom-media',
      nx: 0.7,
      ny: 0.1,
      nw: 0.2,
      nh: 0.3,
      zIndex: 10,
      hasCustomSize: true
    })
    expect(isBuiltinProfileModified(liveMin)).toBe(true)

    // 3. Save as custom profile "wdsk"
    const saved = buildSavedLayoutProfileUpdate(cfg.layout, liveMin, cfg.theme, cfg.uiScale, 'wdsk', 1000)
    expect(saved.status).toBe('ok')
    if (saved.status !== 'ok') return
    cfg.layout = saved.nextLayout

    const wdsk = cfg.layout.profiles.find((p) => p.name === 'wdsk')!
    const minimal = cfg.layout.profiles.find((p) => p.id === 'builtin-minimal')!

    expect(cfg.layout.activeProfileId).toBe(wdsk.id)
    expect(wdsk.builtin).toBe(false)
    expect(wdsk.tabs.dashboard.widgets.some((w) => w.id === 'w-custom-gif')).toBe(true)
    expect(wdsk.themeSnapshot?.ambilight.manualAccentHex).toBe('#ff2e93')
    expect(wdsk.uiScale).toBe(1.1)

    // builtin-minimal is immediately clean factory default again
    expect(isBuiltinProfileModified(minimal)).toBe(false)
    expect(minimal.tabs.dashboard.widgets.some((w) => w.id === 'w-custom-gif')).toBe(false)

    // 4. Switch back to builtin-minimal -> factory layout only, NO theme/uiScale reset
    const backToMin = buildSwitchLayoutProfileUpdate(cfg.layout, 'builtin-minimal')!
    expect(backToMin).not.toBeNull()
    expect(backToMin.theme).toBeUndefined()
    expect(backToMin.uiScale).toBeUndefined()
    expect(isBuiltinProfileModified(activeProfileOf(backToMin.nextLayout))).toBe(false)
  })

  it('ignores re-clicking active dirty built-in preset, but discards unsaved edits when switching away and back', () => {
    const cfg = structuredClone(DEFAULT_CONFIG)
    cfg.layout = buildSwitchLayoutProfileUpdate(cfg.layout, 'builtin-minimal')!.nextLayout

    const liveMin = activeProfileOf(cfg.layout)
    liveMin.tabs.dashboard.widgets[0].nx = 0.04

    // Accidental re-click on active builtin-minimal -> no-op (null)
    expect(buildSwitchLayoutProfileUpdate(cfg.layout, 'builtin-minimal')).toBeNull()

    // Switch to builtin-detailed, then back to builtin-minimal -> clean factory default
    const toDet = buildSwitchLayoutProfileUpdate(cfg.layout, 'builtin-detailed')!
    expect(toDet.theme).toBeUndefined()
    expect(toDet.uiScale).toBeUndefined()
    expect(isBuiltinProfileModified(toDet.nextLayout.profiles.find((p) => p.id === 'builtin-minimal')!)).toBe(
      false
    )

    const backMin = buildSwitchLayoutProfileUpdate(toDet.nextLayout, 'builtin-minimal')!
    expect(isBuiltinProfileModified(activeProfileOf(backMin.nextLayout))).toBe(false)
    expect(activeProfileOf(backMin.nextLayout).tabs.dashboard.widgets[0].nx).not.toBe(0.04)
  })

  it('allows re-applying active custom profile themeSnapshot and blocks overwriting built-in names', () => {
    const cfg = structuredClone(DEFAULT_CONFIG)
    cfg.theme.ambilight.manualAccentHex = '#00ffaa'
    const saved = buildSavedLayoutProfileUpdate(
      cfg.layout,
      activeProfileOf(cfg.layout),
      cfg.theme,
      1.05,
      'MyStyle',
      2000
    )
    expect(saved.status).toBe('ok')
    if (saved.status !== 'ok') return

    // Re-clicking active custom profile still returns its saved themeSnapshot/uiScale
    const reapply = buildSwitchLayoutProfileUpdate(saved.nextLayout, saved.targetId)!
    expect(reapply).not.toBeNull()
    expect(reapply.theme?.ambilight.manualAccentHex).toBe('#00ffaa')
    expect(reapply.uiScale).toBe(1.05)

    // Trying to save with a built-in name is blocked
    const conflict = buildSavedLayoutProfileUpdate(
      saved.nextLayout,
      activeProfileOf(saved.nextLayout),
      cfg.theme,
      1,
      'Минимал (только кнопка)'
    )
    expect(conflict.status).toBe('builtin-conflict')
  })

  it('preserves live unsaved edits on active built-in when deleting an unrelated custom profile', () => {
    const cfg = structuredClone(DEFAULT_CONFIG)
    const saved = buildSavedLayoutProfileUpdate(
      cfg.layout,
      activeProfileOf(cfg.layout),
      cfg.theme,
      1,
      'unused',
      3000
    )
    if (saved.status !== 'ok') throw new Error('expected ok')

    const onMin = buildSwitchLayoutProfileUpdate(saved.nextLayout, 'builtin-minimal')!.nextLayout
    activeProfileOf(onMin).tabs.dashboard.widgets[0].nx = 0.15

    const afterDelete = buildDeleteLayoutProfileUpdate(onMin, saved.targetId)!
    expect(afterDelete).not.toBeNull()
    expect(afterDelete.activeProfileId).toBe('builtin-minimal')
    expect(activeProfileOf(afterDelete).tabs.dashboard.widgets[0].nx).toBe(0.15)
  })

  it('resets dashboard tab of builtin-minimal to minimal 2-widget layout instead of default 9 widgets', () => {
    const cfg = structuredClone(DEFAULT_CONFIG)
    const min = cfg.layout.profiles.find((p) => p.id === 'builtin-minimal')!
    const resetDash = buildResetTabState(min, 'dashboard')
    expect(resetDash.mode).toBe('freeform')
    expect(resetDash.widgets).toHaveLength(2)
    expect(resetDash.widgets.map((w) => w.type)).toEqual(['routing-mode-pill', 'connect-button'])
  })

  it('preserves wallpaper & connectButton history (and saves current active wallpaper) on profile switch and appearance reset', () => {
    const cfg = structuredClone(DEFAULT_CONFIG)
    // Save a profile with old wallpaper A and history [B]
    cfg.theme.wallpaper.type = 'gif'
    cfg.theme.wallpaper.localPath = 'C:\\Walls\\old.gif'
    cfg.theme.wallpaper.history = [{ path: 'C:\\Walls\\b.gif', type: 'gif', addedAt: 100 }]
    const saved = buildSavedLayoutProfileUpdate(
      cfg.layout,
      activeProfileOf(cfg.layout),
      cfg.theme,
      1,
      'OldProfile',
      4000
    )
    if (saved.status !== 'ok') throw new Error('expected ok')

    // User later sets a new active wallpaper hexy.mp4 and adds c.gif to history
    const liveTheme = structuredClone(cfg.theme)
    liveTheme.wallpaper.type = 'video'
    liveTheme.wallpaper.localPath = 'C:\\Downloads\\hexy.mp4'
    liveTheme.wallpaper.history = [
      { path: 'C:\\Walls\\c.gif', type: 'gif', addedAt: 200 },
      { path: 'C:\\Walls\\b.gif', type: 'gif', addedAt: 100 }
    ]
    liveTheme.connectButton.customImagePath = 'C:\\Icons\\hero.png'

    // Switching back to OldProfile must NOT lose hexy.mp4 or c.gif from history!
    const switched = buildSwitchLayoutProfileUpdate(saved.nextLayout, saved.targetId, liveTheme, 5000)!
    expect(switched.theme?.wallpaper.localPath).toBe('C:\\Walls\\old.gif')
    expect(switched.theme?.wallpaper.history.map((h) => h.path)).toEqual([
      'C:\\Downloads\\hexy.mp4',
      'C:\\Walls\\c.gif',
      'C:\\Walls\\b.gif'
    ])
    expect(switched.theme?.connectButton.history).toEqual(['C:\\Icons\\hero.png'])

    // Resetting appearance to default must keep hexy.mp4 at the front of history
    const reset = mergeThemeMediaHistories(liveTheme, structuredClone(DEFAULT_CONFIG.theme), 6000)
    expect(reset.wallpaper.localPath).toBeNull()
    expect(reset.wallpaper.history.map((h) => h.path)).toEqual([
      'C:\\Downloads\\hexy.mp4',
      'C:\\Walls\\c.gif',
      'C:\\Walls\\b.gif'
    ])
    expect(reset.connectButton.history).toEqual(['C:\\Icons\\hero.png'])
  })
})
