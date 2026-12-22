import { describe, it, expect, vi, beforeEach } from 'vitest'

const unlistenSpy = vi.fn()
let resolveListen: ((fn: () => void) => void) | null = null
const invokeMock = vi.fn()

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args)
}))

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(
    () =>
      new Promise<() => void>((resolve) => {
        resolveListen = resolve
      })
  )
}))

import { createTauriWdskApi } from '../src/renderer/api/tauriBridge'
import { toMediaUrl } from '../src/renderer/api/mediaUrl'

describe('tauriBridge & mediaUrl', () => {
  beforeEach(() => {
    unlistenSpy.mockReset()
    invokeMock.mockReset()
    resolveListen = null
  })

  it('toMediaUrl uses wdsk-media:// in Electron and http://wdsk-media.localhost in Tauri', () => {
    expect(toMediaUrl('C:\\wall\\bg.mp4')).toBe('wdsk-media://local?path=C%3A%5Cwall%5Cbg.mp4')

    const g = globalThis as unknown as { window?: Record<string, unknown> }
    const prev = g.window
    g.window = { __TAURI_INTERNALS__: {} }
    try {
      expect(toMediaUrl('C:\\wall\\bg.mp4')).toBe(
        'http://wdsk-media.localhost/local?path=C%3A%5Cwall%5Cbg.mp4'
      )
    } finally {
      g.window = prev
    }
  })

  it('onEvent safely unsubscribes even when disposed before listen() resolves', async () => {
    const api = createTauriWdskApi()
    const cb = vi.fn()
    const unsub = api.onEvent('core:state', cb)

    // Unsubscribe synchronously BEFORE listen promise resolves (React 19 StrictMode pattern)
    unsub()
    expect(resolveListen).not.toBeNull()
    resolveListen!(unlistenSpy)
    await Promise.resolve()
    await Promise.resolve()

    expect(unlistenSpy).toHaveBeenCalledTimes(1)
  })

  it('routes Stage 2B methods to real Tauri commands and leaves only Stage 3 stubs', async () => {
    invokeMock.mockResolvedValue({})
    const api = createTauriWdskApi()

    await api.core.connect()
    expect(invokeMock).toHaveBeenLastCalledWith('core_connect')

    await api.core.selectServer('srv-1', 'main')
    expect(invokeMock).toHaveBeenLastCalledWith('core_select_server', {
      serverId: 'srv-1',
      role: 'main'
    })

    await api.routing.forceSyncAll()
    expect(invokeMock).toHaveBeenLastCalledWith('routing_force_sync_all')

    await api.servers.addSubscription('https://example.com/sub', 'MySub')
    expect(invokeMock).toHaveBeenLastCalledWith('servers_add_subscription', {
      url: 'https://example.com/sub',
      customName: 'MySub'
    })

    await api.hud.test()
    expect(invokeMock).toHaveBeenLastCalledWith('stage_3_stub', { feature: 'hud:test' })
  })
})
