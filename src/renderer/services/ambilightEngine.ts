/**
 * Imperative 16x16 Live Ambilight Engine.
 * Samples dominant vibrant color from an active <img> or <video> wallpaper,
 * applies EMA smoothing (alpha = 0.18), and updates CSS vars directly on :root
 * without triggering React re-renders.
 */

export function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '')
  if (clean.length !== 6) return [34, 211, 238]
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16)
  ]
}

let lastSyncedAccent: { r: number; g: number; b: number; at: number } | null = null
let lastAppliedHex: string | null = null
const ACCENT_SYNC_INTERVAL_MS = 1000
const ACCENT_SYNC_DELTA_THRESHOLD = 18

export function applyAccentVars(
  r: number,
  g: number,
  b: number,
  syncLiveToMain = false
): void {
  const rr = Math.max(0, Math.min(255, Math.round(r)))
  const gg = Math.max(0, Math.min(255, Math.round(g)))
  const bb = Math.max(0, Math.min(255, Math.round(b)))
  const hex =
    '#' + [rr, gg, bb].map((x) => x.toString(16).padStart(2, '0')).join('')
  const rgb = `${rr}, ${gg}, ${bb}`
  if (lastAppliedHex !== hex) {
    lastAppliedHex = hex
    const root = document.documentElement.style
    root.setProperty('--acc', hex)
    root.setProperty('--acc-rgb', rgb)
  }

  if (!syncLiveToMain) return

  const now = Date.now()
  const delta = lastSyncedAccent
    ? Math.abs(rr - lastSyncedAccent.r) +
      Math.abs(gg - lastSyncedAccent.g) +
      Math.abs(bb - lastSyncedAccent.b)
    : Infinity
  const shouldSync =
    !lastSyncedAccent ||
    (delta >= ACCENT_SYNC_DELTA_THRESHOLD && now - lastSyncedAccent.at >= ACCENT_SYNC_INTERVAL_MS)

  if (shouldSync) {
    lastSyncedAccent = { r: rr, g: gg, b: bb, at: now }
    try {
      window.wdsk?.theme?.syncLiveAccent(hex, rgb)
    } catch {
      // ignore if preload bridge unavailable (e.g. unit tests)
    }
  }
}

export class AmbilightEngine {
  private canvas: HTMLCanvasElement
  private ctx: CanvasRenderingContext2D | null
  private timer: number | null = null
  private smoothR = 34
  private smoothG = 211
  private smoothB = 238

  constructor() {
    this.canvas = document.createElement('canvas')
    this.canvas.width = 16
    this.canvas.height = 16
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true })
  }

  start(
    getSource: () => HTMLImageElement | HTMLVideoElement | null,
    intervalMs: number,
    alpha: number,
    isAnimated = true
  ): void {
    this.stop()
    const sampleOnce = (effectiveAlpha: number): boolean => {
      if (document.hidden) return false
      if (isAnimated && typeof document.hasFocus === 'function' && !document.hasFocus()) {
        return false
      }
      const src = getSource()
      if (!src || !this.ctx) return false
      if (src instanceof HTMLVideoElement && src.readyState < 2) return false
      if (src instanceof HTMLImageElement && (!src.complete || src.naturalWidth === 0)) return false

      try {
        this.ctx.drawImage(src, 0, 0, 16, 16)
        const data = this.ctx.getImageData(0, 0, 16, 16).data
        let bestR = this.smoothR
        let bestG = this.smoothG
        let bestB = this.smoothB
        let bestScore = -1

        for (let i = 0; i < data.length; i += 4) {
          const r = data[i]
          const g = data[i + 1]
          const b = data[i + 2]
          const max = Math.max(r, g, b)
          const min = Math.min(r, g, b)
          const sat = max === 0 ? 0 : (max - min) / max
          const val = max / 255
          if (sat < 0.22 || val < 0.2 || val > 0.96) continue
          const score = sat * 2.2 - Math.abs(val - 0.62)
          if (score > bestScore) {
            bestScore = score
            bestR = r
            bestG = g
            bestB = b
          }
        }

        if (bestScore > 0) {
          // Boost slightly for clean dark-UI neon readability
          const peak = Math.max(bestR, bestG, bestB, 145)
          const boost = 235 / peak
          const targetR = Math.min(255, bestR * boost)
          const targetG = Math.min(255, bestG * boost)
          const targetB = Math.min(255, bestB * boost)

          this.smoothR += (targetR - this.smoothR) * effectiveAlpha
          this.smoothG += (targetG - this.smoothG) * effectiveAlpha
          this.smoothB += (targetB - this.smoothB) * effectiveAlpha
          applyAccentVars(this.smoothR, this.smoothG, this.smoothB, true)
        }
        return true
      } catch {
        // Ignore cross-origin or transient decode errors
        return false
      }
    }

    if (!isAnimated) {
      // Static image: sample once immediately (no continuous GPU->CPU readback interval)
      if (!sampleOnce(1)) {
        let attempts = 0
        this.timer = window.setInterval(() => {
          attempts += 1
          if (sampleOnce(1) || attempts >= 10) {
            this.stop()
          }
        }, 250)
      }
      return
    }

    sampleOnce(alpha)
    this.timer = window.setInterval(() => {
      sampleOnce(alpha)
    }, Math.max(350, intervalMs))
  }

  stop(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer)
      this.timer = null
    }
  }
}

export const ambilightEngine = new AmbilightEngine()
