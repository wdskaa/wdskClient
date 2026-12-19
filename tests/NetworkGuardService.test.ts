import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_CONFIG } from '../src/shared/constants'
import type { AppConfig } from '../src/shared/types/config'
import { NetworkGuardService } from '../src/main/network/NetworkGuardService'
import {
  extractForeignPreviousState,
  isWdskOwnedWinInet,
  previousStateToProxySpec,
  type PersistedNetworkGuardState,
  type WinInetRegistryState
} from '../src/main/network/networkGuardUtils'
import type { WinHelperBridge, WinInetProxySpec } from '../src/main/system/WinHelperBridge'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wdsk-netguard-test-'))
  tempDirs.push(dir)
  return dir
}

function makeConfig(overrides?: Partial<AppConfig['network']>): AppConfig {
  const cfg = structuredClone(DEFAULT_CONFIG)
  cfg.network = {
    ...cfg.network,
    guardMode: 'coexist',
    routingMode: 'system-proxy',
    mixedPort: 12080,
    ...overrides
  }
  return cfg
}

function makeDirectReg(): WinInetRegistryState {
  return {
    proxyEnable: false,
    proxyServer: null,
    proxyOverride: null,
    autoConfigUrl: null,
    autoConfigEnabled: false
  }
}

function createFakeWinHelper(initial: WinInetRegistryState) {
  let current: WinInetRegistryState = { ...initial }
  let readOverride: (() => Promise<WinInetRegistryState | null>) | null = null

  const applyWinInetProxy = vi.fn(async (spec: WinInetProxySpec): Promise<boolean> => {
    if (spec.mode === 'proxy') {
      current = {
        proxyEnable: true,
        proxyServer: spec.server,
        proxyOverride: spec.bypass,
        autoConfigUrl: null,
        autoConfigEnabled: false
      }
    } else if (spec.mode === 'pac') {
      current = {
        proxyEnable: false,
        proxyServer: null,
        proxyOverride: null,
        autoConfigUrl: spec.pacUrl,
        autoConfigEnabled: true
      }
    } else {
      current = makeDirectReg()
    }
    return true
  })

  const readWinInetProxyState = vi.fn(async (): Promise<WinInetRegistryState | null> => {
    if (readOverride) return readOverride()
    return { ...current }
  })

  const runPowerShell = vi.fn(async () => '{}')
  const flushWinInetAndBroadcast = vi.fn(async () => undefined)

  const bridge = {
    applyWinInetProxy,
    readWinInetProxyState,
    runPowerShell,
    flushWinInetAndBroadcast
  } as unknown as WinHelperBridge

  return {
    bridge,
    applyWinInetProxy,
    readWinInetProxyState,
    runPowerShell,
    getCurrent: () => ({ ...current }),
    setCurrent: (next: WinInetRegistryState) => {
      current = { ...next }
    },
    setReadOverride: (fn: (() => Promise<WinInetRegistryState | null>) | null) => {
      readOverride = fn
    }
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // ignore
    }
  }
})

