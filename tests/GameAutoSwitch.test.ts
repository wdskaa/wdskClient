import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_CONFIG } from '../src/shared/constants'
import type { AppConfig } from '../src/shared/types/config'
import type { ServerNode } from '../src/shared/types/server'
import type { CoreStatus } from '../src/shared/types/telemetry'
import { GameAutoSwitchController } from '../src/main/system/GameAutoSwitchController'

const MAIN_SRV: ServerNode = {
  id: 'srv-main',
  subscriptionId: 'sub-1',
  name: 'DE Main',
  protocol: 'vless',
  address: 'de.example.com',
  port: 443,
  countryCode: 'DE',
  udpGameSafe: true,
  outboundSpec: {}
}

const GAME_SRV: ServerNode = {
  id: 'srv-game',
  subscriptionId: 'sub-1',
  name: 'PL Game VLESS',
  protocol: 'vless',
  address: 'pl.example.com',
  port: 443,
  countryCode: 'PL',
  udpGameSafe: true,
  outboundSpec: {}
}

function makeHarness(
  initialConnected: boolean,
  autoSwitch: boolean,
  gameServerId: string | null = GAME_SRV.id,
  options?: {
    activeMainServerId?: string | null
    initialTunActive?: boolean
    routingMode?: 'hybrid' | 'system-proxy' | 'tun'
    initialMode?: 'core' | 'happ-bridge'
  }
) {
  const initialMainId = options?.activeMainServerId !== undefined ? options.activeMainServerId : MAIN_SRV.id
  const initialTun = options?.initialTunActive ?? false
  const initialMode = options?.initialMode ?? 'core'
  const routingMode = options?.routingMode ?? (initialTun ? 'tun' : 'hybrid')

  let cfg: AppConfig = {
    ...structuredClone(DEFAULT_CONFIG),
    mode: initialMode,
    activeMainServerId: initialMainId,
    defaultGameServerId: gameServerId,
    autoSwitchGameServer: autoSwitch,
    network: {
      ...structuredClone(DEFAULT_CONFIG.network),
      routingMode,
      tunEnabled: routingMode === 'tun'
    },
    appTunRules: [
      {
        id: 'app-tg',
        processName: 'Telegram.exe',
        displayName: 'Telegram',
        action: 'vpn',
        enabled: true,
        preferredServerId: null,
        autoActivateTun: true
      }
    ],
    gameRules: [
      {
        id: 'game-rl',
        processName: 'RocketLeague.exe',
        displayName: 'Rocket League',
        enabled: true
      }
    ]
  }
  let status: CoreStatus = {
    state: initialConnected ? 'connected' : 'disconnected',
    mode: initialMode,
    activeMainServerId: initialMainId,
    activeGameServerId: gameServerId,
    tunActive: initialTun,
    happAlive: initialMode === 'happ-bridge',
    mixedPort: 12080,
    clashApiPort: 19090,
    startedAt: initialConnected ? Date.now() : null
  }

  const setActiveMainServer = vi.fn((id: string | null) => {
    cfg = { ...cfg, activeMainServerId: id, mode: 'core' }
    return cfg
  })
  const connectOrReload = vi.fn(async (forceTun?: boolean): Promise<CoreStatus> => {
    status = {
      ...status,
      mode: 'core',
      state: 'connected',
      activeMainServerId: cfg.activeMainServerId,
      tunActive: Boolean(forceTun)
    }
    return status
  })
  const disconnect = vi.fn(async () => {
    status = { ...status, state: 'disconnected', tunActive: false }
  })
  const emitGameDetected = vi.fn()
  const emitNotice = vi.fn()
  const emitGameHud = vi.fn()

  const controller = new GameAutoSwitchController({
    getConfig: () => cfg,
    getServers: () => [MAIN_SRV, GAME_SRV],
    getStatus: () => status,
    setActiveMainServer,
    connectOrReload,
    disconnect,
    emitGameDetected,
    emitNotice,
    emitGameHud
  })

  return {
    controller,
    getCfg: () => cfg,
    getStatus: () => status,
    setActiveMainServer,
    connectOrReload,
    disconnect,
    emitGameDetected,
    emitNotice,
    emitGameHud
  }
}

