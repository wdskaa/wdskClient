import { afterEach, describe, expect, it } from 'vitest'
import { toMediaUrl } from '../src/renderer/api/mediaUrl'

describe('toMediaUrl', () => {
  const originalWindow = globalThis.window

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window
    } else {
      Object.defineProperty(globalThis, 'window', {
        value: originalWindow,
        configurable: true,
        writable: true
      })
    }
  })

  it('builds wdsk-media:// URL in Electron runtime', () => {
    Object.defineProperty(globalThis, 'window', {
      value: {},
      configurable: true,
      writable: true
    })

    const path = 'C:\\Users\\Админ\\Мои обои\\кнопка + #1.gif'
    expect(toMediaUrl(path)).toBe(`wdsk-media://local?path=${encodeURIComponent(path)}`)
  })

  it('builds http://wdsk-media.localhost URL in Tauri v2 WebView2 runtime', () => {
    Object.defineProperty(globalThis, 'window', {
      value: { __TAURI_INTERNALS__: {} },
      configurable: true,
      writable: true
    })

    const wallpaperPath = 'C:\\Users\\Админ\\Мои обои\\cyber city 4K.mp4'
    const buttonPath = 'D:\\Media (2026)\\кнопка.gif'

    expect(toMediaUrl(wallpaperPath)).toBe(
      `http://wdsk-media.localhost/local?path=${encodeURIComponent(wallpaperPath)}`
    )
    expect(toMediaUrl(buttonPath)).toBe(
      `http://wdsk-media.localhost/local?path=${encodeURIComponent(buttonPath)}`
    )
  })
})
