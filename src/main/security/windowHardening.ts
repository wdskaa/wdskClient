import path from 'path'
import { fileURLToPath } from 'url'
import type { BrowserWindow, Session } from 'electron'

export interface WindowHardeningOptions {
  rendererUrl?: string
  rendererHtmlPath: string
}

export const ALLOWED_PERMISSIONS: ReadonlySet<string> = new Set(['clipboard-sanitized-write'])

export const PROD_META_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' wdsk-media: data: blob:",
  "media-src 'self' wdsk-media: data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' wdsk-media: data: blob:",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'"
].join('; ')

export const PROD_HEADER_CSP = `${PROD_META_CSP}; frame-ancestors 'none'`

function normalizeFsPath(p: string, platform = process.platform): string {
  const resolved = path.resolve(p)
  return platform === 'win32' ? resolved.toLowerCase() : resolved
}

/**
 * Pure URL validator for will-navigate / will-redirect guards.
 * - Dev (rendererUrl set): allows only same origin (protocol + host + port).
 * - Prod (file://): allows only exact resolved rendererHtmlPath (with any ?query / #hash).
 */
export function isAllowedNavigationUrl(
  targetUrl: string,
  opts: WindowHardeningOptions,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (!targetUrl || typeof targetUrl !== 'string') return false
  let parsed: URL
  try {
    parsed = new URL(targetUrl)
  } catch {
    return false
  }

  if (opts.rendererUrl) {
    try {
      const allowed = new URL(opts.rendererUrl)
      return (
        (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
        parsed.origin === allowed.origin
      )
    } catch {
      return false
    }
  }

  if (parsed.protocol !== 'file:') return false
  // Block UNC file://server/share/... hosts on Windows
  if (parsed.hostname && parsed.hostname.toLowerCase() !== 'localhost') return false

  try {
    const filePath = fileURLToPath(parsed)
    return normalizeFsPath(filePath, platform) === normalizeFsPath(opts.rendererHtmlPath, platform)
  } catch {
    return false
  }
}

/**
 * Applies navigation, popup, and webview guards to any BrowserWindow (main, tray, HUD).
 */
export function hardenWindow(win: BrowserWindow, opts: WindowHardeningOptions): void {
  const wc = win.webContents

  wc.setWindowOpenHandler(() => ({ action: 'deny' }))

  wc.on('will-navigate', (event, url) => {
    if (!isAllowedNavigationUrl(url, opts)) {
      event.preventDefault()
    }
  })

  wc.on('will-redirect', (event, url) => {
    if (!isAllowedNavigationUrl(url, opts)) {
      event.preventDefault()
    }
  })

  wc.on('will-attach-webview', (event) => {
    event.preventDefault()
  })
}

/**
 * Restricts default session permissions and attaches production CSP headers
 * to mainFrame responses without overriding custom SVG sandbox CSP on wdsk-media://.
 */
export function configureDefaultSessionSecurity(
  ses: Session,
  opts: { isDev: boolean }
): void {
  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(ALLOWED_PERMISSIONS.has(permission))
  })

  ses.setPermissionCheckHandler((_wc, permission) => {
    return ALLOWED_PERMISSIONS.has(permission)
  })

  if (typeof ses.setDevicePermissionHandler === 'function') {
    ses.setDevicePermissionHandler(() => false)
  }

  if (!opts.isDev) {
    ses.webRequest.onHeadersReceived((details, callback) => {
      if (details.resourceType !== 'mainFrame' || details.url.startsWith('wdsk-media://')) {
        callback({ cancel: false })
        return
      }
      const headers = { ...(details.responseHeaders ?? {}) }
      for (const k of Object.keys(headers)) {
        if (k.toLowerCase() === 'content-security-policy') delete headers[k]
      }
      headers['Content-Security-Policy'] = [PROD_HEADER_CSP]
      callback({ responseHeaders: headers })
    })
  }
}
