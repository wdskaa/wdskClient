import { describe, expect, it } from 'vitest'
import {
  BUILTIN_LAYOUT_PROFILES,
  CURRENT_LAYOUT_VERSION,
  migrateLayoutConfig
} from '../src/shared/layoutPresets'
import type { LayoutStateConfig } from '../src/shared/types/layout'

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
