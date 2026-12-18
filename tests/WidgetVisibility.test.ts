import { describe, expect, it } from 'vitest'
import { DEFAULT_CONFIG } from '../src/shared/constants'
import {
  resolveEffectiveVpnOn,
  resolveWidgetVpnVisibility,
  toggleVpnVisibilityFlag
} from '../src/shared/widgetVisibility'
import { sanitizeThemeForExport } from '../src/main/storage/ThemePresetIO'

describe('Widget VPN Activity Visibility helpers', () => {
  it('resolves effective VPN state without flickering during reloading or connecting', () => {
    expect(resolveEffectiveVpnOn('connected', false)).toBe(true)
    expect(resolveEffectiveVpnOn('reloading', false)).toBe(true)
    expect(resolveEffectiveVpnOn('disconnected', true)).toBe(false)
    expect(resolveEffectiveVpnOn('error', true)).toBe(false)
    expect(resolveEffectiveVpnOn('connecting', false)).toBe(false)
    expect(resolveEffectiveVpnOn('connecting', true)).toBe(true)
  })

  it('enforces invariant: turning off last active visibility flag flips opposite flag ON', () => {
    // From both ON -> turn off OFF => ON only
    const onOnly = toggleVpnVisibilityFlag(
      { enabled: true, showWhenDisconnected: true, showWhenConnected: true },
      'showWhenDisconnected',
      false
    )
    expect(onOnly).toEqual({
      enabled: true,
      showWhenDisconnected: false,
      showWhenConnected: true
    })

    // From ON only -> turn off ON => auto-swaps to OFF only (never both false!)
    const offOnly = toggleVpnVisibilityFlag(onOnly, 'showWhenConnected', false)
    expect(offOnly).toEqual({
      enabled: true,
      showWhenDisconnected: true,
      showWhenConnected: false
    })

    // From OFF only -> turn off OFF => auto-swaps back to ON only
    const backToOn = toggleVpnVisibilityFlag(offOnly, 'showWhenDisconnected', false)
    expect(backToOn).toEqual({
      enabled: true,
      showWhenDisconnected: false,
      showWhenConnected: true
    })
  })

  it('computes visible, hidden, and ghost render modes with exact badge labels', () => {
    const onOnlyRule = { enabled: true, showWhenDisconnected: false, showWhenConnected: true }
    const offOnlyRule = { enabled: true, showWhenDisconnected: true, showWhenConnected: false }

    // Disabled rule -> always visible, no badge
    expect(
      resolveWidgetVpnVisibility({
        rule: { enabled: false, showWhenDisconnected: false, showWhenConnected: true },
        coreState: 'disconnected',
        editMode: false,
        isBeingInspected: false
      })
    ).toEqual({ mode: 'visible', effectiveVpnOn: false, badgeLabel: null })

    // ON-only widget when VPN OFF -> hidden in normal mode
    expect(
      resolveWidgetVpnVisibility({
        rule: onOnlyRule,
        coreState: 'disconnected',
        editMode: false,
        isBeingInspected: false
      })
    ).toEqual({ mode: 'hidden', effectiveVpnOn: false, badgeLabel: 'Только ON' })

    // ON-only widget when VPN OFF -> ghost in editMode
    expect(
      resolveWidgetVpnVisibility({
        rule: onOnlyRule,
        coreState: 'disconnected',
        editMode: true,
        isBeingInspected: false
      })
    ).toEqual({ mode: 'ghost', effectiveVpnOn: false, badgeLabel: 'Только ON' })

    // ON-only widget when VPN OFF -> ghost while being inspected in normal mode
    expect(
      resolveWidgetVpnVisibility({
        rule: onOnlyRule,
        coreState: 'disconnected',
        editMode: false,
        isBeingInspected: true
      })
    ).toEqual({ mode: 'ghost', effectiveVpnOn: false, badgeLabel: 'Только ON' })

    // ON-only widget when VPN reloading (hot-swap) -> stays visible without flicker
    expect(
      resolveWidgetVpnVisibility({
        rule: onOnlyRule,
        coreState: 'reloading',
        editMode: false,
        isBeingInspected: false
      })
    ).toEqual({ mode: 'visible', effectiveVpnOn: true, badgeLabel: 'Только ON' })

    // OFF-only widget when VPN connected -> hidden in normal mode, badge 'Только OFF'
    expect(
      resolveWidgetVpnVisibility({
        rule: offOnlyRule,
        coreState: 'connected',
        editMode: false,
        isBeingInspected: false
      })
    ).toEqual({ mode: 'hidden', effectiveVpnOn: true, badgeLabel: 'Только OFF' })
  })

  it('preserves vpnVisibility on standard widgets while stripping custom-media dual paths on theme export', () => {
    const cfg = structuredClone(DEFAULT_CONFIG)
    const dashWidgets = cfg.layout.profiles[0].tabs.dashboard.widgets
    dashWidgets[0].vpnVisibility = {
      enabled: true,
      showWhenDisconnected: false,
      showWhenConnected: true
    }
    dashWidgets.push({
      id: 'w-secret-media',
      type: 'custom-media',
      nx: 0.1,
      ny: 0.1,
      nw: 0.2,
      nh: 0.2,
      zIndex: 99,
      hasCustomSize: true,
      props: {
        mediaPath: 'C:\\private\\off.gif',
        mediaType: 'gif',
        dualModeEnabled: true,
        connectedMediaPath: 'C:\\private\\on.mp4',
        connectedMediaType: 'video'
      }
    })

    const exported = sanitizeThemeForExport(cfg)
    const exportedWidgets = exported.layout.profiles[0].tabs.dashboard.widgets
    expect(exportedWidgets.some((w) => w.type === 'custom-media')).toBe(false)
    expect(JSON.stringify(exported)).not.toContain('on.mp4')
    expect(exportedWidgets[0].vpnVisibility).toEqual({
      enabled: true,
      showWhenDisconnected: false,
      showWhenConnected: true
    })
  })
})