describe('GameAutoSwitchController', () => {
  it('connects to game server when VPN was OFF, then restores main server and disconnects after game closes', async () => {
    const h = makeHarness(false, true)

    await h.controller.handleProcessStateChange({
      kind: 'game',
      processName: 'RocketLeague.exe',
      active: true
    })
    expect(h.getCfg().activeMainServerId).toBe(GAME_SRV.id)
    expect(h.connectOrReload).toHaveBeenCalledWith(true)
    expect(h.getStatus().state).toBe('connected')
    expect(h.emitGameHud).toHaveBeenNthCalledWith(1, {
      kind: 'enter',
      gameName: 'Rocket League',
      serverName: 'PL Game VLESS',
      countryCode: 'PL',
      latencyMs: null
    })

    await h.controller.handleProcessStateChange({
      kind: 'game',
      processName: 'RocketLeague.exe',
      active: false
    })
    expect(h.getCfg().activeMainServerId).toBe(MAIN_SRV.id)
    expect(h.disconnect).toHaveBeenCalledTimes(1)
    expect(h.getStatus().state).toBe('disconnected')
    expect(h.emitGameHud).toHaveBeenNthCalledWith(2, {
      kind: 'exit',
      gameName: 'Rocket League',
      serverName: 'DE Main',
      countryCode: 'DE',
      latencyMs: null,
      wasConnected: false
    })
  })

  it('switches to game server when VPN was ON, then restores original server and stays connected after game closes', async () => {
    const h = makeHarness(true, true)

    await h.controller.handleProcessStateChange({
      kind: 'game',
      processName: 'RocketLeague.exe',
      active: true
    })
    expect(h.getCfg().activeMainServerId).toBe(GAME_SRV.id)
    expect(h.connectOrReload).toHaveBeenCalledWith(true)

    await h.controller.handleProcessStateChange({
      kind: 'game',
      processName: 'RocketLeague.exe',
      active: false
    })
    expect(h.getCfg().activeMainServerId).toBe(MAIN_SRV.id)
    expect(h.disconnect).not.toHaveBeenCalled()
    expect(h.connectOrReload).toHaveBeenLastCalledWith(false)
    expect(h.getStatus().state).toBe('connected')
    expect(h.emitGameHud).toHaveBeenNthCalledWith(1, {
      kind: 'enter',
      gameName: 'Rocket League',
      serverName: 'PL Game VLESS',
      countryCode: 'PL',
      latencyMs: null
    })
    expect(h.emitGameHud).toHaveBeenNthCalledWith(2, {
      kind: 'exit',
      gameName: 'Rocket League',
      serverName: 'DE Main',
      countryCode: 'DE',
      latencyMs: null,
      wasConnected: true
    })
  })

  it('never switches to game server or auto-connects for regular apps (kind === app)', async () => {
    const hOff = makeHarness(false, true)
    await hOff.controller.handleProcessStateChange({
      kind: 'app',
      processName: 'Telegram.exe',
      active: true
    })
    expect(hOff.getCfg().activeMainServerId).toBe(MAIN_SRV.id)
    expect(hOff.connectOrReload).not.toHaveBeenCalled()
    expect(hOff.controller.getSnapshot()).toBeNull()

    const hOn = makeHarness(true, true)
    await hOn.controller.handleProcessStateChange({
      kind: 'app',
      processName: 'Telegram.exe',
      active: true
    })
    expect(hOn.getCfg().activeMainServerId).toBe(MAIN_SRV.id)
    expect(hOn.connectOrReload).toHaveBeenCalledWith(true)
    expect(hOn.controller.getSnapshot()).toBeNull()
  })

  it('does not auto-connect or change activeMainServerId when autoSwitchGameServer is OFF', async () => {
    const h = makeHarness(false, false)

    await h.controller.handleProcessStateChange({
      kind: 'game',
      processName: 'RocketLeague.exe',
      active: true
    })
    expect(h.getCfg().activeMainServerId).toBe(MAIN_SRV.id)
    expect(h.connectOrReload).not.toHaveBeenCalled()
    expect(h.getStatus().state).toBe('disconnected')
  })

  it('falls back safely to TUN-only reload when no game server is selected', async () => {
    const h = makeHarness(true, true, null)

    await h.controller.handleProcessStateChange({
      kind: 'game',
      processName: 'RocketLeague.exe',
      active: true
    })
    expect(h.getCfg().activeMainServerId).toBe(MAIN_SRV.id)
    expect(h.connectOrReload).toHaveBeenCalledWith(true)
    expect(h.controller.getSnapshot()).toBeNull()
  })

  it('shows already-active HUD with zero reloads and stays silent on exit when already connected on the same server (TUN)', async () => {
    const h = makeHarness(true, true, GAME_SRV.id, {
      activeMainServerId: GAME_SRV.id,
      initialTunActive: true,
      routingMode: 'tun'
    })

    await h.controller.handleProcessStateChange({
      kind: 'game',
      processName: 'RocketLeague.exe',
      active: true
    })
    expect(h.controller.getSnapshot()).toBeNull()
    expect(h.setActiveMainServer).not.toHaveBeenCalled()
    expect(h.connectOrReload).not.toHaveBeenCalled()
    expect(h.emitGameHud).toHaveBeenCalledTimes(1)
    expect(h.emitGameHud).toHaveBeenCalledWith({
      kind: 'already-active',
      gameName: 'Rocket League',
      serverName: 'PL Game VLESS',
      countryCode: 'PL',
      latencyMs: null
    })

    await h.controller.handleProcessStateChange({
      kind: 'game',
      processName: 'RocketLeague.exe',
      active: false
    })
    expect(h.setActiveMainServer).not.toHaveBeenCalled()
    expect(h.connectOrReload).not.toHaveBeenCalled()
    expect(h.disconnect).not.toHaveBeenCalled()
    expect(h.emitGameHud).toHaveBeenCalledTimes(1)
    expect(h.emitNotice).toHaveBeenCalledTimes(1)
  })

  it('raises Per-App TUN in hybrid mode on same server with already-active HUD and silently lowers TUN on exit without exit HUD', async () => {
    const h = makeHarness(true, true, GAME_SRV.id, {
      activeMainServerId: GAME_SRV.id,
      initialTunActive: false,
      routingMode: 'hybrid'
    })

    await h.controller.handleProcessStateChange({
      kind: 'game',
      processName: 'RocketLeague.exe',
      active: true
    })
    expect(h.controller.getSnapshot()).toBeNull()
    expect(h.setActiveMainServer).not.toHaveBeenCalled()
    expect(h.connectOrReload).toHaveBeenCalledWith(true)
    expect(h.emitGameHud).toHaveBeenCalledTimes(1)
    expect(h.emitGameHud).toHaveBeenCalledWith(expect.objectContaining({ kind: 'already-active' }))

    await h.controller.handleProcessStateChange({
      kind: 'game',
      processName: 'RocketLeague.exe',
      active: false
    })
    expect(h.connectOrReload).toHaveBeenLastCalledWith(false)
    expect(h.disconnect).not.toHaveBeenCalled()
    expect(h.emitGameHud).toHaveBeenCalledTimes(1)
    expect(h.emitNotice).toHaveBeenCalledTimes(1)
  })

  it('still auto-connects and disconnects when same server is selected but VPN was OFF', async () => {
    const h = makeHarness(false, true, GAME_SRV.id, {
      activeMainServerId: GAME_SRV.id
    })

    await h.controller.handleProcessStateChange({
      kind: 'game',
      processName: 'RocketLeague.exe',
      active: true
    })
    expect(h.controller.getSnapshot()).not.toBeNull()
    expect(h.connectOrReload).toHaveBeenCalledWith(true)
    expect(h.emitGameHud).toHaveBeenNthCalledWith(1, expect.objectContaining({ kind: 'enter' }))

    await h.controller.handleProcessStateChange({
      kind: 'game',
      processName: 'RocketLeague.exe',
      active: false
    })
    expect(h.disconnect).toHaveBeenCalledTimes(1)
    expect(h.emitGameHud).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ kind: 'exit', wasConnected: false })
    )
  })

  it('does not treat happ-bridge mode as already-active even if activeMainServerId matches game server', async () => {
    const h = makeHarness(true, true, GAME_SRV.id, {
      activeMainServerId: GAME_SRV.id,
      initialMode: 'happ-bridge',
      initialTunActive: false
    })

    await h.controller.handleProcessStateChange({
      kind: 'game',
      processName: 'RocketLeague.exe',
      active: true
    })
    expect(h.controller.getSnapshot()).not.toBeNull()
    expect(h.setActiveMainServer).toHaveBeenCalledWith(GAME_SRV.id)
    expect(h.connectOrReload).toHaveBeenCalledWith(true)
    expect(h.emitGameHud).toHaveBeenCalledWith(expect.objectContaining({ kind: 'enter' }))
  })

  it('still raises Per-App TUN when kind === app arrives during reloading state', async () => {
    const h = makeHarness(true, true)
    // Simulate sing-box mid-reload with tunActive=false (exact race when user adds Telegram.exe)
    h.getStatus().state = 'reloading'
    h.getStatus().tunActive = false

    await h.controller.handleProcessStateChange({
      kind: 'app',
      processName: 'Telegram.exe',
      active: true
    })
    expect(h.connectOrReload).toHaveBeenCalledWith(true)
    expect(h.getStatus().tunActive).toBe(true)
  })

  it('keeps Per-App TUN alive until the last synced VPN app closes', async () => {
    const h = makeHarness(true, true, GAME_SRV.id, { initialTunActive: true, routingMode: 'hybrid' })
    h.controller.syncActiveApps(['Telegram.exe', 'Discord.exe'])

    await h.controller.handleProcessStateChange({
      kind: 'app',
      processName: 'Discord.exe',
      active: false
    })
    // Telegram.exe is still active -> must NOT lower TUN
    expect(h.connectOrReload).not.toHaveBeenCalled()

    await h.controller.handleProcessStateChange({
      kind: 'app',
      processName: 'Telegram.exe',
      active: false
    })
    // Now all VPN apps closed -> lower TUN
    expect(h.connectOrReload).toHaveBeenCalledWith(false)
  })

  it('uses zero-downtime hotSwitchServer on both game enter and exit when TUN stays active (e.g. TUN mode or Telegram open)', async () => {
    const h = makeHarness(true, true, GAME_SRV.id, {
      activeMainServerId: MAIN_SRV.id,
      initialTunActive: true,
      routingMode: 'tun'
    })
    const hotSwitchServer = vi.fn(async (_role: 'main' | 'game', serverId: string) => ({
      swapped: true,
      status: { ...h.getStatus(), activeMainServerId: serverId }
    }))

    const controller = new GameAutoSwitchController({
      getConfig: h.getCfg,
      getServers: () => [MAIN_SRV, GAME_SRV],
      getStatus: h.getStatus,
      setActiveMainServer: h.setActiveMainServer,
      connectOrReload: h.connectOrReload,
      hotSwitchServer,
      disconnect: h.disconnect,
      emitGameDetected: h.emitGameDetected,
      emitNotice: h.emitNotice,
      emitGameHud: h.emitGameHud
    })

    await controller.handleProcessStateChange({
      kind: 'game',
      processName: 'RocketLeague.exe',
      active: true
    })
    expect(hotSwitchServer).toHaveBeenNthCalledWith(1, 'main', GAME_SRV.id)
    expect(h.connectOrReload).not.toHaveBeenCalled()
    expect(h.disconnect).not.toHaveBeenCalled()

    await controller.handleProcessStateChange({
      kind: 'game',
      processName: 'RocketLeague.exe',
      active: false
    })
    expect(hotSwitchServer).toHaveBeenNthCalledWith(2, 'main', MAIN_SRV.id)
    expect(h.connectOrReload).not.toHaveBeenCalled()
    expect(h.disconnect).not.toHaveBeenCalled()
  })

  it('markUserConnected() prevents disconnecting VPN on game exit if user connected while game was running', async () => {
    const h = makeHarness(false, true, GAME_SRV.id, {
      activeMainServerId: MAIN_SRV.id,
      initialTunActive: false,
      routingMode: 'hybrid'
    })

    await h.controller.handleProcessStateChange({
      kind: 'game',
      processName: 'RocketLeague.exe',
      active: true
    })
    expect(h.controller.getSnapshot()?.wasConnected).toBe(false)

    // User explicitly connects / confirms VPN should stay ON
    h.controller.markUserConnected()
    expect(h.controller.getSnapshot()?.wasConnected).toBe(true)

    await h.controller.handleProcessStateChange({
      kind: 'game',
      processName: 'RocketLeague.exe',
      active: false
    })
    expect(h.disconnect).not.toHaveBeenCalled()
    expect(h.getCfg().activeMainServerId).toBe(MAIN_SRV.id)
    expect(h.getStatus().state).toBe('connected')
  })
})
