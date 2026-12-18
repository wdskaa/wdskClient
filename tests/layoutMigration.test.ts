import { describe, expect, it } from 'vitest'
import {
  BUILTIN_LAYOUT_PROFILES,
  CURRENT_LAYOUT_VERSION,
  getFreshBuiltinProfile,
  isBuiltinProfileModified,
  migrateLayoutConfig,
  restoreBuiltinProfiles
} from '../src/shared/layoutPresets'
import type { LayoutProfile, LayoutStateConfig } from '../src/shared/types/layout'

describe('migrateLayoutConfig (v2 -> v3)', () => {
  it('migrates legacy v2 builtin-default monolith tabs to v3 atomic widgets', () => {
    const legacyV2 = {
      activeProfileId: 'builtin-default',
      snapToGrid: true,
      gridSize: 16,
      profiles: [
        {
          id: 'builtin-default',
          name: 'По умолчанию',
          builtin: true,
          sidebar: { width: 196, hasCustomWidth: false, iconOnly: false, hiddenTabs: [], tabLabels: {} },
          tabs: {
            dashboard: {
              mode: 'flow' as const,
              widgets: [
                { id: 'w-connect', type: 'connect-button' as const, x: 16, y: 16, w: 236, h: 280, zIndex: 1, hasCustomSize: false },
                { id: 'w-active-srv', type: 'active-server-card' as const, x: 268, y: 16, w: 596, h: 86, zIndex: 2, hasCustomSize: false }
              ]
            },
            servers: {
              mode: 'flow' as const,
              widgets: [
                { id: 'w-servers-main', type: 'servers-page-block' as const, x: 0, y: 0, w: 864, h: 620, zIndex: 1, hasCustomSize: false }
              ]
            },
            rules: {
              mode: 'flow' as const,
              widgets: [
                { id: 'w-rules-main', type: 'rules-page-block' as const, x: 0, y: 0, w: 864, h: 620, zIndex: 1, hasCustomSize: false }
              ]
            },
            speed: {
              mode: 'flow' as const,
              widgets: [
                { id: 'w-speed-main', type: 'speed-page-block' as const, x: 0, y: 0, w: 864, h: 620, zIndex: 1, hasCustomSize: false }
              ]
            },
            extras: {
              mode: 'flow' as const,
              widgets: [
                { id: 'w-extras-main', type: 'extras-page-block' as const, x: 0, y: 0, w: 864, h: 620, zIndex: 1, hasCustomSize: false }
              ]
            }
          }
        },
        {
          id: 'profile-user-1',
          name: 'Мой конфиг',
          builtin: false,
          sidebar: { width: 120, hasCustomWidth: true, iconOnly: false, hiddenTabs: [], tabLabels: { dashboard: 'Старт' } },
          tabs: {
            dashboard: {
              mode: 'freeform' as const,
              widgets: [
                { id: 'u1', type: 'connect-button' as const, x: 100, y: 50, w: 220, h: 260, zIndex: 1, hasCustomSize: true }
              ]
            },
            servers: {
              mode: 'freeform' as const,
              widgets: [
                { id: 'u2', type: 'servers-page-block' as const, x: 0, y: 0, w: 800, h: 500, zIndex: 1, hasCustomSize: false }
              ]
            },
            rules: { mode: 'flow' as const, widgets: [] },
            speed: { mode: 'flow' as const, widgets: [] },
            extras: { mode: 'flow' as const, widgets: [] }
          }
        }
      ]
    }

    const { layout, migrated } = migrateLayoutConfig(legacyV2 as unknown as Partial<LayoutStateConfig>)
    expect(migrated).toBe(true)
    expect(layout.layoutVersion).toBe(CURRENT_LAYOUT_VERSION)

    // builtin-default upgraded to atomic v4 normalized widgets
    const def = layout.profiles.find((p) => p.id === 'builtin-default')!
    expect(def.tabs.dashboard.widgets.some((w) => w.type === 'action-speedtest-btn')).toBe(true)
    expect(def.tabs.servers.widgets.some((w) => w.type === 'subscription-input')).toBe(true)
    expect(def.tabs.servers.widgets.some((w) => w.type === 'page-header')).toBe(true)
    expect(typeof def.tabs.dashboard.widgets[0].nx).toBe('number')

    // User custom profile preserved 1-to-1, normalized to v5, and receives routing-mode-pill
    const userProf = layout.profiles.find((p) => p.id === 'profile-user-1')!
    expect(userProf.tabs.dashboard.widgets.some((w) => w.type === 'routing-mode-pill')).toBe(true)
    const u1 = userProf.tabs.dashboard.widgets.find((w) => w.id === 'u1')!
    expect(u1).toBeTruthy()
    expect(u1.nx).toBeGreaterThan(0)
    expect(u1.nw).toBeGreaterThan(0)
    expect(userProf.tabs.servers.widgets[0].type).toBe('servers-page-block')
  })

  it('does not re-migrate an already v4 layout', () => {
    const v3: LayoutStateConfig = {
      layoutVersion: CURRENT_LAYOUT_VERSION,
      activeProfileId: 'builtin-default',
      snapToGrid: true,
      gridSize: 16,
      profiles: structuredClone(BUILTIN_LAYOUT_PROFILES)
    }
    const { migrated } = migrateLayoutConfig(v3)
    expect(migrated).toBe(false)
  })
})

