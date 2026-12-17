import http from 'http'
import type { AddressInfo } from 'net'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_CONFIG } from '../src/shared/constants'
import { generateSingBoxConfig, serverOutboundTag } from '../src/main/core/SingBoxConfigGen'
import { SingBoxManager } from '../src/main/core/SingBoxManager'
import { HappBridgeManager } from '../src/main/core/HappBridgeManager'
import { GameAutoSwitchController } from '../src/main/system/GameAutoSwitchController'
import type { AppConfig } from '../src/shared/types/config'
import type { ServerNode } from '../src/shared/types/server'
import type { CoreStatus } from '../src/shared/types/telemetry'

const SRV_NL: ServerNode = {
  id: 'srv-nl',
  subscriptionId: 'sub-1',
  name: 'NL Fast',
  protocol: 'vless',
  address: 'nl.example.com',
  port: 443,
  countryCode: 'NL',
  udpGameSafe: true,
  outboundSpec: {
    type: 'vless',
    server: 'nl.example.com',
    server_port: 443,
    uuid: '11111111-1111-4111-8111-111111111111',
    tls: { enabled: true, server_name: 'nl.example.com' }
  }
}

const SRV_DE: ServerNode = {
  id: 'srv-de',
  subscriptionId: 'sub-1',
  name: 'DE Game',
  protocol: 'vless',
  address: 'de.example.com',
  port: 443,
  countryCode: 'DE',
  udpGameSafe: true,
  outboundSpec: {
    type: 'vless',
    server: 'de.example.com',
    server_port: 443,
    uuid: '22222222-2222-4222-8222-222222222222',
    tls: { enabled: true, server_name: 'de.example.com' }
  }
}