describe('networkGuardUtils', () => {
  it('detects wdsk-owned proxy and PAC states without matching foreign proxies', () => {
    const persistedOldPort: PersistedNetworkGuardState = {
      version: 1,
      mode: 'proxy',
      server: '127.0.0.1:12080',
      appliedAt: 1,
      previous: null
    }
    const regOldPort: WinInetRegistryState = {
      proxyEnable: true,
      proxyServer: '127.0.0.1:12080',
      proxyOverride: '<local>',
      autoConfigUrl: null,
      autoConfigEnabled: false
    }
    // Even if user changed mixedPort to 12090 after crash, persisted state matches old port
    expect(isWdskOwnedWinInet(regOldPort, persistedOldPort, 12090)).toBe(true)

    // Heuristic catches wdsk PAC URL without state file
    const regPac: WinInetRegistryState = {
      proxyEnable: false,
      proxyServer: null,
      proxyOverride: null,
      autoConfigUrl: 'http://127.0.0.1:12081/proxy.pac?v=7',
      autoConfigEnabled: true
    }
    expect(isWdskOwnedWinInet(regPac, null, 12080)).toBe(true)

    // Per-protocol ProxyServer syntax matches exact port only (no prefix match)
    const regPerProto: WinInetRegistryState = {
      proxyEnable: true,
      proxyServer: 'http=127.0.0.1:12080;https=127.0.0.1:12080',
      proxyOverride: null,
      autoConfigUrl: null,
      autoConfigEnabled: false
    }
    expect(isWdskOwnedWinInet(regPerProto, null, 12080)).toBe(true)
    expect(isWdskOwnedWinInet(regPerProto, null, 1208)).toBe(false)

    // Foreign proxies (Happ, Clash, corp) must NEVER match
    const regHapp: WinInetRegistryState = {
      proxyEnable: true,
      proxyServer: '127.0.0.1:10808',
      proxyOverride: '<local>',
      autoConfigUrl: null,
      autoConfigEnabled: false
    }
    expect(isWdskOwnedWinInet(regHapp, null, 12080)).toBe(false)

    const regCorpPac: WinInetRegistryState = {
      proxyEnable: false,
      proxyServer: null,
      proxyOverride: null,
      autoConfigUrl: 'http://corp.internal/proxy.pac',
      autoConfigEnabled: true
    }
    expect(isWdskOwnedWinInet(regCorpPac, null, 12080)).toBe(false)
  })

  it('extractForeignPreviousState ignores disabled PAC and wdsk endpoints, and prioritizes proxy over PAC', () => {
    const disabledPac: WinInetRegistryState = {
      proxyEnable: false,
      proxyServer: null,
      proxyOverride: null,
      autoConfigUrl: 'http://old-corp.local/wpad.dat',
      autoConfigEnabled: false
    }
    expect(extractForeignPreviousState(disabledPac, 12080)).toBeNull()

    const wdskProxy: WinInetRegistryState = {
      proxyEnable: true,
      proxyServer: '127.0.0.1:12080',
      proxyOverride: '<local>',
      autoConfigUrl: null,
      autoConfigEnabled: false
    }
    expect(extractForeignPreviousState(wdskProxy, 12080)).toBeNull()

    const bothForeign: WinInetRegistryState = {
      proxyEnable: true,
      proxyServer: '10.0.0.5:8080',
      proxyOverride: 'localhost;<local>',
      autoConfigUrl: 'http://corp.local/proxy.pac',
      autoConfigEnabled: true
    }
    expect(previousStateToProxySpec(bothForeign, 12080)).toEqual({
      mode: 'proxy',
      server: '10.0.0.5:8080',
      bypass: 'localhost;<local>'
    })

    const onlyForeignPac: WinInetRegistryState = {
      proxyEnable: false,
      proxyServer: null,
      proxyOverride: null,
      autoConfigUrl: 'http://corp.local/proxy.pac',
      autoConfigEnabled: true
    }
    expect(previousStateToProxySpec(onlyForeignPac, 12080)).toEqual({
      mode: 'pac',
      pacUrl: 'http://corp.local/proxy.pac'
    })
  })
})

