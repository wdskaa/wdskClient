import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  BrowserWindow: vi.fn(),
  screen: {
    getPrimaryDisplay: vi.fn()
  }
}))

import { DEFAULT_CONFIG } from '../src/shared/constants'
import {
  BRAND_HUD_ACCENT,
  GameHudWindowManager,
  HUD_EDGE_OFFSET,
  HUD_HEIGHT,
  HUD_WIDTH,
  computeHudBounds,
  parseHexToRgb,
  resolveHudAccent,
  sanitizeLiveAccent
} from '../src/main/hud/GameHudWindowManager'

describe('GameHudWindowManager pure helpers', () => {
  it('computes all 4 corners accurately on primary 1080p workArea', () => {
    const workArea = { x: 0, y: 0, width: 1920, height: 1040 }

    expect(computeHudBounds('top-right', workArea)).toEqual({
      x: 1920 - HUD_WIDTH - HUD_EDGE_OFFSET,
      y: HUD_EDGE_OFFSET,
      width: HUD_WIDTH,
      height: HUD_HEIGHT
    })

    expect(computeHudBounds('top-left', workArea)).toEqual({
      x: HUD_EDGE_OFFSET,
      y: HUD_EDGE_OFFSET,
      width: HUD_WIDTH,
      height: HUD_HEIGHT
    })

    expect(computeHudBounds('bottom-right', workArea)).toEqual({
      x: 1920 - HUD_WIDTH - HUD_EDGE_OFFSET,
      y: 1040 - HUD_HEIGHT - HUD_EDGE_OFFSET,
      width: HUD_WIDTH,
      height: HUD_HEIGHT
    })

    expect(computeHudBounds('bottom-left', workArea)).toEqual({
      x: HUD_EDGE_OFFSET,
      y: 1040 - HUD_HEIGHT - HUD_EDGE_OFFSET,
      width: HUD_WIDTH,
      height: HUD_HEIGHT
    })
  })

  it('handles secondary monitor with negative coordinates and 150% DPI logical workArea', () => {
    // 2560x1440 monitor at 150% DPI -> logical 1707x960 positioned to the left of primary
    const secondaryWorkArea = { x: -1707, y: 40, width: 1707, height: 920 }

    expect(computeHudBounds('top-left', secondaryWorkArea)).toEqual({
      x: -1707 + HUD_EDGE_OFFSET,
      y: 40 + HUD_EDGE_OFFSET,
      width: HUD_WIDTH,
      height: HUD_HEIGHT
    })

    expect(computeHudBounds('bottom-right', secondaryWorkArea)).toEqual({
      x: -1707 + 1707 - HUD_WIDTH - HUD_EDGE_OFFSET,
      y: 40 + 920 - HUD_HEIGHT - HUD_EDGE_OFFSET,
      width: HUD_WIDTH,
      height: HUD_HEIGHT
    })
  })

  it('resolves HUD accent with exact priority: sync OFF -> brand, ambilight+live -> live, fallback -> manual', () => {
    const baseCfg = structuredClone(DEFAULT_CONFIG)
    const livePink = { hex: '#e11d74', rgb: '225, 29, 116' }

    // 1. syncAccentColor = false always forces brand gradient
    baseCfg.gameHud = { enabled: true, syncAccentColor: false, corner: 'top-right', durationMs: 4200 }
    baseCfg.theme.ambilight.enabled = true
    expect(resolveHudAccent(baseCfg, livePink)).toEqual(BRAND_HUD_ACCENT)

    // 2. syncAccentColor = true + ambilight enabled + live color cached -> uses live Ambilight color
    baseCfg.gameHud.syncAccentColor = true
    expect(resolveHudAccent(baseCfg, livePink)).toEqual({
      accentHex: '#e11d74',
      accentRgb: '225, 29, 116',
      useBrandGradient: false
    })

    // 3. syncAccentColor = true + ambilight disabled -> uses manual accent hex (even if live cache exists)
    baseCfg.theme.ambilight.enabled = false
    baseCfg.theme.ambilight.manualAccentHex = '#22d3ee'
    expect(resolveHudAccent(baseCfg, livePink)).toEqual({
      accentHex: '#22d3ee',
      accentRgb: '34, 211, 238',
      useBrandGradient: false
    })

    // 4. syncAccentColor = true + ambilight enabled but no live cache yet -> falls back to manualAccentHex
    baseCfg.theme.ambilight.enabled = true
    expect(resolveHudAccent(baseCfg, null)).toEqual({
      accentHex: '#22d3ee',
      accentRgb: '34, 211, 238',
      useBrandGradient: false
    })

    // 5. Invalid manual hex -> safe brand fallback
    baseCfg.theme.ambilight.manualAccentHex = 'not-a-color'
    expect(resolveHudAccent(baseCfg, null)).toEqual(BRAND_HUD_ACCENT)
  })

  it('sanitizes live accent payloads and boosts dark accents for dark HUD readability', () => {
    expect(parseHexToRgb('#FF00AA')).toEqual({ hex: '#ff00aa', rgb: '255, 0, 170' })
    expect(parseHexToRgb('invalid')).toBeNull()
    expect(sanitizeLiveAccent('#E11D74', '225, 29, 116')).toEqual({
      hex: '#e11d74',
      rgb: '225, 29, 116'
    })
    expect(sanitizeLiveAccent('#e11d74', 'bad-rgb')).toEqual({
      hex: '#e11d74',
      rgb: '225, 29, 116'
    })
    expect(sanitizeLiveAccent('javascript:alert(1)', '0, 0, 0')).toBeNull()

    const darkCfg = structuredClone(DEFAULT_CONFIG)
    darkCfg.gameHud = { enabled: true, syncAccentColor: true, corner: 'top-right', durationMs: 4200 }
    darkCfg.theme.ambilight.enabled = false
    darkCfg.theme.ambilight.manualAccentHex = '#16162a'
    const boosted = resolveHudAccent(darkCfg, null)
    const [r, g, b] = boosted.accentRgb.split(',').map((v) => Number(v.trim()))
    expect(Math.max(r, g, b)).toBeGreaterThanOrEqual(150)
  })

  it('ignores show() after destroy() so shutdown can never spawn a zombie HUD window', () => {
    const mgr = new GameHudWindowManager('preload.js', undefined, 'index.html')
    mgr.destroy()
    const id = mgr.show({
      kind: 'update-available',
      corner: 'top-right',
      durationMs: 4200,
      titleLine: 'wdskClient · Доступно обновление',
      serverName: 'v2.2',
      countryCode: 'UN',
      accentHex: '#7c5cff',
      accentRgb: '124, 92, 255',
      useBrandGradient: true
    })
    expect(id).toBe(0)
  })
})
