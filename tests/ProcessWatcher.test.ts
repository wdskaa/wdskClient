import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_CONFIG } from '../src/shared/constants'
import { normalizeProcessName, processNameKey } from '../src/shared/processUtils'
import type { AppConfig } from '../src/shared/types/config'
import { ProcessWatcher, type ProcessReconcileState, type ProcessStateEvent } from '../src/main/system/ProcessWatcher'
import type { WinHelperBridge } from '../src/main/system/WinHelperBridge'

function makeConfig(patch?: Partial<AppConfig>): AppConfig {
  return {
    ...structuredClone(DEFAULT_CONFIG),
    ...patch
  }
}

describe('processUtils', () => {
  it('normalizes missing .exe, full paths, quotes, and whitespace', () => {
    expect(normalizeProcessName('Telegram')).toBe('Telegram.exe')
    expect(normalizeProcessName('  Telegram.exe  ')).toBe('Telegram.exe')
    expect(normalizeProcessName('"C:\\Users\\Test\\AppData\\Telegram Desktop\\Telegram.exe"')).toBe('Telegram.exe')
    expect(normalizeProcessName('C:/Apps/Discord')).toBe('Discord.exe')
    expect(normalizeProcessName("  'spotify'  ")).toBe('spotify.exe')
    expect(normalizeProcessName('   ')).toBe('')
    expect(processNameKey('Telegram')).toBe('telegram.exe')
  })
})

