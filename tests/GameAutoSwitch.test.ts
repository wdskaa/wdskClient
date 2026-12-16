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
  gameServerId: string | null = GAME_SRV.id
) {
  let cfg: AppConfig = {
    ...structuredClone(DEFAULT_CONFIG),
    activeMainServerId: MAIN_SRV.id,
    defaultGameServerId: gameServerId,
    autoSwitchGameServer: autoSwitch,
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
    mode: 'core',
    activeMainServerId: MAIN_SRV.id,
    activeGameServerId: gameServerId,
    tunActive: false,
    happAlive: false,
    mixedPort: 12080,
    clashApiPort: 19090,
    startedAt: initialConnected ? Date.now() : null
  }

  const connectOrReload = vi.fn(async (forceTun?: boolean): Promise<CoreStatus> => {
    status = {
      ...status,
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

  const controller = new GameAutoSwitchController({
    getConfig: () => cfg,
    getServers: () => [MAIN_SRV, GAME_SRV],
    getStatus: () => status,
    setActiveMainServer: (id) => {
      cfg = { ...cfg, activeMainServerId: id }
      return cfg
    },
    connectOrReload,
    disconnect,
    emitGameDetected,
    emitNotice
  })

  return {
    controller,
    getCfg: () => cfg,
    getStatus: () => status,
    connectOrReload,
    disconnect,
    emitGameDetected,
    emitNotice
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

    await h.controller.handleProcessStateChange({
      kind: 'game',
      processName: 'RocketLeague.exe',
      active: false
    })
    expect(h.getCfg().activeMainServerId).toBe(MAIN_SRV.id)
    expect(h.disconnect).toHaveBeenCalledTimes(1)
    expect(h.getStatus().state).toBe('disconnected')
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
})