describe('immutable built-in layout presets', () => {
  it('detects modifications accurately and ignores object key order / undefined fields', () => {
    const cleanMin = getFreshBuiltinProfile('builtin-minimal')!
    expect(isBuiltinProfileModified(cleanMin)).toBe(false)

    // Reorder keys & inject explicit undefined optional property
    const reordered: LayoutProfile = structuredClone(cleanMin)
    const first = reordered.tabs.dashboard.widgets[0]
    reordered.tabs.dashboard.widgets[0] = {
      zIndex: first.zIndex,
      hasCustomSize: first.hasCustomSize,
      hasCustomHeight: undefined,
      nh: first.nh,
      nw: first.nw,
      ny: first.ny,
      nx: first.nx,
      type: first.type,
      id: first.id
    }
    expect(isBuiltinProfileModified(reordered)).toBe(false)

    // Move a widget -> detected as modified
    reordered.tabs.dashboard.widgets[0].nx = 0.05
    expect(isBuiltinProfileModified(reordered)).toBe(true)

    // Custom profiles are never reported as modified built-ins
    const custom: LayoutProfile = { ...structuredClone(reordered), id: 'profile-wdsk', name: 'wdsk', builtin: false }
    expect(isBuiltinProfileModified(custom)).toBe(false)
  })

  it('cleans polluted inactive built-in presets on load while preserving custom profile', () => {
    const profiles = structuredClone(BUILTIN_LAYOUT_PROFILES)
    const min = profiles.find((p) => p.id === 'builtin-minimal')!
    min.tabs.dashboard.widgets[0].nx = 0.77
    min.sidebar.width = 140

    const customWdsk: LayoutProfile = {
      ...structuredClone(min),
      id: 'profile-wdsk',
      name: 'wdsk',
      builtin: false,
      uiScale: 0.95
    }
    profiles.push(customWdsk)

    const raw: LayoutStateConfig = {
      layoutVersion: CURRENT_LAYOUT_VERSION,
      activeProfileId: 'profile-wdsk',
      snapToGrid: true,
      gridSize: 16,
      profiles
    }

    const { layout, migrated } = migrateLayoutConfig(raw)
    expect(migrated).toBe(true)

    const cleanedMin = layout.profiles.find((p) => p.id === 'builtin-minimal')!
    expect(isBuiltinProfileModified(cleanedMin)).toBe(false)
    expect(cleanedMin.sidebar.width).toBe(72)

    const preservedCustom = layout.profiles.find((p) => p.id === 'profile-wdsk')!
    expect(preservedCustom.tabs.dashboard.widgets[0].nx).toBe(0.77)
    expect(preservedCustom.sidebar.width).toBe(140)
    expect(preservedCustom.uiScale).toBe(0.95)
  })

  it('preserves unsaved edits on the currently active built-in preset across restart', () => {
    const profiles = structuredClone(BUILTIN_LAYOUT_PROFILES)
    const min = profiles.find((p) => p.id === 'builtin-minimal')!
    min.tabs.dashboard.widgets[0].nx = 0.12

    const raw: LayoutStateConfig = {
      layoutVersion: CURRENT_LAYOUT_VERSION,
      activeProfileId: 'builtin-minimal',
      snapToGrid: true,
      gridSize: 16,
      profiles
    }

    const { layout, migrated } = migrateLayoutConfig(raw)
    expect(migrated).toBe(false)
    const stillActiveMin = layout.profiles.find((p) => p.id === 'builtin-minimal')!
    expect(stillActiveMin.tabs.dashboard.widgets[0].nx).toBe(0.12)
    expect(isBuiltinProfileModified(stillActiveMin)).toBe(true)
  })

  it('restores all built-in presets when switching or saving (without preserveActiveId)', () => {
    const profiles = structuredClone(BUILTIN_LAYOUT_PROFILES)
    const min = profiles.find((p) => p.id === 'builtin-minimal')!
    min.tabs.dashboard.widgets.push({
      id: 'w-extra',
      type: 'custom-media',
      nx: 0.1,
      ny: 0.1,
      nw: 0.2,
      nh: 0.2,
      zIndex: 9,
      hasCustomSize: true
    })
    min.uiScale = 1.15

    const { profiles: resetAll, changed } = restoreBuiltinProfiles(profiles)
    expect(changed).toBe(true)
    const cleanMin = resetAll.find((p) => p.id === 'builtin-minimal')!
    expect(cleanMin.tabs.dashboard.widgets.some((w) => w.id === 'w-extra')).toBe(false)
    expect(cleanMin.uiScale).toBeUndefined()
    expect(cleanMin.themeSnapshot).toBeUndefined()
    expect(isBuiltinProfileModified(cleanMin)).toBe(false)
  })
})