describe('Zero-downtime Hot-Swap VPN', () => {
  it('mounts allServers into selector outbounds for instant switching', () => {
    const cfg = generateSingBoxConfig({
      config: { ...DEFAULT_CONFIG, mode: 'core' },
      mainServer: SRV_NL,
      gameServer: SRV_DE,
      allServers: [SRV_NL, SRV_DE],
      tunActive: true,
      clashSecret: 'sec'
    })
    const outbounds = cfg.outbounds as Array<Record<string, unknown>>
    const mainSel = outbounds.find((o) => o.tag === 'proxy-main')!
    expect(mainSel.outbounds).toEqual([serverOutboundTag('srv-nl'), serverOutboundTag('srv-de')])
    expect(mainSel.default).toBe(serverOutboundTag('srv-nl'))
  })

  it('switches Clash API selector and selectively closes only proxied connections (leaving direct intact)', async () => {
    const putCalls: Array<{ path: string; body: string }> = []
    const deletedConnIds: string[] = []

    const mockServer = http.createServer((req, res) => {
      if (req.headers.authorization !== 'Bearer test-secret') {
        res.writeHead(401)
        res.end()
        return
      }
      if (req.method === 'PUT' && req.url?.startsWith('/proxies/')) {
        let body = ''
        req.on('data', (c) => {
          body += c
        })
        req.on('end', () => {
          putCalls.push({ path: req.url ?? '', body })
          res.writeHead(204)
          res.end()
        })
        return
      }
      if (req.method === 'GET' && req.url === '/connections') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            connections: [
              { id: 'c-rl-proxy', chains: ['node-srv-nl', 'proxy-main'] },
              { id: 'c-discord-direct', chains: ['direct'] },
              { id: 'c-game-proxy', chains: ['node-srv-de', 'proxy-game'] }
            ]
          })
        )
        return
      }
      if (req.method === 'DELETE' && req.url?.startsWith('/connections/')) {
        deletedConnIds.push(decodeURIComponent(req.url.slice('/connections/'.length)))
        res.writeHead(204)
        res.end()
        return
      }
      res.writeHead(404)
      res.end()
    })

    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve))
    const port = (mockServer.address() as AddressInfo).port

    try {
      const emitted: CoreStatus[] = []
      const mgr = new SingBoxManager('C:\\temp\\wdsk-test', new HappBridgeManager(), (st) => {
        emitted.push(st)
      })
      // Inject connected runtime state without spawning real process
      const internal = mgr as unknown as Record<string, unknown>
      internal.child = {}
      internal.activeClashPort = port
      internal.clashSecret = 'test-secret'
      internal.mountedServerIds = new Set(['srv-nl', 'srv-de'])
      internal.status = {
        state: 'connected',
        mode: 'core',
        tunActive: true,
        happAlive: false,
        mixedPort: 12080,
        clashApiPort: port,
        activeMainServerId: 'srv-nl',
        activeGameServerId: 'srv-de',
        startedAt: Date.now()
      }

      const res = await mgr.hotSwitchServer('main', 'srv-de', false)
      expect(res.swapped).toBe(true)
      expect(res.status.state).toBe('connected')
      expect(res.status.tunActive).toBe(true)
      expect(res.status.activeMainServerId).toBe('srv-de')
      expect(putCalls).toEqual([
        { path: '/proxies/proxy-main', body: JSON.stringify({ name: 'node-srv-de' }) }
      ])
      expect(deletedConnIds).toEqual(['c-rl-proxy'])
      expect(deletedConnIds).not.toContain('c-discord-direct')
      expect(deletedConnIds).not.toContain('c-game-proxy')
      expect(emitted[emitted.length - 1]?.state).toBe('connected')

      // Unmounted server returns swapped: false so caller falls back to cold reload
      const unmounted = await mgr.hotSwitchServer('main', 'srv-new-unmounted', false)
      expect(unmounted.swapped).toBe(false)
    } finally {
      await new Promise<void>((resolve) => mockServer.close(() => resolve()))
    }
  })

  it('GameAutoSwitchController uses hotSwitchServer without cold reload when TUN is already active', async () => {
    let cfg: AppConfig = {
      ...DEFAULT_CONFIG,
      mode: 'core',
      network: { ...DEFAULT_CONFIG.network, routingMode: 'tun', tunEnabled: true },
      activeMainServerId: 'srv-nl',
      defaultGameServerId: 'srv-de',
      autoSwitchGameServer: true,
      gameRules: [
        { id: 'g1', processName: 'RocketLeague.exe', displayName: 'Rocket League', enabled: true }
      ]
    }
    const status: CoreStatus = {
      state: 'connected',
      mode: 'core',
      tunActive: true,
      happAlive: false,
      mixedPort: 12080,
      clashApiPort: 19090,
      activeMainServerId: 'srv-nl',
      activeGameServerId: 'srv-de',
      startedAt: Date.now()
    }
    const connectOrReload = vi.fn(async () => status)
    const hotSwitchServer = vi.fn(async (_role: 'main' | 'game', serverId: string) => {
      status.activeMainServerId = serverId
      return { swapped: true, status }
    })

    const ctrl = new GameAutoSwitchController({
      getConfig: () => cfg,
      getServers: () => [SRV_NL, SRV_DE],
      getStatus: () => status,
      setActiveMainServer: (id) => {
        cfg = { ...cfg, activeMainServerId: id }
        return cfg
      },
      connectOrReload,
      hotSwitchServer,
      disconnect: vi.fn(async () => undefined),
      emitGameDetected: vi.fn(),
      emitNotice: vi.fn()
    })

    await ctrl.handleProcessStateChange({ kind: 'game', processName: 'RocketLeague.exe', active: true })
    expect(hotSwitchServer).toHaveBeenCalledWith('main', 'srv-de')
    expect(connectOrReload).not.toHaveBeenCalled()

    await ctrl.handleProcessStateChange({ kind: 'game', processName: 'RocketLeague.exe', active: false })
    expect(hotSwitchServer).toHaveBeenCalledWith('main', 'srv-nl')
    expect(connectOrReload).not.toHaveBeenCalled()
  })
})
