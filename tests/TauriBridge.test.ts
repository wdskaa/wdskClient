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

  it('routes all Stage 2B and Stage 3 methods to real Tauri commands (zero stubs)', async () => {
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

    await api.tray.openTab('rules')
    expect(invokeMock).toHaveBeenLastCalledWith('tray_open_tab', { tab: 'rules' })

    api.tray.resize(412)
    expect(invokeMock).toHaveBeenLastCalledWith('tray_resize', { height: 412 })

    api.tray.hide()
    expect(invokeMock).toHaveBeenLastCalledWith('tray_hide')

    await api.hud.test('enter')
    expect(invokeMock).toHaveBeenLastCalledWith('hud_test', { kind: 'enter' })

    api.hud.ready()
    expect(invokeMock).toHaveBeenLastCalledWith('hud_ready')

    await api.updater.check(true)
    expect(invokeMock).toHaveBeenLastCalledWith('updater_check', { manual: true })

    await api.updater.downloadAndInstall()
    expect(invokeMock).toHaveBeenLastCalledWith('updater_download_and_install')

    await api.updater.cancel()
    expect(invokeMock).toHaveBeenLastCalledWith('updater_cancel')
  })
})
