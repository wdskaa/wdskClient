import { BrowserWindow, screen, type Rectangle, type Tray } from 'electron'
import { hardenWindow } from '../security/windowHardening'

export const TRAY_POPUP_WIDTH = 332 // 308px card + 12px transparent glow/shadow padding on each side
const MIN_HEIGHT = 180
const DEFAULT_HEIGHT = 430
const EDGE_MARGIN = 2
const BLUR_DEBOUNCE_MS = 280
const IDLE_REAP_MS = 35_000

type AnchorEdge = 'bottom' | 'top' | 'left' | 'right'

interface AnchorState {
  edge: AnchorEdge
  centerX: number
  anchorY: number
  workArea: Rectangle
}

export class TrayWindowManager {
  private win: BrowserWindow | null = null
  private lastBlurHideAt = 0
  private ignoreBlurUntil = 0
  private anchor: AnchorState | null = null
  private currentHeight = DEFAULT_HEIGHT
  private loaded = false
  private pendingShow = false
  private disposed = false
  private idleReapTimer: NodeJS.Timeout | null = null
  private revealFallbackTimer: NodeJS.Timeout | null = null

  constructor(
    private readonly preloadPath: string,
    private readonly rendererUrl: string | undefined,
    private readonly rendererHtmlPath: string
  ) {}

  private clearReapTimer(): void {
    if (this.idleReapTimer) {
      clearTimeout(this.idleReapTimer)
      this.idleReapTimer = null
    }
  }

  private clearRevealFallback(): void {
    if (this.revealFallbackTimer) {
      clearTimeout(this.revealFallbackTimer)
      this.revealFallbackTimer = null
    }
  }

  private scheduleReap(): void {
    this.clearReapTimer()
    this.idleReapTimer = setTimeout(() => {
      this.idleReapTimer = null
      this.reap()
    }, IDLE_REAP_MS)
  }

  private reap(): void {
    const win = this.getWindow()
    if (!win || win.isVisible()) return
    this.pendingShow = false
    this.loaded = false
    win.removeAllListeners('close')
    win.removeAllListeners('blur')
    win.removeAllListeners('hide')
    win.destroy()
    this.win = null
  }

