import { BrowserWindow, screen, type Display, type Rectangle } from 'electron'
import type { AppConfig, GameHudCorner } from '../../shared/types/config'
import type { GameHudPayload } from '../../shared/types/ipc'
import { hardenWindow } from '../security/windowHardening'

export const HUD_WIDTH = 384 // 352px card + 16px transparent glow padding on each side
export const HUD_HEIGHT = 104 // 72px card + 16px transparent glow padding top/bottom
export const HUD_VISUAL_MARGIN = 20
export const HUD_GLOW_PADDING = 16
export const HUD_EDGE_OFFSET = HUD_VISUAL_MARGIN - HUD_GLOW_PADDING // 4px

const EXIT_ANIM_MS = 340
const IDLE_REAP_MS = 30_000
const LOAD_WATCHDOG_MS = 4_000

export const BRAND_HUD_ACCENT = {
  accentHex: '#7c5cff',
  accentRgb: '124, 92, 255',
  useBrandGradient: true
} as const

export interface LiveAccentColor {
  hex: string
  rgb: string
}

export function parseHexToRgb(rawHex: string | undefined | null): LiveAccentColor | null {
  if (typeof rawHex !== 'string') return null
  const clean = rawHex.trim().replace(/^#/, '')
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null
  const r = parseInt(clean.slice(0, 2), 16)
  const g = parseInt(clean.slice(2, 4), 16)
  const b = parseInt(clean.slice(4, 6), 16)
  return {
    hex: `#${clean.toLowerCase()}`,
    rgb: `${r}, ${g}, ${b}`
  }
}

export function sanitizeLiveAccent(hex: unknown, _rgb?: unknown): LiveAccentColor | null {
  if (typeof hex !== 'string') return null
  return parseHexToRgb(hex)
}

export function ensureReadableAccent(color: LiveAccentColor): LiveAccentColor {
  const [r, g, b] = color.rgb.split(',').map((v) => Number(v.trim()))
  const peak = Math.max(r, g, b)
  if (peak >= 130) return color
  const boost = peak > 0 ? 155 / peak : 1
  const nr = peak > 0 ? Math.min(255, Math.round(r * boost)) : 124
  const ng = peak > 0 ? Math.min(255, Math.round(g * boost)) : 92
  const nb = peak > 0 ? Math.min(255, Math.round(b * boost)) : 255
  const hex = '#' + [nr, ng, nb].map((x) => x.toString(16).padStart(2, '0')).join('')
  return { hex, rgb: `${nr}, ${ng}, ${nb}` }
}

/**
 * Resolves active HUD accent styling:
 * 1. syncAccentColor === false -> signature wdskClient violet-blue gradient
 * 2. Live Ambilight enabled + cached live color -> live wallpaper color (even when main window is hidden)
 * 3. Manual theme accent hex -> user's configured accent color
 * 4. Fallback -> signature brand gradient
 */
export function resolveHudAccent(
  cfg: Pick<AppConfig, 'gameHud' | 'theme'>,
  lastLiveAccent: LiveAccentColor | null
): { accentHex: string; accentRgb: string; useBrandGradient: boolean } {
  const syncColor = cfg.gameHud?.syncAccentColor !== false
  if (!syncColor) {
    return { ...BRAND_HUD_ACCENT }
  }

  if (cfg.theme?.ambilight?.enabled && lastLiveAccent) {
    const readable = ensureReadableAccent(lastLiveAccent)
    return {
      accentHex: readable.hex,
      accentRgb: readable.rgb,
      useBrandGradient: false
    }
  }

  const manual = parseHexToRgb(cfg.theme?.ambilight?.manualAccentHex)
  if (manual) {
    const readable = ensureReadableAccent(manual)
    return {
      accentHex: readable.hex,
      accentRgb: readable.rgb,
      useBrandGradient: false
    }
  }

  return { ...BRAND_HUD_ACCENT }
}

/**
 * Pure corner-positioning math against display workArea (supports negative coordinates & multi-monitor DPI).
 */
export function computeHudBounds(corner: GameHudCorner, workArea: Rectangle): Rectangle {
  const isLeft = corner === 'top-left' || corner === 'bottom-left'
  const isBottom = corner === 'bottom-left' || corner === 'bottom-right'

  const x = isLeft
    ? workArea.x + HUD_EDGE_OFFSET
    : workArea.x + workArea.width - HUD_WIDTH - HUD_EDGE_OFFSET

  const y = isBottom
    ? workArea.y + workArea.height - HUD_HEIGHT - HUD_EDGE_OFFSET
    : workArea.y + HUD_EDGE_OFFSET

  return {
    x: Math.round(x),
    y: Math.round(y),
    width: HUD_WIDTH,
    height: HUD_HEIGHT
  }
}

export class GameHudWindowManager {
  private win: BrowserWindow | null = null
  private loaded = false
  private rendererReady = false
  private disposed = false
  private seqId = 0
  private pendingPayload: GameHudPayload | null = null
  private pendingDisplay: Display | null = null
  private lastScaleFactor: number | null = null

  private revealFallbackTimer: NodeJS.Timeout | null = null
  private exitAnimTimer: NodeJS.Timeout | null = null
  private hideTimer: NodeJS.Timeout | null = null
  private idleReapTimer: NodeJS.Timeout | null = null

  constructor(
    private readonly preloadPath: string,
    private readonly rendererUrl: string | undefined,
    private readonly rendererHtmlPath: string
  ) {}

  private clearLifecycleTimers(): void {
    if (this.revealFallbackTimer) {
      clearTimeout(this.revealFallbackTimer)
      this.revealFallbackTimer = null
    }
    if (this.exitAnimTimer) {
      clearTimeout(this.exitAnimTimer)
      this.exitAnimTimer = null
    }
    if (this.hideTimer) {
      clearTimeout(this.hideTimer)
      this.hideTimer = null
    }
    if (this.idleReapTimer) {
      clearTimeout(this.idleReapTimer)
      this.idleReapTimer = null
    }
  }

  private scheduleReap(): void {
    if (this.idleReapTimer) {
      clearTimeout(this.idleReapTimer)
    }
    this.idleReapTimer = setTimeout(() => {
      this.idleReapTimer = null
      this.reap()
    }, IDLE_REAP_MS)
  }

  private reap(): void {
    const win = this.getWindow()
    if (!win || win.isVisible() || this.pendingPayload) return
    this.loaded = false
    this.rendererReady = false
    this.lastScaleFactor = screen.getPrimaryDisplay().scaleFactor
    win.removeAllListeners('close')
    win.removeAllListeners('closed')
    win.destroy()
    this.win = null
  }

  private getWindow(): BrowserWindow | null {
    return this.win && !this.win.isDestroyed() ? this.win : null
  }

  private create(): BrowserWindow {
    const existing = this.getWindow()
    if (existing) return existing

    this.loaded = false
    this.rendererReady = false
    this.lastScaleFactor = screen.getPrimaryDisplay().scaleFactor

    const win = new BrowserWindow({
      width: HUD_WIDTH,
      height: HUD_HEIGHT,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false, // WS_EX_NOACTIVATE — never steals focus or triggers alt-tab
      show: false,
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
        backgroundThrottling: false
      }
    })

    hardenWindow(win, {
      rendererUrl: this.rendererUrl,
      rendererHtmlPath: this.rendererHtmlPath
    })

    win.setIgnoreMouseEvents(true, { forward: false })
    win.setAlwaysOnTop(true, 'screen-saver', 1)
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })

    const resetBrokenWindow = (): void => {
      if (this.win !== win) return
      this.clearLifecycleTimers()
      this.loaded = false
      this.rendererReady = false
      this.pendingPayload = null
      this.pendingDisplay = null
      this.lastScaleFactor = null
      this.win = null
      if (!win.isDestroyed()) {
        win.removeAllListeners('close')
        win.removeAllListeners('closed')
        win.destroy()
      }
    }

    win.webContents.once('did-finish-load', () => {
      if (this.win !== win || win.isDestroyed()) return
      this.loaded = true
      if (this.pendingPayload) {
        if (this.rendererReady) {
          this.flushPending(win)
        } else {
          this.armLoadWatchdog(win)
        }
      } else if (!win.isVisible()) {
        this.scheduleReap()
      }
    })

    win.webContents.on('did-fail-load', () => {
      resetBrokenWindow()
    })

    win.webContents.on('render-process-gone', () => {
      resetBrokenWindow()
    })

    win.on('close', (e) => {
      if (!this.disposed && !win.isDestroyed()) {
        e.preventDefault()
        win.hide()
      }
    })

    win.on('closed', () => {
      if (this.win === win) {
        this.clearLifecycleTimers()
        this.win = null
        this.loaded = false
        this.rendererReady = false
        this.pendingPayload = null
        this.pendingDisplay = null
        this.lastScaleFactor = null
      }
    })

    if (this.rendererUrl) {
      void win.loadURL(`${this.rendererUrl}#hud`)
    } else {
      void win.loadFile(this.rendererHtmlPath, { hash: 'hud' })
    }

    this.win = win
    return win
  }

  private armLoadWatchdog(win: BrowserWindow): void {
    if (this.revealFallbackTimer) clearTimeout(this.revealFallbackTimer)
    this.revealFallbackTimer = setTimeout(() => {
      this.revealFallbackTimer = null
      if (this.win !== win || this.rendererReady) return
      // Renderer failed to mount hud:ready in time — tear down window without permanently disposing manager
      this.tearDownWindow()
    }, LOAD_WATCHDOG_MS)
  }

  private tearDownWindow(): void {
    this.seqId++
    this.pendingPayload = null
    this.pendingDisplay = null
    this.clearLifecycleTimers()
    this.loaded = false
    this.rendererReady = false
    try {
      this.lastScaleFactor = screen.getPrimaryDisplay().scaleFactor
    } catch {
      this.lastScaleFactor = null
    }
    if (this.win && !this.win.isDestroyed()) {
      this.win.removeAllListeners('close')
      this.win.removeAllListeners('closed')
      this.win.destroy()
    }
    this.win = null
  }

  private applyPosition(win: BrowserWindow, corner: GameHudCorner, display: Display): void {
    const bounds = computeHudBounds(corner, display.workArea)
    const scaleChanged = this.lastScaleFactor !== null && this.lastScaleFactor !== display.scaleFactor
    if (scaleChanged) {
      // Windows per-monitor DPI quirk: briefly unlock resizable so setBounds applies exact logical size
      win.setResizable(true)
      win.setBounds(bounds, false)
      win.setBounds(bounds, false)
      win.setResizable(false)
    } else {
      win.setBounds(bounds, false)
    }
    this.lastScaleFactor = display.scaleFactor
  }

  private flushPending(win: BrowserWindow): void {
    const payload = this.pendingPayload
    const display = this.pendingDisplay ?? screen.getPrimaryDisplay()
    this.pendingPayload = null
    this.pendingDisplay = null
    if (!payload || win.isDestroyed()) return
    this.deliverAndReveal(win, payload, display)
  }

  private deliverAndReveal(win: BrowserWindow, payload: GameHudPayload, display: Display): void {
    this.clearLifecycleTimers()
    if (win.isDestroyed()) return

    this.applyPosition(win, payload.corner, display)
    win.setIgnoreMouseEvents(true, { forward: false })
    win.webContents.send('hud:show', payload)
    win.showInactive()
    // Re-assert topmost AFTER SW_SHOWNOACTIVATE so Win11 raises it reliably over borderless games & taskbar
    win.setAlwaysOnTop(true, 'screen-saver', 1)

    const activeSeq = payload.id
    this.exitAnimTimer = setTimeout(() => {
      this.exitAnimTimer = null
      if (this.seqId !== activeSeq) return
      const current = this.getWindow()
      if (!current) return
      current.webContents.send('hud:hide', { id: activeSeq })

      this.hideTimer = setTimeout(() => {
        this.hideTimer = null
        if (this.seqId !== activeSeq) return
        const latest = this.getWindow()
        if (!latest) return
        if (latest.isVisible()) {
          latest.hide()
        }
        this.scheduleReap()
      }, EXIT_ANIM_MS)
    }, payload.durationMs)
  }

  /**
   * Called by renderer IPC `hud:ready` as soon as GameHudOverlayApp subscribes to `hud:show`.
   */
  public markReady(sender?: Electron.WebContents): void {
    if (this.disposed) return
    const win = this.getWindow()
    if (!win) return
    if (sender && win.webContents !== sender) return
    this.rendererReady = true
    if (this.revealFallbackTimer) {
      clearTimeout(this.revealFallbackTimer)
      this.revealFallbackTimer = null
    }
    if (this.pendingPayload) {
      this.flushPending(win)
    }
  }

  public show(input: Omit<GameHudPayload, 'id'>, targetDisplay?: Display): number {
    if (this.disposed) return 0
    const id = ++this.seqId
    const durationMs = Math.max(1500, Math.min(10_000, Math.round(input.durationMs || 4200)))
    const payload: GameHudPayload = {
      ...input,
      id,
      durationMs
    }
    const display = targetDisplay ?? screen.getPrimaryDisplay()

    this.clearLifecycleTimers()
    const win = this.create()

    if (this.rendererReady) {
      this.pendingPayload = null
      this.pendingDisplay = null
      this.deliverAndReveal(win, payload, display)
      return id
    }

    this.pendingPayload = payload
    this.pendingDisplay = display
    this.applyPosition(win, payload.corner, display)
    this.armLoadWatchdog(win)
    return id
  }

  public hideNow(): void {
    this.seqId++
    this.pendingPayload = null
    this.pendingDisplay = null
    this.clearLifecycleTimers()
    const win = this.getWindow()
    if (win) {
      if (this.rendererReady) {
        win.webContents.send('hud:hide', { id: -1 })
      }
      if (win.isVisible()) {
        win.hide()
      }
      this.scheduleReap()
    }
  }

  public destroy(): void {
    this.disposed = true
    this.tearDownWindow()
  }
}
