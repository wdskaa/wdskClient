import path from 'path'
import { pathToFileURL } from 'url'
import { describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, Session } from 'electron'
import {
  PROD_HEADER_CSP,
  PROD_META_CSP,
  configureDefaultSessionSecurity,
  hardenWindow,
  isAllowedNavigationUrl
} from '../src/main/security/windowHardening'

describe('isAllowedNavigationUrl', () => {
  const htmlPath = path.resolve('C:\\Program Files\\wdskClient\\resources\\app.asar\\out\\renderer\\index.html')

  it('allows only exact renderer index.html (with query/hash) in production file:// mode', () => {
    const fileUrl = pathToFileURL(htmlPath).toString()
    const opts = { rendererHtmlPath: htmlPath }

    expect(isAllowedNavigationUrl(fileUrl, opts, 'win32')).toBe(true)
    expect(isAllowedNavigationUrl(`${fileUrl}?minimized=1`, opts, 'win32')).toBe(true)
    expect(isAllowedNavigationUrl(`${fileUrl}#tray`, opts, 'win32')).toBe(true)
    expect(isAllowedNavigationUrl(`${fileUrl}#hud`, opts, 'win32')).toBe(true)
    // Case-insensitive drive/path on Windows
    expect(isAllowedNavigationUrl(fileUrl.replace('C:', 'c:'), opts, 'win32')).toBe(true)

    // Blocked targets (dropped files, UNC, external web, javascript:, data:, custom protocol)
    expect(isAllowedNavigationUrl('file:///C:/Users/test/dropped.png', opts, 'win32')).toBe(false)
    expect(isAllowedNavigationUrl('file://evil-host/share/index.html', opts, 'win32')).toBe(false)
    expect(isAllowedNavigationUrl('https://google.com/', opts, 'win32')).toBe(false)
    expect(isAllowedNavigationUrl('javascript:alert(1)', opts, 'win32')).toBe(false)
    expect(isAllowedNavigationUrl('data:text/html,<h1>x</h1>', opts, 'win32')).toBe(false)
    expect(isAllowedNavigationUrl('wdsk-media://local/?path=C:/a.png', opts, 'win32')).toBe(false)
  })

  it('allows only same origin in dev mode (ELECTRON_RENDERER_URL)', () => {
    const opts = { rendererUrl: 'http://localhost:5173', rendererHtmlPath: htmlPath }

    expect(isAllowedNavigationUrl('http://localhost:5173/', opts)).toBe(true)
    expect(isAllowedNavigationUrl('http://localhost:5173/?minimized=1', opts)).toBe(true)
    expect(isAllowedNavigationUrl('http://localhost:5173/#tray', opts)).toBe(true)

    expect(isAllowedNavigationUrl('http://localhost:5174/', opts)).toBe(false)
    expect(isAllowedNavigationUrl('https://localhost:5173/', opts)).toBe(false)
    expect(isAllowedNavigationUrl('http://evil.com/', opts)).toBe(false)
    expect(isAllowedNavigationUrl(pathToFileURL(htmlPath).toString(), opts)).toBe(false)
  })
})

describe('hardenWindow & configureDefaultSessionSecurity', () => {
  it('blocks window.open, disallowed navigations/redirects, and webview attachment', () => {
    const listeners = new Map<string, (...args: unknown[]) => void>()
    let openHandler: (() => { action: string }) | null = null

    const fakeWin = {
      webContents: {
        setWindowOpenHandler: vi.fn((fn: () => { action: string }) => {
          openHandler = fn
        }),
        on: vi.fn((event: string, fn: (...args: unknown[]) => void) => {
          listeners.set(event, fn)
        })
      }
    } as unknown as BrowserWindow

    const opts = { rendererUrl: 'http://localhost:5173', rendererHtmlPath: 'C:\\app\\index.html' }
    hardenWindow(fakeWin, opts)

    expect(openHandler).not.toBeNull()
    expect(openHandler!()).toEqual({ action: 'deny' })

    const navBad = { preventDefault: vi.fn() }
    listeners.get('will-navigate')?.(navBad, 'https://evil.example/')
    expect(navBad.preventDefault).toHaveBeenCalledTimes(1)

    const navGood = { preventDefault: vi.fn() }
    listeners.get('will-navigate')?.(navGood, 'http://localhost:5173/#hud')
    expect(navGood.preventDefault).not.toHaveBeenCalled()

    const redirBad = { preventDefault: vi.fn() }
    listeners.get('will-redirect')?.(redirBad, 'https://evil.example/')
    expect(redirBad.preventDefault).toHaveBeenCalledTimes(1)

    const webviewEv = { preventDefault: vi.fn() }
    listeners.get('will-attach-webview')?.(webviewEv)
    expect(webviewEv.preventDefault).toHaveBeenCalledTimes(1)
  })

  it('denies dangerous permissions and attaches prod CSP without overwriting wdsk-media:// headers', () => {
    let reqHandler: ((wc: unknown, perm: string, cb: (allowed: boolean) => void) => void) | null = null
    let checkHandler: ((wc: unknown, perm: string) => boolean) | null = null
    let headersHandler:
      | ((
          details: { resourceType: string; url: string; responseHeaders?: Record<string, string[]> },
          cb: (res: { cancel?: boolean; responseHeaders?: Record<string, string[]> }) => void
        ) => void)
      | null = null

    const fakeSession = {
      setPermissionRequestHandler: vi.fn((fn) => {
        reqHandler = fn
      }),
      setPermissionCheckHandler: vi.fn((fn) => {
        checkHandler = fn
      }),
      webRequest: {
        onHeadersReceived: vi.fn((fn) => {
          headersHandler = fn
        })
      }
    } as unknown as Session

    configureDefaultSessionSecurity(fakeSession, { isDev: false })

    const cbAllow = vi.fn()
    reqHandler!(null, 'clipboard-sanitized-write', cbAllow)
    expect(cbAllow).toHaveBeenCalledWith(true)
    expect(checkHandler!(null, 'clipboard-sanitized-write')).toBe(true)

    for (const denied of ['media', 'geolocation', 'notifications', 'hid', 'usb', 'display-capture']) {
      const cbDeny = vi.fn()
      reqHandler!(null, denied, cbDeny)
      expect(cbDeny).toHaveBeenCalledWith(false)
      expect(checkHandler!(null, denied)).toBe(false)
    }

    // Must NOT touch wdsk-media:// responses (SVG has its own sandbox CSP)
    const mediaCb = vi.fn()
    headersHandler!(
      {
        resourceType: 'mainFrame',
        url: 'wdsk-media://local/?path=C:/icon.svg',
        responseHeaders: { 'Content-Security-Policy': ["sandbox; default-src 'none'"] }
      },
      mediaCb
    )
    expect(mediaCb).toHaveBeenCalledWith({ cancel: false })

    // Must attach PROD_HEADER_CSP on mainFrame document
    const docCb = vi.fn()
    headersHandler!(
      {
        resourceType: 'mainFrame',
        url: 'file:///C:/app/index.html',
        responseHeaders: {}
      },
      docCb
    )
    expect(docCb).toHaveBeenCalledWith({
      responseHeaders: { 'Content-Security-Policy': [PROD_HEADER_CSP] }
    })
    expect(PROD_META_CSP).toContain('wdsk-media:')
    expect(PROD_META_CSP).toContain("script-src 'self'")
  })
})