describe('ProcessWatcher', () => {
  it('tracks multiple simultaneous VPN apps and keeps active until the last app closes', async () => {
    let running = new Set(['svchost.exe', 'telegram.exe', 'discord.exe'])
    const winHelper = {
      listRunningProcessNames: vi.fn(async () => new Set(running))
    } as unknown as WinHelperBridge

    const cfg = makeConfig({
      appTunRules: [
        {
          id: 'a1',
          processName: 'Telegram',
          displayName: 'Telegram',
          action: 'vpn',
          enabled: true,
          preferredServerId: null,
          autoActivateTun: true
        },
        {
          id: 'a2',
          processName: 'Discord.exe',
          displayName: 'Discord',
          action: 'vpn',
          enabled: true,
          preferredServerId: null,
          autoActivateTun: true
        }
      ]
    })

    const events: ProcessStateEvent[] = []
    const reconciles: ProcessReconcileState[] = []
    const watcher = new ProcessWatcher(
      winHelper,
      () => cfg,
      (ev) => events.push(ev),
      (r) => reconciles.push(r)
    )

    const snap1 = await watcher.syncNow()
    expect(snap1.activeApps).toEqual(['Telegram.exe', 'Discord.exe'])
    expect(watcher.isAppOrGameActive()).toBe(true)
    expect(events).toEqual([
      { kind: 'app', processName: 'Telegram.exe', active: true },
      { kind: 'app', processName: 'Discord.exe', active: true }
    ])
    expect(reconciles).toHaveLength(0)

    // Stable tick fires onReconcile so any tunActive drift self-heals
    await watcher.syncNow()
    expect(reconciles).toHaveLength(1)
    expect(reconciles[0]).toMatchObject({
      hasActiveApp: true,
      hasActiveGame: false,
      activeApps: ['Telegram.exe', 'Discord.exe']
    })

    // Closing Discord.exe keeps Telegram.exe active
    running = new Set(['svchost.exe', 'telegram.exe'])
    await watcher.syncNow()
    expect(watcher.isAppOrGameActive()).toBe(true)
    expect(watcher.getActiveAppProcesses()).toEqual(['Telegram.exe'])
    expect(events[events.length - 1]).toEqual({
      kind: 'app',
      processName: 'Discord.exe',
      active: false
    })

    // Closing Telegram.exe clears active state
    running = new Set(['svchost.exe'])
    await watcher.syncNow()
    expect(watcher.isAppOrGameActive()).toBe(false)
    expect(watcher.getActiveAppProcesses()).toEqual([])
    expect(events[events.length - 1]).toEqual({
      kind: 'app',
      processName: 'Telegram.exe',
      active: false
    })
  })

  it('syncNow({ silentApps: true }) updates active apps without emitting app edge events so upsertApp triggers a single reload', async () => {
    const winHelper = {
      listRunningProcessNames: vi.fn(async () => new Set(['svchost.exe', 'telegram.exe']))
    } as unknown as WinHelperBridge

    const cfg = makeConfig({
      appTunRules: [
        {
          id: 'a1',
          processName: 'Telegram.exe',
          displayName: 'Telegram',
          action: 'vpn',
          enabled: true,
          preferredServerId: null,
          autoActivateTun: true
        }
      ]
    })

    const events: ProcessStateEvent[] = []
    const reconciles: ProcessReconcileState[] = []
    const watcher = new ProcessWatcher(
      winHelper,
      () => cfg,
      (ev) => events.push(ev),
      (r) => reconciles.push(r)
    )

    const snap = await watcher.syncNow({ silentApps: true })
    expect(snap.activeApps).toEqual(['Telegram.exe'])
    expect(watcher.isAppOrGameActive()).toBe(true)
    expect(events).toHaveLength(0)
    expect(reconciles).toHaveLength(0)
  })

  it('waits for an in-flight poll and re-evaluates fresh config in syncNow()', async () => {
    let resolveFirst!: (val: Set<string>) => void
    let callCount = 0
    const winHelper = {
      listRunningProcessNames: vi.fn(async () => {
        callCount += 1
        if (callCount === 1) {
          return new Promise<Set<string>>((resolve) => {
            resolveFirst = resolve
          })
        }
        return new Set(['svchost.exe', 'telegram.exe'])
      })
    } as unknown as WinHelperBridge

    let cfg = makeConfig({
      appTunRules: [
        {
          id: 'a0',
          processName: 'Spotify.exe',
          displayName: 'Spotify',
          action: 'vpn',
          enabled: true,
          preferredServerId: null,
          autoActivateTun: true
        }
      ]
    })

    const events: ProcessStateEvent[] = []
    const watcher = new ProcessWatcher(winHelper, () => cfg, (ev) => events.push(ev))

    // Start first poll with old config (only Spotify)
    const firstPoll = watcher.syncNow()

    // Mid-flight, user adds Telegram.exe and calls syncNow({ silentApps: true })
    cfg = makeConfig({
      appTunRules: [
        ...cfg.appTunRules,
        {
          id: 'a1',
          processName: 'Telegram.exe',
          displayName: 'Telegram',
          action: 'vpn',
          enabled: true,
          preferredServerId: null,
          autoActivateTun: true
        }
      ]
    })
    const secondPoll = watcher.syncNow({ silentApps: true })

    resolveFirst(new Set(['svchost.exe', 'telegram.exe']))
    await firstPoll
    const snap2 = await secondPoll

    expect(callCount).toBe(2)
    expect(snap2.activeApps).toEqual(['Telegram.exe'])
    expect(watcher.isAppOrGameActive()).toBe(true)
  })

  it('ignores transient empty process list from tasklist.exe without dropping active TUN state', async () => {
    let running = new Set(['svchost.exe', 'telegram.exe'])
    const winHelper = {
      listRunningProcessNames: vi.fn(async () => new Set(running))
    } as unknown as WinHelperBridge

    const cfg = makeConfig({
      appTunRules: [
        {
          id: 'a1',
          processName: 'Telegram.exe',
          displayName: 'Telegram',
          action: 'vpn',
          enabled: true,
          preferredServerId: null,
          autoActivateTun: true
        }
      ]
    })

    const events: ProcessStateEvent[] = []
    const watcher = new ProcessWatcher(winHelper, () => cfg, (ev) => events.push(ev))

    await watcher.syncNow()
    expect(watcher.isAppOrGameActive()).toBe(true)

    // Simulate tasklist timeout returning empty set
    running = new Set()
    await watcher.syncNow()
    expect(watcher.isAppOrGameActive()).toBe(true)
    expect(events).toHaveLength(1)
  })
})