  public create(): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) return this.win

    this.clearReapTimer()
    this.loaded = false
    const win = new BrowserWindow({
      width: TRAY_POPUP_WIDTH,
      height: this.currentHeight,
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
      show: false,
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
        backgroundThrottling: true
      }
    })

    hardenWindow(win, {
      rendererUrl: this.rendererUrl,
      rendererHtmlPath: this.rendererHtmlPath
    })

    win.setAlwaysOnTop(true, 'pop-up-menu')

    win.webContents.once('did-finish-load', () => {
      this.loaded = true
      if (win.isDestroyed()) return
      if (this.pendingShow) {
        // Wait briefly for React.lazy(TrayPopupApp) to mount & send first tray:resize, with fallback
        this.clearRevealFallback()
        this.revealFallbackTimer = setTimeout(() => {
          this.revealFallbackTimer = null
          if (!this.disposed && this.pendingShow && !win.isDestroyed()) {
            this.pendingShow = false
            this.reveal(win)
          }
        }, 220)
      } else if (!win.isVisible()) {
        this.scheduleReap()
      }
    })

    win.on('blur', () => {
      if (Date.now() < this.ignoreBlurUntil) return
      if (win.isVisible()) {
        this.lastBlurHideAt = Date.now()
        win.hide()
      }
    })

    // Pre-reset to main view on hide and schedule idle reap to free tray Renderer RAM (~90 MB)
    win.on('hide', () => {
      if (!win.isDestroyed()) {
        win.webContents.send('tray:opened', { resetToMain: true, skipSync: true })
        this.scheduleReap()
      }
    })

    // Prevent Alt+F4 or accidental close from destroying pre-warmed tray window (unless shutting down)
    win.on('close', (e) => {
      if (!this.disposed && !win.isDestroyed()) {
        e.preventDefault()
        win.hide()
      }
    })

    if (this.rendererUrl) {
      void win.loadURL(`${this.rendererUrl}#tray`)
    } else {
      void win.loadFile(this.rendererHtmlPath, { hash: 'tray' })
    }

    this.win = win
    return win
  }

  public getWindow(): BrowserWindow | null {
    return this.win && !this.win.isDestroyed() ? this.win : null
  }

  public isVisible(): boolean {
    const win = this.getWindow()
    return Boolean(win && win.isVisible())
  }

  public toggle(tray: Tray): void {
    if (this.disposed) return
    this.clearReapTimer()
    const existing = this.getWindow()

    if (existing?.isVisible()) {
      this.pendingShow = false
      existing.hide()
      return
    }

    // Prevent Windows race: right-clicking tray icon triggers blur->hide() right before right-click
    if (Date.now() - this.lastBlurHideAt < BLUR_DEBOUNCE_MS) {
      if (existing) this.scheduleReap()
      return
    }

    const win = existing ?? this.create()
    this.anchor = this.computeAnchor(tray)
    this.applyBounds(this.currentHeight)

    if (!this.loaded) {
      this.pendingShow = true
      return
    }

    this.reveal(win)
  }

  private reveal(win: BrowserWindow): void {
    if (this.disposed || win.isDestroyed()) return
    this.clearReapTimer()
    this.ignoreBlurUntil = Date.now() + 220
    win.setAlwaysOnTop(true, 'pop-up-menu')
    win.webContents.send('tray:opened', { resetToMain: true })
    win.show()
    win.moveTop()
    win.focus()
  }

  public hide(): void {
    this.clearRevealFallback()
    this.pendingShow = false
    const win = this.getWindow()
    if (win?.isVisible()) {
      win.hide()
    } else if (win) {
      this.scheduleReap()
    }
  }

  /**
   * Dynamic height adjustment driven by React ResizeObserver.
   * For bottom taskbar, anchorY stays locked near the taskbar so the popup grows upward cleanly.
   */
  public resize(rawHeight: number): void {
    if (this.disposed) return
    if (typeof rawHeight !== 'number' || !Number.isFinite(rawHeight)) return
    const win = this.getWindow()
    if (!win) return

    const nextH = Math.max(MIN_HEIGHT, Math.ceil(rawHeight))
    const heightChanged = Math.abs(nextH - this.currentHeight) >= 2
    if (heightChanged) {
      this.currentHeight = nextH
    }

    if (this.pendingShow && this.loaded) {
      this.clearRevealFallback()
      this.pendingShow = false
      if (this.anchor) this.applyBounds(this.currentHeight)
      this.reveal(win)
      return
    }

    if (heightChanged && this.anchor && win.isVisible()) {
      this.applyBounds(nextH)
    }
  }

  public destroy(): void {
    this.disposed = true
    this.clearReapTimer()
    this.clearRevealFallback()
    this.pendingShow = false
    this.loaded = false
    if (this.win && !this.win.isDestroyed()) {
      this.win.removeAllListeners('close')
      this.win.removeAllListeners('blur')
      this.win.removeAllListeners('hide')
      this.win.destroy()
    }
    this.win = null
  }

  private computeAnchor(tray: Tray): AnchorState {
    const tb = tray.getBounds()
    const cursor = screen.getCursorScreenPoint()
    // On Windows 11 overflow flyout (^), tray.getBounds() often returns 0x0 at (0,0)
    const trayValid = tb.width > 0 && tb.height > 0 && !(tb.x === 0 && tb.y === 0)
    const refPoint = trayValid
      ? { x: Math.round(tb.x + tb.width / 2), y: Math.round(tb.y + tb.height / 2) }
      : cursor

    const display = screen.getDisplayNearestPoint(refPoint)
    const { bounds, workArea } = display

    let edge: AnchorEdge = 'bottom'
    if (workArea.y > bounds.y) edge = 'top'
    else if (workArea.x > bounds.x) edge = 'left'
    else if (workArea.x + workArea.width < bounds.x + bounds.width) edge = 'right'

    const inOverflow = !trayValid && edge === 'bottom' && cursor.y < workArea.y + workArea.height - 24
    const anchorY =
      edge === 'top'
        ? workArea.y + EDGE_MARGIN
        : edge === 'left' || edge === 'right'
          ? refPoint.y
          : inOverflow
            ? Math.min(cursor.y + 12, workArea.y + workArea.height - EDGE_MARGIN)
            : workArea.y + workArea.height - EDGE_MARGIN

    return { edge, centerX: refPoint.x, anchorY, workArea }
  }

  private applyBounds(targetHeight: number): void {
    const win = this.getWindow()
    const anchor = this.anchor
    if (!win || !anchor) return

    const { workArea, edge, centerX, anchorY } = anchor
    const maxH = Math.max(MIN_HEIGHT, workArea.height - EDGE_MARGIN * 2)
    const h = Math.min(targetHeight, maxH)

    let x: number
    let y: number

    if (edge === 'bottom') {
      x = centerX - Math.round(TRAY_POPUP_WIDTH / 2)
      y = anchorY - h
    } else if (edge === 'top') {
      x = centerX - Math.round(TRAY_POPUP_WIDTH / 2)
      y = anchorY
    } else if (edge === 'left') {
      x = workArea.x + EDGE_MARGIN
      y = anchorY - Math.round(h / 2)
    } else {
      x = workArea.x + workArea.width - TRAY_POPUP_WIDTH - EDGE_MARGIN
      y = anchorY - Math.round(h / 2)
    }

    x = Math.max(
      workArea.x + EDGE_MARGIN,
      Math.min(x, workArea.x + workArea.width - TRAY_POPUP_WIDTH - EDGE_MARGIN)
    )
    y = Math.max(
      workArea.y + EDGE_MARGIN,
      Math.min(y, workArea.y + workArea.height - h - EDGE_MARGIN)
    )

    const rx = Math.round(x)
    const ry = Math.round(y)
    const rh = Math.round(h)
    const cur = win.getBounds()
    if (cur.x === rx && cur.y === ry && cur.width === TRAY_POPUP_WIDTH && cur.height === rh) return

    const prevScale = screen.getDisplayMatching(cur).scaleFactor
    const nextScale = screen.getDisplayNearestPoint({ x: rx, y: ry }).scaleFactor

    // On Windows 10/11, setBounds can ignore height changes while resizable=false
    // and needs a second pass when moving between displays with different DPI scaleFactor
    win.setResizable(true)
    win.setBounds({ x: rx, y: ry, width: TRAY_POPUP_WIDTH, height: rh }, false)
    if (prevScale !== nextScale) {
      win.setBounds({ x: rx, y: ry, width: TRAY_POPUP_WIDTH, height: rh }, false)
    }
    win.setResizable(false)
  }
}
