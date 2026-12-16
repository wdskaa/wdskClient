import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_CONFIG } from '../src/shared/constants'
import type { AppConfig } from '../src/shared/types/config'
import type { ServerNode } from '../src/shared/types/server'
import type { CoreStatus } from '../src/shared/types/telemetry'
import { TunnelWatchdogService } from '../src/main/network/TunnelWatchdogService'
import { sanitizeThemeForExport, validateAndMergeThemePreset } from '../src/main/storage/ThemePresetIO'
import { sanitizeBrokenMediaPaths } from '../src/main/system/StartupDiagnosticsService'
import {
  formatAcceleratorLabel,
  keyboardEventToAccelerator
} from '../src/shared/hotkeyUtils'

function makeNode(id: string, name: string, latency: number): ServerNode {
  return {
    id,
    subscriptionId: 'sub-1',
    name,
    countryCode: 'DE',
    protocol: 'vless',
    address: `${id}.example.com`,
    port: 443,
    outboundSpec: { type: 'vless' },
    udpGameSafe: true,
    lastLatencyMs: latency
  }
}

describe('TunnelWatchdogService', () => {
  it('performs soft reconnect after 3 consecutive failures, then fails over to best healthy server', async () => {
    const cfg: AppConfig = structuredClone({
      ...DEFAULT_CONFIG,
      activeMainServerId: 'srv-a',
      network: { ...DEFAULT_CONFIG.network, autoFailoverEnabled: true }
    })
    const servers = [makeNode('srv-a', 'Broken A', 40), makeNode('srv-b', 'Fast B', 55), makeNode('srv-c', 'Slow C', 190)]
    const status: CoreStatus = {
      state: 'connected',
      mode: 'core',
      tunActive: false,
      happAlive: false,
      mixedPort: 12080,
      clashApiPort: 19090,
      activeMainServerId: 'srv-a',
      activeGameServerId: null,
      startedAt: Date.now()
    }

    const reconnectCurrent = vi.fn().mockImplementation(async () => {
      wd.onStatusChanged({ ...status, state: 'disconnected' })
      wd.onStatusChanged({ ...status, state: 'connected' })
      return status
    })
    const selectAndReconnect = vi.fn().mockResolvedValue(status)
    const emitNotice = vi.fn()
    const probeFn = vi.fn().mockResolvedValue(false)

    const wd = new TunnelWatchdogService({
      getConfig: () => cfg,
      getServers: () => servers,
      getStatus: () => status,
      reconnectCurrent,
      selectAndReconnect,
      emitNotice,
      probeFn
    })

    // 3 failures -> 1 soft reconnect
    await wd.tick()
    await wd.tick()
    expect(reconnectCurrent).not.toHaveBeenCalled()
    await wd.tick()
    expect(reconnectCurrent).toHaveBeenCalledTimes(1)
    expect(selectAndReconnect).not.toHaveBeenCalled()

    // 3 more failures -> failover to fastest backup (srv-b)
    await wd.tick()
    await wd.tick()
    await wd.tick()
    expect(selectAndReconnect).toHaveBeenCalledWith('srv-b')
  })

  it('ignores stale probe failure if epoch bumped during probe (manual disconnect)', async () => {
    const cfg: AppConfig = structuredClone(DEFAULT_CONFIG)
    const status: CoreStatus = {
      state: 'connected',
      mode: 'core',
      tunActive: false,
      happAlive: false,
      mixedPort: 12080,
      clashApiPort: 19090,
      activeMainServerId: 'srv-a',
      activeGameServerId: null,
      startedAt: Date.now()
    }

    let resolveProbe!: (v: boolean) => void
    const reconnectCurrent = vi.fn()
    const wd = new TunnelWatchdogService({
      getConfig: () => cfg,
      getServers: () => [makeNode('srv-a', 'A', 50)],
      getStatus: () => status,
      reconnectCurrent,
      selectAndReconnect: vi.fn(),
      emitNotice: vi.fn(),
      probeFn: () => new Promise<boolean>((r) => { resolveProbe = r })
    })

    const p = wd.tick()
    wd.bumpEpoch()
    resolveProbe(false)
    await p
    expect(reconnectCurrent).not.toHaveBeenCalled()
  })
})