describe('NetworkGuardService crash recovery & state persistence', () => {
  it('cleans up stale system-proxy after crash when restarted in coexist mode with VPN off, and stays idle afterwards', async () => {
    const dataDir = makeTempDir()
    const stateFile = path.join(dataDir, 'network-guard-state.json')
    const cfg = makeConfig({ guardMode: 'coexist', routingMode: 'system-proxy', mixedPort: 12080 })
    const fake = createFakeWinHelper(makeDirectReg())

    // Instance 1: connect VPN -> applies system proxy and writes state file
    const guard1 = new NetworkGuardService(
      dataDir,
      fake.bridge,
      () => cfg,
      () => 12080,
      () => true,
      () => null
    )
    await guard1.enforceOnce()
    expect(fake.getCurrent().proxyEnable).toBe(true)
    expect(fake.getCurrent().proxyServer).toBe('127.0.0.1:12080')
    expect(fs.existsSync(stateFile)).toBe(true)

    // Simulate crash / taskkill /F (even stop() must NOT delete state file)
    guard1.stop()
    expect(fs.existsSync(stateFile)).toBe(true)

    // Instance 2: fresh startup, coexist mode, VPN OFF
    fake.applyWinInetProxy.mockClear()
    fake.readWinInetProxyState.mockClear()
    const guard2 = new NetworkGuardService(
      dataDir,
      fake.bridge,
      () => cfg,
      () => 12080,
      () => false,
      () => null
    )
    const res = await guard2.enforceOnce()
    expect(res.winInetClean).toBe(true)
    expect(fake.readWinInetProxyState).toHaveBeenCalledTimes(1)
    expect(fake.applyWinInetProxy).toHaveBeenCalledWith({ mode: 'direct' })
    expect(fake.getCurrent().proxyEnable).toBe(false)
    expect(fake.getCurrent().proxyServer).toBeNull()
    expect(fs.existsSync(stateFile)).toBe(false)

    // Subsequent 10s idle ticks must NOT spawn PowerShell at all
    fake.readWinInetProxyState.mockClear()
    fake.applyWinInetProxy.mockClear()
    await guard2.enforceOnce()
    await guard2.enforceOnce()
    expect(fake.readWinInetProxyState).not.toHaveBeenCalled()
    expect(fake.applyWinInetProxy).not.toHaveBeenCalled()
  })

  it('cleans up stale hybrid PAC AutoConfigURL after crash when restarted in coexist mode with VPN off', async () => {
    const dataDir = makeTempDir()
    const stateFile = path.join(dataDir, 'network-guard-state.json')
    const cfg = makeConfig({ guardMode: 'coexist', routingMode: 'hybrid', mixedPort: 12080 })
    const fake = createFakeWinHelper(makeDirectReg())
    const pacUrl = 'http://127.0.0.1:12081/proxy.pac?v=3'

    const guard1 = new NetworkGuardService(
      dataDir,
      fake.bridge,
      () => cfg,
      () => 12080,
      () => true,
      () => pacUrl
    )
    await guard1.enforceOnce()
    expect(fake.getCurrent().autoConfigUrl).toBe(pacUrl)
    expect(fs.existsSync(stateFile)).toBe(true)

    // Crash -> new instance with VPN off
    fake.applyWinInetProxy.mockClear()
    const guard2 = new NetworkGuardService(
      dataDir,
      fake.bridge,
      () => cfg,
      () => 12080,
      () => false,
      () => 'http://127.0.0.1:12081/proxy.pac?v=1'
    )
    const res = await guard2.enforceOnce()
    expect(res.winInetClean).toBe(true)
    expect(fake.applyWinInetProxy).toHaveBeenCalledWith({ mode: 'direct' })
    expect(fake.getCurrent().autoConfigUrl).toBeNull()
    expect(fs.existsSync(stateFile)).toBe(false)
  })

  it('never touches foreign user proxy or PAC in coexist mode when VPN is off, even if a stale state file exists', async () => {
    const dataDir = makeTempDir()
    const stateFile = path.join(dataDir, 'network-guard-state.json')
    const staleState: PersistedNetworkGuardState = {
      version: 1,
      mode: 'proxy',
      server: '127.0.0.1:12080',
      appliedAt: Date.now() - 60000,
      previous: null
    }
    fs.writeFileSync(stateFile, JSON.stringify(staleState), 'utf8')

    const foreignProxy: WinInetRegistryState = {
      proxyEnable: true,
      proxyServer: '10.10.0.5:3128',
      proxyOverride: 'localhost;<local>',
      autoConfigUrl: null,
      autoConfigEnabled: false
    }
    const fake = createFakeWinHelper(foreignProxy)
    const cfg = makeConfig({ guardMode: 'coexist', routingMode: 'system-proxy', mixedPort: 12080 })

    const guard = new NetworkGuardService(
      dataDir,
      fake.bridge,
      () => cfg,
      () => 12080,
      () => false,
      () => null
    )
    const res = await guard.enforceOnce()
    expect(res.winInetClean).toBe(true)
    expect(fake.applyWinInetProxy).not.toHaveBeenCalled()
    expect(fake.getCurrent()).toEqual(foreignProxy)
    // Stale state file is removed since Windows no longer has wdsk settings
    expect(fs.existsSync(stateFile)).toBe(false)
  })

  it('creates state file on normal connect, preserves foreign previous settings, and restores + removes state file on disconnect', async () => {
    const dataDir = makeTempDir()
    const stateFile = path.join(dataDir, 'network-guard-state.json')
    const foreignProxy: WinInetRegistryState = {
      proxyEnable: true,
      proxyServer: 'corp.proxy.local:8080',
      proxyOverride: '*.internal;<local>',
      autoConfigUrl: null,
      autoConfigEnabled: false
    }
    const fake = createFakeWinHelper(foreignProxy)
    const cfg = makeConfig({ guardMode: 'coexist', routingMode: 'system-proxy', mixedPort: 12080 })
    let connected = false

    const guard = new NetworkGuardService(
      dataDir,
      fake.bridge,
      () => cfg,
      () => 12080,
      () => connected,
      () => null
    )

    // Startup while disconnected: must not touch foreign proxy
    await guard.enforceOnce()
    expect(fake.applyWinInetProxy).not.toHaveBeenCalled()
    expect(fs.existsSync(stateFile)).toBe(false)

    // Connect VPN -> applies wdsk proxy and persists state with foreign previous
    connected = true
    await guard.enforceOnce()
    expect(fake.getCurrent().proxyServer).toBe('127.0.0.1:12080')
    expect(fs.existsSync(stateFile)).toBe(true)
    const persisted = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as PersistedNetworkGuardState
    expect(persisted.previous?.proxyServer).toBe('corp.proxy.local:8080')

    // Disconnect VPN -> restores foreign proxy and deletes state file
    connected = false
    await guard.enforceOnce()
    expect(fake.getCurrent().proxyEnable).toBe(true)
    expect(fake.getCurrent().proxyServer).toBe('corp.proxy.local:8080')
    expect(fake.getCurrent().proxyOverride).toBe('*.internal;<local>')
    expect(fs.existsSync(stateFile)).toBe(false)
  })

  it('preserves previous foreign settings across crash even when autoConnectOnLaunch connects before first enforceOnce', async () => {
    const dataDir = makeTempDir()
    const stateFile = path.join(dataDir, 'network-guard-state.json')
    const foreignProxy: WinInetRegistryState = {
      proxyEnable: true,
      proxyServer: 'corp.proxy.local:8080',
      proxyOverride: '<local>',
      autoConfigUrl: null,
      autoConfigEnabled: false
    }
    const persistedBeforeCrash: PersistedNetworkGuardState = {
      version: 1,
      mode: 'proxy',
      server: '127.0.0.1:12080',
      appliedAt: Date.now() - 5000,
      previous: foreignProxy
    }
    fs.writeFileSync(stateFile, JSON.stringify(persistedBeforeCrash), 'utf8')

    // Windows still has wdsk proxy from crashed process
    const fake = createFakeWinHelper({
      proxyEnable: true,
      proxyServer: '127.0.0.1:12080',
      proxyOverride: '<local>',
      autoConfigUrl: null,
      autoConfigEnabled: false
    })
    const cfg = makeConfig({ guardMode: 'coexist', routingMode: 'system-proxy', mixedPort: 12080 })
    let connected = true

    const guard = new NetworkGuardService(
      dataDir,
      fake.bridge,
      () => cfg,
      () => 12080,
      () => connected,
      () => null
    )

    // First enforceOnce already sees connected=true (autoConnectOnLaunch race)
    await guard.enforceOnce()
    expect(fake.getCurrent().proxyServer).toBe('127.0.0.1:12080')

    // Later user disconnects -> must restore corp.proxy.local:8080, not lose it
    connected = false
    await guard.enforceOnce()
    expect(fake.getCurrent().proxyServer).toBe('corp.proxy.local:8080')
    expect(fs.existsSync(stateFile)).toBe(false)
  })

  it('retries startup reconciliation once on transient read failure without deleting state file, and PanicReset forces direct', async () => {
    const dataDir = makeTempDir()
    const stateFile = path.join(dataDir, 'network-guard-state.json')
    const persisted: PersistedNetworkGuardState = {
      version: 1,
      mode: 'proxy',
      server: '127.0.0.1:12080',
      appliedAt: Date.now(),
      previous: {
        proxyEnable: true,
        proxyServer: 'dead.corp:8080',
        proxyOverride: '<local>',
        autoConfigUrl: null,
        autoConfigEnabled: false
      }
    }
    fs.writeFileSync(stateFile, JSON.stringify(persisted), 'utf8')

    const fake = createFakeWinHelper({
      proxyEnable: true,
      proxyServer: '127.0.0.1:12080',
      proxyOverride: '<local>',
      autoConfigUrl: null,
      autoConfigEnabled: false
    })
    let calls = 0
    fake.setReadOverride(async () => {
      calls += 1
      if (calls === 1) return null
      return fake.getCurrent()
    })

    const cfg = makeConfig({ guardMode: 'coexist', routingMode: 'system-proxy', mixedPort: 12080 })
    const guard = new NetworkGuardService(
      dataDir,
      fake.bridge,
      () => cfg,
      () => 12080,
      () => false,
      () => null
    )

    // 1st attempt: read returns null -> does not touch WinINet, keeps state file
    const r1 = await guard.enforceOnce()
    expect(r1.winInetClean).toBe(false)
    expect(fake.applyWinInetProxy).not.toHaveBeenCalled()
    expect(fs.existsSync(stateFile)).toBe(true)

    // 2nd attempt via PanicReset (resetToDirect: true) -> resets strictly to direct, ignoring dead.corp:8080
    const r2 = await guard.enforceOnce({ force: true, resetToDirect: true })
    expect(r2.winInetClean).toBe(true)
    expect(fake.applyWinInetProxy).toHaveBeenCalledWith({ mode: 'direct' })
    expect(fake.getCurrent()).toEqual(makeDirectReg())
    expect(fs.existsSync(stateFile)).toBe(false)
  })

  it('does not wipe foreign user proxy on force=true (before-quit) in coexist mode, nor after repeated read failures', async () => {
    const dataDir = makeTempDir()
    const stateFile = path.join(dataDir, 'network-guard-state.json')
    const foreignProxy: WinInetRegistryState = {
      proxyEnable: true,
      proxyServer: '127.0.0.1:10808',
      proxyOverride: '<local>',
      autoConfigUrl: 'http://127.0.0.1:12081/proxy.pac?v=3',
      autoConfigEnabled: false
    }
    // Inactive AutoConfigURL + active foreign manual proxy must NOT be treated as wdsk-owned
    expect(isWdskOwnedWinInet(foreignProxy, null, 12080)).toBe(false)

    const fake = createFakeWinHelper(foreignProxy)
    const cfg = makeConfig({ guardMode: 'coexist', routingMode: 'system-proxy', mixedPort: 12080 })
    const guard = new NetworkGuardService(
      dataDir,
      fake.bridge,
      () => cfg,
      () => 12080,
      () => false,
      () => null
    )

    // Startup + graceful shutdown enforceOnce(true) without ever connecting VPN -> foreign proxy untouched
    await guard.enforceOnce()
    await guard.enforceOnce(true)
    expect(fake.applyWinInetProxy).not.toHaveBeenCalled()
    expect(fake.getCurrent()).toEqual(foreignProxy)

    // Repeated readWinInetProxyState() === null with a leftover state file must NEVER blindly overwrite WinINet on tick 3
    fs.writeFileSync(
      stateFile,
      JSON.stringify({
        version: 1,
        mode: 'proxy',
        server: '127.0.0.1:12080',
        appliedAt: Date.now(),
        previous: null
      }),
      'utf8'
    )
    fake.setReadOverride(async () => null)
    const guard2 = new NetworkGuardService(
      dataDir,
      fake.bridge,
      () => cfg,
      () => 12080,
      () => false,
      () => null
    )
    await guard2.enforceOnce()
    await guard2.enforceOnce()
    await guard2.enforceOnce()
    expect(fake.applyWinInetProxy).not.toHaveBeenCalled()
    expect(fake.getCurrent()).toEqual(foreignProxy)
  })
})