describe('ThemePresetIO & Media Sanitization', () => {
  it('exports privacy-safe theme preset without subscriptions, local paths, or pinned server-pills', () => {
    const cfg: AppConfig = structuredClone(DEFAULT_CONFIG)
    cfg.theme.wallpaper.type = 'image'
    cfg.theme.wallpaper.localPath = 'C:\\Users\\Secret\\wall.png'
    cfg.theme.connectButton.customImagePath = 'C:\\Users\\Secret\\char.png'
    cfg.layout.profiles[0].tabs.dashboard.widgets.push({
      id: 'w-pin-1',
      type: 'server-pill',
      props: { serverId: 'secret-server-id' },
      nx: 0.05,
      ny: 0.05,
      nw: 0.2,
      nh: 0.08,
      zIndex: 1,
      hasCustomSize: false
    })

    const preset = sanitizeThemeForExport(cfg)
    const serialized = JSON.stringify(preset)
    expect(preset.kind).toBe('wdsk-theme-preset')
    expect(serialized).not.toContain('mile.baby')
    expect(serialized).not.toContain('Secret')
    expect(serialized).not.toContain('secret-server-id')

    // Merging preserves user's subscriptions & local paths while adopting accent color & scale
    preset.uiScale = 1.15
    preset.theme.ambilight.manualAccentHex = '#38bdf8'
    const merged = validateAndMergeThemePreset(preset, cfg)
    expect(merged.subscriptions).toHaveLength(cfg.subscriptions.length)
    expect(merged.uiScale).toBe(1.15)
    expect(merged.theme.ambilight.manualAccentHex).toBe('#38bdf8')
    // Merging partial theme preset keeps nested defaults intact (no undefined fields)
    const partialPreset = {
      kind: 'wdsk-theme-preset',
      version: 1,
      exportedAt: Date.now(),
      uiScale: 1.05,
      theme: { ambilight: { manualAccentHex: '#22d3ee' } },
      layout: cfg.layout
    }
    const mergedPartial = validateAndMergeThemePreset(partialPreset, cfg)
    expect(mergedPartial.theme.ambilight.manualAccentHex).toBe('#22d3ee')
    expect(mergedPartial.theme.animations.pulseMode).toBe(DEFAULT_CONFIG.theme.animations.pulseMode)
    expect(mergedPartial.theme.wallpaper.blurPx).toBe(DEFAULT_CONFIG.theme.wallpaper.blurPx)
  })

  it('silently cleans non-existent local media paths on startup', () => {
    const cfg: AppConfig = structuredClone(DEFAULT_CONFIG)
    cfg.theme.wallpaper.type = 'video'
    cfg.theme.wallpaper.localPath = 'C:\\nonexistent\\definitely-missing-9999.mp4'
    cfg.theme.wallpaper.history = [
      { path: 'C:\\nonexistent\\missing-hist.png', type: 'image', addedAt: 1 }
    ]
    cfg.theme.connectButton.customImagePath = 'C:\\nonexistent\\missing-btn.png'

    const cleaned = sanitizeBrokenMediaPaths(cfg)
    expect(cleaned).toBe(3)
    expect(cfg.theme.wallpaper.localPath).toBeNull()
    expect(cfg.theme.wallpaper.type).toBe('none')
    expect(cfg.theme.wallpaper.history).toHaveLength(0)
    expect(cfg.theme.connectButton.customImagePath).toBeNull()
  })

  it('converts Russian-layout KeyboardEvent via e.code into valid Electron Accelerator and rejects bare letters', () => {
    const ctrlAltV = {
      code: 'KeyV',
      key: 'м', // Russian layout character for physical V key!
      ctrlKey: true,
      altKey: true,
      shiftKey: false,
      metaKey: false
    } as KeyboardEvent
    expect(keyboardEventToAccelerator(ctrlAltV)).toBe('CommandOrControl+Alt+V')
    expect(formatAcceleratorLabel('CommandOrControl+Alt+V')).toBe('Ctrl + Alt + V')

    const bareLetter = {
      code: 'KeyW',
      key: 'w',
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      metaKey: false
    } as KeyboardEvent
    expect(keyboardEventToAccelerator(bareLetter)).toBeNull()

    const f9 = {
      code: 'F9',
      key: 'F9',
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      metaKey: false
    } as KeyboardEvent
    expect(keyboardEventToAccelerator(f9)).toBe('F9')
  })
})
