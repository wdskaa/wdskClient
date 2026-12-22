import type { CursorColorMode, CursorEffectsConfig, CursorEffectType } from '../../shared/types/config'

interface Particle {
  active: boolean
  x: number
  y: number
  vx: number
  vy: number
  age: number
  maxAge: number
  size: number
  rot: number
  vRot: number
  seed: number
  colorT: number
}

interface RibbonPoint {
  active: boolean
  x: number
  y: number
  age: number
  colorT: number
}

interface BurstRing {
  active: boolean
  x: number
  y: number
  radius: number
  maxRadius: number
  age: number
  maxAge: number
  colorT: number
}

interface FieldNode {
  bx: number
  by: number
  ox: number
  oy: number
  vx: number
  vy: number
  seed: number
  angle: number
}

const MAX_PARTICLES = 180
const MAX_RIBBON = 36
const MAX_BURSTS = 8
const MAX_CONSTELLATION_NEAR = 18
const DPR_CAP = 1.25
const LARGE_VIEWPORT_PIXELS = 1_500_000
const TARGET_FRAME_INTERVAL_MS = 1000 / 60 // Cap canvas updates at 60 FPS on 144-425Hz displays
const IDLE_VRAM_RELEASE_MS = 4000

const ANTIGRAVITY_STOPS: ReadonlyArray<readonly [number, number, number]> = [
  [244, 63, 94], // coral red
  [249, 115, 22], // warm amber-orange
  [168, 85, 247], // vivid violet
  [59, 130, 246], // electric blue
  [56, 189, 248] // sky cyan
]

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v
}

export function lerpAngle(a: number, b: number, t: number): number {
  let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI
  if (diff < -Math.PI) diff += Math.PI * 2
  return a + diff * t
}

const VALID_EFFECTS: ReadonlySet<CursorEffectType> = new Set([
  'antigravity',
  'orb-follow',
  'particles-trail',
  'ribbon',
  'constellation',
  'gravity-grid',
  'hearts',
  'sparkles'
])
const VALID_COLORS: ReadonlySet<CursorColorMode> = new Set(['accent', 'antigravity', 'rainbow'])

function normalizeCursorConfig(cfg: CursorEffectsConfig): CursorEffectsConfig {
  return {
    enabled: Boolean(cfg.enabled),
    effect: VALID_EFFECTS.has(cfg.effect) ? cfg.effect : 'antigravity',
    colorMode: VALID_COLORS.has(cfg.colorMode) ? cfg.colorMode : 'antigravity',
    layer: cfg.layer === 'behind-ui' ? 'behind-ui' : 'over-ui',
    intensity: Number.isFinite(cfg.intensity) ? clamp(cfg.intensity, 20, 100) : 65,
    radius: Number.isFinite(cfg.radius) ? clamp(cfg.radius, 80, 360) : 200,
    speed: Number.isFinite(cfg.speed) ? clamp(cfg.speed, 0.3, 2.5) : 1.0,
    size: Number.isFinite(cfg.size) ? clamp(cfg.size, 0.5, 2.0) : 1.0,
    clickBurst: Boolean(cfg.clickBurst)
  }
}

function hash2D(ix: number, iy: number): number {
  const n = Math.sin(ix * 127.1 + iy * 311.7) * 43758.5453123
  return n - Math.floor(n)
}

export function sampleAntigravityRgb(t: number, out: [number, number, number]): void {
  const ct = clamp(t, 0, 1) * (ANTIGRAVITY_STOPS.length - 1)
  const i0 = Math.floor(ct)
  const i1 = Math.min(ANTIGRAVITY_STOPS.length - 1, i0 + 1)
  const f = ct - i0
  const a = ANTIGRAVITY_STOPS[i0]
  const b = ANTIGRAVITY_STOPS[i1]
  out[0] = Math.round(a[0] + (b[0] - a[0]) * f)
  out[1] = Math.round(a[1] + (b[1] - a[1]) * f)
  out[2] = Math.round(a[2] + (b[2] - a[2]) * f)
}

export function hslToRgbInto(
  hDeg: number,
  s: number,
  l: number,
  out: [number, number, number]
): void {
  const h = ((hDeg % 360) + 360) % 360
  const c = (1 - Math.abs(2 * l - 1)) * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = l - c / 2
  let r = 0
  let g = 0
  let b = 0
  if (h < 60) {
    r = c
    g = x
  } else if (h < 120) {
    r = x
    g = c
  } else if (h < 180) {
    g = c
    b = x
  } else if (h < 240) {
    g = x
    b = c
  } else if (h < 300) {
    r = x
    b = c
  } else {
    r = c
    b = x
  }
  out[0] = Math.round((r + m) * 255)
  out[1] = Math.round((g + m) * 255)
  out[2] = Math.round((b + m) * 255)
}

function createHeartPath(): Path2D | null {
  if (typeof Path2D === 'undefined') return null
  const p = new Path2D()
  p.moveTo(0, -0.32)
  p.bezierCurveTo(-0.1, -0.95, -1.0, -0.95, -1.0, -0.18)
  p.bezierCurveTo(-1.0, 0.36, -0.35, 0.72, 0, 1.04)
  p.bezierCurveTo(0.35, 0.72, 1.0, 0.36, 1.0, -0.18)
  p.bezierCurveTo(1.0, -0.95, 0.1, -0.95, 0, -0.32)
  p.closePath()
  return p
}

function createSparklePath(): Path2D | null {
  if (typeof Path2D === 'undefined') return null
  const p = new Path2D()
  p.moveTo(0, -1)
  p.quadraticCurveTo(0.15, -0.15, 1, 0)
  p.quadraticCurveTo(0.15, 0.15, 0, 1)
  p.quadraticCurveTo(-0.15, 0.15, -1, 0)
  p.quadraticCurveTo(-0.15, -0.15, 0, -1)
  p.closePath()
  return p
}

export class CursorEffectsEngine {
  private canvas: HTMLCanvasElement
  private ctx: CanvasRenderingContext2D | null
  private config: CursorEffectsConfig

  private width = 0
  private height = 0
  private dpr = 1
  private suspended = false
  private destroyed = false
  private rafId: number | null = null
  private lastFrameAt = 0
  private lastRenderAt = 0
  private idleReleaseTimer: number | null = null

  // Pointer tracking
  private mx = -9999
  private my = -9999
  private prevSpawnX = -9999
  private prevSpawnY = -9999
  private mouseVx = 0
  private mouseVy = 0
  private pointerInside = false
  private lastMoveAt = 0
  private presence = 0 // smooth 0..1 fade in/out for spatial fields & orb

  // Orb-follow spring state
  private orbGlowX = -9999
  private orbGlowY = -9999
  private orbRingX = -9999
  private orbRingY = -9999
  private orbVelX = 0
  private orbVelY = 0

  // Accent color cache (refreshed <= 4x/sec to follow Live Ambilight with zero thrashing)
  private accentRgb: [number, number, number] = [124, 92, 255]
  private dprCap = DPR_CAP
  private slowFrameStreak = 0
  private lastAccentReadAt = 0
  private tmpRgb: [number, number, number] = [124, 92, 255]

  // Pre-allocated zero-GC pools
  private readonly particles: Particle[] = []
  private particleCursor = 0
  private readonly ribbon: RibbonPoint[] = []
  private ribbonHead = 0
  private readonly bursts: BurstRing[] = []
  private burstCursor = 0
  private fieldNodes: FieldNode[] = []
  private readonly nearIndices: number[] = new Array<number>(MAX_CONSTELLATION_NEAR).fill(0)
  private lastFieldEffect: CursorEffectType | null = null
  private lastFieldStep = 0

  private readonly heartPath: Path2D | null
  private readonly sparklePath: Path2D | null

  constructor(
    canvas: HTMLCanvasElement,
    initialConfig: CursorEffectsConfig,
    initialSuspended = false
  ) {
    this.canvas = canvas
    this.ctx = canvas.getContext('2d', { alpha: true })
    this.config = normalizeCursorConfig(initialConfig)
    this.suspended = initialSuspended
    this.heartPath = createHeartPath()
    this.sparklePath = createSparklePath()

    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.particles.push({
        active: false,
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        age: 0,
        maxAge: 1,
        size: 3,
        rot: 0,
        vRot: 0,
        seed: 0,
        colorT: 0
      })
    }
    for (let i = 0; i < MAX_RIBBON; i++) {
      this.ribbon.push({ active: false, x: 0, y: 0, age: 1, colorT: 0 })
    }
    for (let i = 0; i < MAX_BURSTS; i++) {
      this.bursts.push({
        active: false,
        x: 0,
        y: 0,
        radius: 0,
        maxRadius: 120,
        age: 0,
        maxAge: 0.45,
        colorT: 0
      })
    }

    if (this.suspended) {
      this.canvas.width = 0
      this.canvas.height = 0
    } else {
      this.syncCanvasSize()
      this.refreshAccentRgb(performance.now())
    }
  }

  public updateConfig(nextRaw: CursorEffectsConfig): void {
    const next = normalizeCursorConfig(nextRaw)
    const prevEffect = this.config.effect
    const prevIntensity = this.config.intensity
    this.config = next

    if (prevEffect !== next.effect) {
      this.resetTransientState()
      this.clearCanvas()
      this.rebuildFieldIfNeeded(true)
      if (this.pointerInside && this.mx > -1000) {
        this.orbGlowX = this.mx
        this.orbGlowY = this.my
        this.orbRingX = this.mx
        this.orbRingY = this.my
        this.lastMoveAt = performance.now()
        this.wake()
      }
    } else if (
      (next.effect === 'antigravity' || next.effect === 'constellation') &&
      Math.abs(prevIntensity - next.intensity) >= 8
    ) {
      this.rebuildFieldIfNeeded(true)
      if (this.pointerInside) {
        this.lastMoveAt = performance.now()
        this.wake()
      }
    } else if (this.pointerInside) {
      this.lastMoveAt = performance.now()
      this.wake()
    }
  }

  public syncCanvasSize(): void {
    if (this.destroyed || this.suspended) return
    const rect = this.canvas.getBoundingClientRect()
    const w = Math.max(1, Math.round(rect.width || window.innerWidth))
    const h = Math.max(1, Math.round(rect.height || window.innerHeight))
    const effectiveCap = w * h >= LARGE_VIEWPORT_PIXELS ? 1 : this.dprCap
    const dpr = Math.min(window.devicePixelRatio || 1, effectiveCap)

    if (w !== this.width || h !== this.height || dpr !== this.dpr || this.canvas.width === 0) {
      this.width = w
      this.height = h
      this.dpr = dpr
      this.canvas.width = Math.round(w * dpr)
      this.canvas.height = Math.round(h * dpr)
      if (this.ctx) {
        this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      }
      this.rebuildFieldIfNeeded(true)
    }
  }

  public setSuspended(suspended: boolean): void {
    if (this.destroyed) return
    this.suspended = suspended
    if (suspended) {
      this.stopLoop()
      this.pointerInside = false
      this.presence = 0
      this.resetTransientState()
      // Zero canvas backing store so Chromium immediately releases GPU VRAM while in tray
      this.canvas.width = 0
      this.canvas.height = 0
    } else {
      this.syncCanvasSize()
    }
  }

  public onPointerMove(x: number, y: number): void {
    if (this.destroyed || this.suspended) return
    const now = performance.now()

    if (!this.pointerInside || this.mx < -1000) {
      this.mx = x
      this.my = y
      this.prevSpawnX = x
      this.prevSpawnY = y
      this.orbGlowX = x
      this.orbGlowY = y
      this.orbRingX = x
      this.orbRingY = y
      this.mouseVx = 0
      this.mouseVy = 0
    } else {
      const dx = x - this.mx
      const dy = y - this.my
      this.mouseVx = this.mouseVx * 0.55 + dx * 0.45
      this.mouseVy = this.mouseVy * 0.55 + dy * 0.45
      this.mx = x
      this.my = y
    }

    this.pointerInside = true
    this.lastMoveAt = now

    const dist = Math.hypot(x - this.prevSpawnX, y - this.prevSpawnY)
    const eff = this.config.effect

    if (eff === 'ribbon') {
      if (dist >= 3) {
        this.pushRibbonPoint(x, y, now)
        this.prevSpawnX = x
        this.prevSpawnY = y
      }
    } else if (eff === 'particles-trail' || eff === 'hearts' || eff === 'sparkles') {
      const minStep = eff === 'hearts' ? 16 : eff === 'sparkles' ? 12 : 7
      if (dist >= minStep) {
        const density = this.config.intensity / 100
        const count =
          eff === 'particles-trail'
            ? Math.max(1, Math.round(1 + density * 2.2))
            : Math.max(1, Math.round(0.6 + density * 1.4))
        for (let i = 0; i < count; i++) {
          const frac = count > 1 ? i / count : 0
          const sx = this.prevSpawnX + (x - this.prevSpawnX) * frac
          const sy = this.prevSpawnY + (y - this.prevSpawnY) * frac
          this.spawnParticle(sx, sy, eff, false)
        }
        this.prevSpawnX = x
        this.prevSpawnY = y
      }
    }

    this.wake()
  }

  public onPointerDown(x: number, y: number): void {
    if (this.destroyed || this.suspended) return
    this.mx = x
    this.my = y
    this.pointerInside = true
    this.lastMoveAt = performance.now()

    if (!this.config.clickBurst) {
      this.wake()
      return
    }

    const eff = this.config.effect
    const colorT = this.width > 0 ? clamp(x / this.width, 0, 1) : 0.5

    // Spawn expanding shockwave ring (used physically by antigravity/grid and visually by orb/ribbon/constellation)
    this.spawnBurstRing(x, y, colorT)

    if (eff === 'particles-trail' || eff === 'hearts' || eff === 'sparkles') {
      const burstCount = eff === 'hearts' ? 8 : Math.round(8 + (this.config.intensity / 100) * 8)
      for (let i = 0; i < burstCount; i++) {
        this.spawnParticle(x, y, eff, true, (i / burstCount) * Math.PI * 2)
      }
    }

    this.wake()
  }

  public onPointerLeave(): void {
    if (this.destroyed) return
    this.pointerInside = false
    this.mouseVx = 0
    this.mouseVy = 0
    if (this.presence > 0.01) {
      this.wake()
    } else if (this.rafId === null) {
      this.scheduleIdleVramRelease()
    }
  }

  public destroy(): void {
    this.destroyed = true
    this.stopLoop()
    this.resetTransientState()
    this.fieldNodes = []
    this.canvas.width = 0
    this.canvas.height = 0
  }

  private resetTransientState(): void {
    for (let i = 0; i < MAX_PARTICLES; i++) this.particles[i].active = false
    for (let i = 0; i < MAX_RIBBON; i++) this.ribbon[i].active = false
    for (let i = 0; i < MAX_BURSTS; i++) this.bursts[i].active = false
    for (let i = 0; i < this.fieldNodes.length; i++) {
      this.fieldNodes[i].ox = 0
      this.fieldNodes[i].oy = 0
    }
  }

  private clearCanvas(): void {
    if (!this.ctx || this.canvas.width === 0 || this.canvas.height === 0) return
    this.ctx.clearRect(0, 0, this.width, this.height)
  }

  private rebuildFieldIfNeeded(force: boolean): void {
    const eff = this.config.effect
    if (eff !== 'antigravity' && eff !== 'gravity-grid' && eff !== 'constellation') {
      if (this.fieldNodes.length > 0) this.fieldNodes = []
      this.lastFieldEffect = eff
      return
    }
    if (this.width < 10 || this.height < 10) return

    const step =
      eff === 'antigravity'
        ? Math.round(42 - (this.config.intensity / 100) * 10)
        : eff === 'gravity-grid'
          ? 36
          : Math.round(40 + (this.config.intensity / 100) * 32) // constellation node count

    if (!force && this.lastFieldEffect === eff && this.lastFieldStep === step && this.fieldNodes.length > 0) {
      return
    }

    this.lastFieldEffect = eff
    this.lastFieldStep = step
    const nodes: FieldNode[] = []

    if (eff === 'constellation') {
      const count = clamp(step, 34, 72)
      for (let i = 0; i < count; i++) {
        const rx = hash2D(i + 1, 13.7)
        const ry = hash2D(i + 1, 79.3)
        const ang = hash2D(i + 1, 41.1) * Math.PI * 2
        const spd = 12 + hash2D(i + 1, 97.9) * 18
        nodes.push({
          bx: rx * this.width,
          by: ry * this.height,
          ox: 0,
          oy: 0,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd,
          seed: hash2D(i + 1, 151.3),
          angle: ang
        })
      }
    } else {
      const cols = Math.ceil(this.width / step) + 1
      const rows = Math.ceil(this.height / step) + 1
      const jitterAmt = eff === 'antigravity' ? step * 0.36 : 0

      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const jx = jitterAmt > 0 ? (hash2D(c, r) - 0.5) * 2 * jitterAmt : 0
          const jy = jitterAmt > 0 ? (hash2D(c + 53, r + 97) - 0.5) * 2 * jitterAmt : 0
          nodes.push({
            bx: c * step + step * 0.5 + jx,
            by: r * step + step * 0.5 + jy,
            ox: 0,
            oy: 0,
            vx: 0,
            vy: 0,
            seed: hash2D(c + 19, r + 31),
            angle: hash2D(c + 7, r + 11) * Math.PI * 2
          })
        }
      }
    }

    this.fieldNodes = nodes
  }

  private spawnParticle(
    x: number,
    y: number,
    eff: CursorEffectType,
    isBurst: boolean,
    burstAngle?: number
  ): void {
    const p = this.particles[this.particleCursor]
    this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES

    const spd = this.config.speed
    const spreadScale = clamp(this.config.radius / 200, 0.5, 1.8)
    const ang = burstAngle ?? Math.random() * Math.PI * 2
    const mag = isBurst
      ? (65 + Math.random() * 115) * spd * spreadScale
      : (12 + Math.random() * 44) * spd * spreadScale

    p.active = true
    p.x = x + (Math.random() - 0.5) * 8 * spreadScale
    p.y = y + (Math.random() - 0.5) * 8 * spreadScale
    p.vx = Math.cos(ang) * mag + (isBurst ? 0 : this.mouseVx * 1.4)
    p.vy =
      eff === 'hearts'
        ? Math.sin(ang) * (isBurst ? mag * 0.8 : mag * 0.35) - (38 + Math.random() * 45) * spd
        : Math.sin(ang) * mag + (isBurst ? 0 : this.mouseVy * 1.4)
    p.age = 0
    p.maxAge =
      eff === 'hearts'
        ? (0.85 + Math.random() * 0.55) / clamp(spd, 0.45, 2.2)
        : eff === 'sparkles'
          ? (0.55 + Math.random() * 0.45) / clamp(spd, 0.45, 2.2)
          : (0.5 + Math.random() * 0.4) / clamp(spd, 0.45, 2.2)
    p.size =
      eff === 'hearts'
        ? (5.5 + Math.random() * 4.5) * this.config.size
        : eff === 'sparkles'
          ? (5.0 + Math.random() * 5.0) * this.config.size
          : (2.2 + Math.random() * 3.0) * this.config.size
    p.rot = (Math.random() - 0.5) * (eff === 'hearts' ? 0.6 : Math.PI * 2)
    p.vRot = (Math.random() - 0.5) * (eff === 'sparkles' ? 4.5 : 1.6) * spd
    p.seed = Math.random() * 10
    p.colorT = this.width > 0 ? clamp(x / this.width + (Math.random() - 0.5) * 0.16, 0, 1) : Math.random()
  }

  private pushRibbonPoint(x: number, y: number, now: number): void {
    const pt = this.ribbon[this.ribbonHead]
    this.ribbonHead = (this.ribbonHead + 1) % MAX_RIBBON
    pt.active = true
    pt.x = x
    pt.y = y
    pt.age = 0
    pt.colorT = (now * 0.00025 + (this.width > 0 ? x / this.width : 0.5)) % 1
  }

  private spawnBurstRing(x: number, y: number, colorT: number): void {
    const b = this.bursts[this.burstCursor]
    this.burstCursor = (this.burstCursor + 1) % MAX_BURSTS
    b.active = true
    b.x = x
    b.y = y
    b.radius = 6
    b.maxRadius = Math.max(70, this.config.radius * 0.85)
    b.age = 0
    b.maxAge = clamp(0.46 / Math.max(0.4, this.config.speed * 0.85), 0.2, 0.9)
    b.colorT = colorT
  }

  private refreshAccentRgb(now: number): void {
    if (now - this.lastAccentReadAt < 250) return
    this.lastAccentReadAt = now
    const raw =
      document.documentElement.style.getPropertyValue('--acc-rgb').trim() ||
      getComputedStyle(document.documentElement).getPropertyValue('--acc-rgb').trim()
    if (!raw) return
    const parts = raw.split(',')
    if (parts.length === 3) {
      const r = Number(parts[0])
      const g = Number(parts[1])
      const b = Number(parts[2])
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        this.accentRgb[0] = clamp(Math.round(r), 0, 255)
        this.accentRgb[1] = clamp(Math.round(g), 0, 255)
        this.accentRgb[2] = clamp(Math.round(b), 0, 255)
      }
    }
  }

  private resolveRgb(colorMode: CursorColorMode, t: number, timeSec: number): [number, number, number] {
    if (colorMode === 'antigravity') {
      sampleAntigravityRgb(t, this.tmpRgb)
      return this.tmpRgb
    }
    if (colorMode === 'rainbow') {
      hslToRgbInto(timeSec * 52 + t * 360, 0.92, 0.65, this.tmpRgb)
      return this.tmpRgb
    }
    // 'accent' mode: synced with --acc-rgb (Live Ambilight) with subtle tonal depth
    const shift = (t - 0.5) * 28
    this.tmpRgb[0] = clamp(Math.round(this.accentRgb[0] + shift), 0, 255)
    this.tmpRgb[1] = clamp(Math.round(this.accentRgb[1] + shift * 0.6), 0, 255)
    this.tmpRgb[2] = clamp(Math.round(this.accentRgb[2] - shift * 0.4), 0, 255)
    return this.tmpRgb
  }

  private cancelIdleVramRelease(): void {
    if (this.idleReleaseTimer !== null) {
      window.clearTimeout(this.idleReleaseTimer)
      this.idleReleaseTimer = null
    }
  }

  private scheduleIdleVramRelease(): void {
    this.cancelIdleVramRelease()
    this.idleReleaseTimer = window.setTimeout(() => {
      this.idleReleaseTimer = null
      if (this.destroyed || this.suspended || this.rafId !== null || this.pointerInside) return
      // Release full-screen GPU backing store when pointer is outside & canvas is blank
      this.canvas.width = 0
      this.canvas.height = 0
    }, IDLE_VRAM_RELEASE_MS)
  }

  private wake(): void {
    if (this.destroyed || this.suspended) return
    this.cancelIdleVramRelease()
    if (this.rafId !== null) return
    if (this.canvas.width === 0 || this.canvas.height === 0) {
      this.syncCanvasSize()
    }
    const now = performance.now()
    this.lastFrameAt = now
    this.lastRenderAt = 0
    this.rafId = window.requestAnimationFrame(this.tick)
  }

  private stopLoop(): void {
    this.cancelIdleVramRelease()
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId)
      this.rafId = null
    }
  }

  private readonly tick = (now: number): void => {
    this.rafId = null
    if (this.destroyed || this.suspended || !this.ctx) return

    // Cap to ~60 FPS so 240-425Hz monitors do not multiply Canvas CPU/GPU cost by 4-7x
    if (this.lastRenderAt > 0 && now - this.lastRenderAt < TARGET_FRAME_INTERVAL_MS - 1.2) {
      this.rafId = window.requestAnimationFrame(this.tick)
      return
    }
    this.lastRenderAt = now

    const rawDelta = now - this.lastFrameAt
    // Auto-adapt DPR to 1.0 on low-end GPUs (e.g. GT 440) if frames consistently take >38ms
    if (this.dprCap > 1 && rawDelta > 38 && rawDelta < 250) {
      this.slowFrameStreak += 1
      if (this.slowFrameStreak >= 12) {
        this.dprCap = 1
        this.slowFrameStreak = 0
        this.syncCanvasSize()
      }
    } else if (rawDelta <= 24) {
      this.slowFrameStreak = 0
    }
    const dtMs = clamp(rawDelta, 1, 32)
    this.lastFrameAt = now
    const dt = dtMs / 1000
    const timeSec = now * 0.001

    this.refreshAccentRgb(now)
    this.ctx.clearRect(0, 0, this.width, this.height)

    // Decay pointer velocity smoothly
    this.mouseVx *= Math.pow(0.84, dt * 60)
    this.mouseVy *= Math.pow(0.84, dt * 60)

    // Update burst rings first so fields can react to them
    let activeBursts = 0
    for (let i = 0; i < MAX_BURSTS; i++) {
      const b = this.bursts[i]
      if (!b.active) continue
      b.age += dt
      if (b.age >= b.maxAge) {
        b.active = false
        continue
      }
      const prog = b.age / b.maxAge
      const easeOut = 1 - (1 - prog) * (1 - prog)
      b.radius = 6 + (b.maxRadius - 6) * easeOut
      activeBursts++
    }

    const eff = this.config.effect
    let keepAlive = activeBursts > 0

    if (eff === 'antigravity') {
      keepAlive = this.renderAntigravity(dt, timeSec) || keepAlive
    } else if (eff === 'orb-follow') {
      keepAlive = this.renderOrbFollow(dt, timeSec) || keepAlive
    } else if (eff === 'particles-trail' || eff === 'hearts' || eff === 'sparkles') {
      keepAlive = this.renderEmitterParticles(dt, timeSec, eff) || keepAlive
    } else if (eff === 'ribbon') {
      keepAlive = this.renderRibbon(dt, timeSec) || keepAlive
    } else if (eff === 'constellation') {
      keepAlive = this.renderConstellation(dt, timeSec, now) || keepAlive
    } else if (eff === 'gravity-grid') {
      keepAlive = this.renderGravityGrid(dt, timeSec) || keepAlive
    }

    if (activeBursts > 0) {
      this.renderBurstRings(timeSec)
    }

    if (keepAlive) {
      this.rafId = window.requestAnimationFrame(this.tick)
    } else if (!this.pointerInside) {
      this.scheduleIdleVramRelease()
    }
  }

  /* =========================================================================
   * Effect 1: Google Antigravity Interactive Dash/Particle Field
   * ========================================================================= */
  private renderAntigravity(dt: number, timeSec: number): boolean {
    const ctx = this.ctx!
    const targetPresence = this.pointerInside ? 1 : 0
    this.presence += (targetPresence - this.presence) * Math.min(1, dt * 7.5)

    const R = this.config.radius
    const RPad = R * 1.18
    const RPadSq = RPad * RPad
    const coreR = R * 0.25
    const intensityNorm = this.config.intensity / 100
    const spring = Math.min(0.42, 8.5 * this.config.speed * dt)
    const sizeScale = this.config.size
    const moveVel = Math.hypot(this.mouseVx, this.mouseVy)
    const swipeMix = clamp(moveVel / 22, 0, 0.55)
    const swipeAngle = moveVel > 0.4 ? Math.atan2(this.mouseVy, this.mouseVx) : 0

    let maxResidual = 0
    ctx.lineCap = 'round'

    for (let i = 0; i < this.fieldNodes.length; i++) {
      const n = this.fieldNodes[i]
      const dx = this.mx - n.bx
      const dy = this.my - n.by
      const distSq = dx * dx + dy * dy

      let tx = 0
      let ty = 0
      let ease = 0

      if (this.presence > 0.01 && distSq < RPadSq) {
        const dist = Math.sqrt(distSq)
        const norm = clamp(1 - dist / R, 0, 1)
        ease = norm * norm * (3 - 2 * norm) * this.presence

        if (dist > 0.001) {
          const invD = 1 / dist
          const ux = dx * invD
          const uy = dy * invD
          // Gentle orbital pull in outer halo, subtle clearing in inner core
          const force =
            dist > coreR
              ? ease * 15 * intensityNorm
              : -(1 - dist / coreR) * 11 * intensityNorm * this.presence
          tx = ux * force
          ty = uy * force
        }
      }

      // Physical click shockwave impulse
      for (let bi = 0; bi < MAX_BURSTS; bi++) {
        const b = this.bursts[bi]
        if (!b.active) continue
        const bdx = n.bx - b.x
        const bdy = n.by - b.y
        const bDist = Math.hypot(bdx, bdy)
        const waveDiff = Math.abs(bDist - b.radius)
        if (waveDiff < 38 && bDist > 0.01) {
          const push = (1 - waveDiff / 38) * (1 - b.age / b.maxAge) * 20 * intensityNorm
          tx += (bdx / bDist) * push
          ty += (bdy / bDist) * push
          ease = Math.max(ease, (1 - waveDiff / 38) * (1 - b.age / b.maxAge) * 0.85)
        }
      }

      if (ease < 0.004 && Math.abs(n.ox) < 0.08 && Math.abs(n.oy) < 0.08) {
        n.ox = 0
        n.oy = 0
        continue
      }

      n.ox += (tx - n.ox) * spring
      n.oy += (ty - n.oy) * spring
      const res = Math.abs(tx - n.ox) + Math.abs(ty - n.oy)
      if (res > maxResidual) maxResidual = res

      const drawAlpha = ease * (0.28 + 0.72 * intensityNorm)
      if (drawAlpha < 0.015) continue

      const px = n.bx + n.ox
      const py = n.by + n.oy

      // Orient dash toward cursor + gentle shortest-arc blend with mouse swipe vector (Antigravity feel)
      const toCursor = Math.atan2(this.my - py, this.mx - px)
      const wobble = Math.sin(timeSec * 2.2 * this.config.speed + n.seed * 6.28) * 0.12
      const angle = (swipeMix > 0.01 ? lerpAngle(toCursor, swipeAngle, swipeMix) : toCursor) + wobble

      const halfLen = (1.4 + ease * 6.2) * sizeScale
      const lw = (1.6 + ease * 1.9) * sizeScale
      const cosA = Math.cos(angle)
      const sinA = Math.sin(angle)

      // Horizontal gradient across cursor halo -> red/orange on left, purple center, blue/cyan on right
      const colorT = clamp((px - (this.mx - R)) / (2 * R) + (n.seed - 0.5) * 0.12, 0, 1)
      const rgb = this.resolveRgb(this.config.colorMode, colorT, timeSec)

      ctx.strokeStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${drawAlpha.toFixed(3)})`
      ctx.lineWidth = lw
      ctx.beginPath()
      ctx.moveTo(px - cosA * halfLen, py - sinA * halfLen)
      ctx.lineTo(px + cosA * halfLen, py + sinA * halfLen)
      ctx.stroke()
    }

    if (!this.pointerInside && this.presence < 0.005 && maxResidual < 0.1) {
      this.presence = 0
      this.clearCanvas()
      return false
    }

    // Auto-idle sleep when mouse stays still and springs have settled
    const idleMs = performance.now() - this.lastMoveAt
    if (this.pointerInside && idleMs > 550 && maxResidual < 0.1 && Math.abs(1 - this.presence) < 0.01) {
      return false
    }
    return true
  }

  /* =========================================================================
   * Effect 2: Orb Follow (Minimalist Magnetic Glow + Spring Ring)
   * ========================================================================= */
  private renderOrbFollow(dt: number, timeSec: number): boolean {
    const ctx = this.ctx!
    const targetPresence = this.pointerInside ? 1 : 0
    this.presence += (targetPresence - this.presence) * Math.min(1, dt * 8)

    const kGlow = Math.min(0.45, 6.5 * this.config.speed * dt)
    const kRing = Math.min(0.65, 14 * this.config.speed * dt)

    const prevRingX = this.orbRingX
    const prevRingY = this.orbRingY
    this.orbGlowX += (this.mx - this.orbGlowX) * kGlow
    this.orbGlowY += (this.my - this.orbGlowY) * kGlow
    this.orbRingX += (this.mx - this.orbRingX) * kRing
    this.orbRingY += (this.my - this.orbRingY) * kRing

    this.orbVelX = this.orbRingX - prevRingX
    this.orbVelY = this.orbRingY - prevRingY
    const speedMag = Math.hypot(this.orbVelX, this.orbVelY)

    const intensityNorm = this.config.intensity / 100
    const alpha = this.presence * (0.3 + 0.65 * intensityNorm)
    if (alpha > 0.01) {
      const colorT = this.width > 0 ? clamp(this.orbRingX / this.width, 0, 1) : 0.5
      const rgb = this.resolveRgb(this.config.colorMode, colorT, timeSec)
      const glowR = Math.max(36, this.config.radius * 0.48 * this.config.size)

      // Soft radial glow
      const grad = ctx.createRadialGradient(
        this.orbGlowX,
        this.orbGlowY,
        0,
        this.orbGlowX,
        this.orbGlowY,
        glowR
      )
      grad.addColorStop(0, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${(alpha * 0.32).toFixed(3)})`)
      grad.addColorStop(0.5, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${(alpha * 0.1).toFixed(3)})`)
      grad.addColorStop(1, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},0)`)
      ctx.fillStyle = grad
      ctx.beginPath()
      ctx.arc(this.orbGlowX, this.orbGlowY, glowR, 0, Math.PI * 2)
      ctx.fill()

      // Elastic spring ring stretched slightly along velocity vector
      const ringR = 15 * this.config.size
      const stretch = 1 + Math.min(0.32, speedMag * 0.016)
      const squash = 1 / Math.sqrt(stretch)
      const angle = speedMag > 0.4 ? Math.atan2(this.orbVelY, this.orbVelX) : 0

      ctx.save()
      ctx.translate(this.orbRingX, this.orbRingY)
      ctx.rotate(angle)
      ctx.scale(stretch, squash)

      // Outer halo stroke (no shadowBlur)
      ctx.strokeStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${(alpha * 0.25).toFixed(3)})`
      ctx.lineWidth = 4.5 * this.config.size
      ctx.beginPath()
      ctx.arc(0, 0, ringR, 0, Math.PI * 2)
      ctx.stroke()

      // Crisp inner ring
      ctx.strokeStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${(alpha * 0.88).toFixed(3)})`
      ctx.lineWidth = 1.6 * this.config.size
      ctx.beginPath()
      ctx.arc(0, 0, ringR, 0, Math.PI * 2)
      ctx.stroke()
      ctx.restore()
    }

    const residual =
      Math.hypot(this.mx - this.orbGlowX, this.my - this.orbGlowY) +
      Math.hypot(this.mx - this.orbRingX, this.my - this.orbRingY)

    if (!this.pointerInside && this.presence < 0.005) {
      this.presence = 0
      this.clearCanvas()
      return false
    }
    if (this.pointerInside && residual < 0.15 && Math.abs(1 - this.presence) < 0.01) {
      return false
    }
    return true
  }

  /* =========================================================================
   * Effects 3, 7, 8: Particle Emitters (particles-trail, hearts, sparkles)
   * ========================================================================= */
  private renderEmitterParticles(
    dt: number,
    timeSec: number,
    eff: 'particles-trail' | 'hearts' | 'sparkles'
  ): boolean {
    const ctx = this.ctx!
    const intensityNorm = this.config.intensity / 100
    const drag = Math.pow(eff === 'hearts' ? 0.96 : 0.94, dt * 60)
    let activeCount = 0

    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = this.particles[i]
      if (!p.active) continue

      p.age += dt
      if (p.age >= p.maxAge) {
        p.active = false
        continue
      }
      activeCount++

      const life = 1 - p.age / p.maxAge
      p.vx *= drag
      p.vy *= drag

      if (eff === 'particles-trail') {
        p.vy -= 14 * this.config.speed * dt // gentle anti-gravity float
      } else if (eff === 'hearts') {
        p.x += Math.sin(p.age * 5.5 + p.seed) * 26 * dt
      }

      p.x += p.vx * dt
      p.y += p.vy * dt
      p.rot += p.vRot * dt

      const rgb = this.resolveRgb(this.config.colorMode, p.colorT, timeSec)
      const baseAlpha = life * life * (0.35 + 0.65 * intensityNorm)

      if (eff === 'particles-trail') {
        const r = Math.max(0.8, p.size * (0.45 + 0.55 * life))
        // Soft halo pass
        ctx.fillStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${(baseAlpha * 0.24).toFixed(3)})`
        ctx.beginPath()
        ctx.arc(p.x, p.y, r * 2.1, 0, Math.PI * 2)
        ctx.fill()
        // Crisp bright core
        ctx.fillStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${baseAlpha.toFixed(3)})`
        ctx.beginPath()
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2)
        ctx.fill()
      } else if (eff === 'hearts' && this.heartPath) {
        const scale = p.size * (0.55 + 0.45 * Math.sin(Math.min(1, p.age * 6) * (Math.PI / 2))) * (0.65 + 0.35 * life)
        ctx.save()
        ctx.translate(p.x, p.y)
        ctx.rotate(p.rot)
        ctx.scale(scale, scale)
        ctx.fillStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${(baseAlpha * 0.24).toFixed(3)})`
        ctx.scale(1.38, 1.38)
        ctx.fill(this.heartPath)
        ctx.scale(1 / 1.38, 1 / 1.38)
        ctx.fillStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${baseAlpha.toFixed(3)})`
        ctx.fill(this.heartPath)
        ctx.restore()
      } else if (eff === 'sparkles' && this.sparklePath) {
        const twinkle = 0.55 + 0.45 * Math.sin(timeSec * 14 + p.seed * 6)
        const scale = p.size * (0.4 + 0.6 * life) * (0.8 + 0.3 * twinkle)
        const alpha = baseAlpha * twinkle
        ctx.save()
        ctx.translate(p.x, p.y)
        ctx.rotate(p.rot)
        ctx.scale(scale, scale)
        ctx.fillStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${(alpha * 0.28).toFixed(3)})`
        ctx.scale(1.5, 1.5)
        ctx.fill(this.sparklePath)
        ctx.scale(1 / 1.5, 1 / 1.5)
        ctx.fillStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha.toFixed(3)})`
        ctx.fill(this.sparklePath)
        ctx.restore()
      }
    }

    return activeCount > 0
  }

  /* =========================================================================
   * Effect 4: Neon Ribbon (Smooth Tapering Quadratic Spline)
   * ========================================================================= */
  private renderRibbon(dt: number, timeSec: number): boolean {
    const ctx = this.ctx!
    const decayRate = 1.9 * this.config.speed
    const intensityNorm = this.config.intensity / 100
    let activeCount = 0

    for (let i = 0; i < MAX_RIBBON; i++) {
      const pt = this.ribbon[i]
      if (!pt.active) continue
      pt.age += dt * decayRate
      if (pt.age >= 1) {
        pt.active = false
      } else {
        activeCount++
      }
    }

    if (activeCount < 2) return activeCount > 0

    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'

    // Walk chronologically from oldest to newest in ring buffer with smooth midpoint quadratics
    let prevIdx = -1
    let prevMidX = 0
    let prevMidY = 0
    let hasPrevMid = false

    for (let step = 0; step < MAX_RIBBON; step++) {
      const idx = (this.ribbonHead + step) % MAX_RIBBON
      const cur = this.ribbon[idx]
      if (!cur.active) {
        prevIdx = -1
        hasPrevMid = false
        continue
      }
      if (prevIdx !== -1) {
        const prev = this.ribbon[prevIdx]
        const segDist = Math.hypot(cur.x - prev.x, cur.y - prev.y)
        // Break stroke if pointer jumped across the window after leaving/re-entering
        if (segDist > 160) {
          prevIdx = idx
          hasPrevMid = false
          continue
        }

        const midX = (prev.x + cur.x) * 0.5
        const midY = (prev.y + cur.y) * 0.5
        const startX = hasPrevMid ? prevMidX : prev.x
        const startY = hasPrevMid ? prevMidY : prev.y

        const life = 1 - cur.age
        const segAlpha = life * life * (0.3 + 0.7 * intensityNorm)
        const coreWidth = Math.max(0.8, 3.4 * this.config.size * life)
        const rgb = this.resolveRgb(this.config.colorMode, cur.colorT, timeSec)

        // Outer neon aura pass
        ctx.strokeStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${(segAlpha * 0.24).toFixed(3)})`
        ctx.lineWidth = coreWidth * 3.1
        ctx.beginPath()
        ctx.moveTo(startX, startY)
        ctx.quadraticCurveTo(prev.x, prev.y, midX, midY)
        ctx.stroke()

        // Inner bright core pass
        ctx.strokeStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${segAlpha.toFixed(3)})`
        ctx.lineWidth = coreWidth
        ctx.beginPath()
        ctx.moveTo(startX, startY)
        ctx.quadraticCurveTo(prev.x, prev.y, midX, midY)
        ctx.stroke()

        prevMidX = midX
        prevMidY = midY
        hasPrevMid = true
      }
      prevIdx = idx
    }

    return true
  }

  /* =========================================================================
   * Effect 5: Constellation Web (Drifting Nodes + Glowing Links in Cursor Radius)
   * ========================================================================= */
  private renderConstellation(dt: number, timeSec: number, now: number): boolean {
    const ctx = this.ctx!
    const idleMs = now - this.lastMoveAt
    const shouldShow = this.pointerInside && idleMs < 2600
    const targetPresence = shouldShow ? 1 : 0
    this.presence += (targetPresence - this.presence) * Math.min(1, dt * (shouldShow ? 7 : 3.2))

    if (this.presence < 0.005) {
      this.presence = 0
      this.clearCanvas()
      return false
    }

    const R = this.config.radius
    const RSq = R * R
    const pairMax = R * 0.68
    const pairMaxSq = pairMax * pairMax
    const intensityNorm = this.config.intensity / 100
    const spd = this.config.speed
    let nearCount = 0

    for (let i = 0; i < this.fieldNodes.length; i++) {
      const n = this.fieldNodes[i]
      n.bx += n.vx * spd * dt
      n.by += n.vy * spd * dt
      if (n.bx < -20) n.bx = this.width + 20
      else if (n.bx > this.width + 20) n.bx = -20
      if (n.by < -20) n.by = this.height + 20
      else if (n.by > this.height + 20) n.by = -20

      const dx = n.bx - this.mx
      const dy = n.by - this.my
      if (dx * dx + dy * dy < RSq && nearCount < MAX_CONSTELLATION_NEAR) {
        this.nearIndices[nearCount++] = i
      }
    }

    ctx.lineCap = 'round'
    const lineW = Math.max(0.8, 1.15 * this.config.size)

    // Connect nearby nodes to cursor and to each other
    for (let a = 0; a < nearCount; a++) {
      const na = this.fieldNodes[this.nearIndices[a]]
      const dCursor = Math.hypot(na.bx - this.mx, na.by - this.my)
      const normA = clamp(1 - dCursor / R, 0, 1)
      const colorT = clamp((na.bx - (this.mx - R)) / (2 * R), 0, 1)
      const rgb = this.resolveRgb(this.config.colorMode, colorT, timeSec)

      // Link to cursor
      const cursorAlpha = normA * this.presence * (0.25 + 0.55 * intensityNorm)
      ctx.strokeStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${cursorAlpha.toFixed(3)})`
      ctx.lineWidth = lineW
      ctx.beginPath()
      ctx.moveTo(this.mx, this.my)
      ctx.lineTo(na.bx, na.by)
      ctx.stroke()

      // Links between pairs
      for (let b = a + 1; b < nearCount; b++) {
        const nb = this.fieldNodes[this.nearIndices[b]]
        const pdx = na.bx - nb.bx
        const pdy = na.by - nb.by
        const pDistSq = pdx * pdx + pdy * pdy
        if (pDistSq >= pairMaxSq) continue
        const pNorm = 1 - Math.sqrt(pDistSq) / pairMax
        const pairAlpha = pNorm * normA * this.presence * (0.2 + 0.5 * intensityNorm)
        ctx.strokeStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${pairAlpha.toFixed(3)})`
        ctx.beginPath()
        ctx.moveTo(na.bx, na.by)
        ctx.lineTo(nb.bx, nb.by)
        ctx.stroke()
      }

      // Glowing star node
      const nodeR = (1.8 + normA * 2.6) * this.config.size
      const nodeAlpha = normA * this.presence * (0.4 + 0.6 * intensityNorm)
      ctx.fillStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${(nodeAlpha * 0.25).toFixed(3)})`
      ctx.beginPath()
      ctx.arc(na.bx, na.by, nodeR * 2.1, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${nodeAlpha.toFixed(3)})`
      ctx.beginPath()
      ctx.arc(na.bx, na.by, nodeR, 0, Math.PI * 2)
      ctx.fill()
    }

    return true
  }

  /* =========================================================================
   * Effect 6: Reactive Gravity Grid (Warped Matrix Lens Around Cursor)
   * ========================================================================= */
  private renderGravityGrid(dt: number, timeSec: number): boolean {
    const ctx = this.ctx!
    const targetPresence = this.pointerInside ? 1 : 0
    this.presence += (targetPresence - this.presence) * Math.min(1, dt * 8)

    const R = this.config.radius
    const RPad = R * 1.25
    const RPadSq = RPad * RPad
    const intensityNorm = this.config.intensity / 100
    const spring = Math.min(0.45, 10 * this.config.speed * dt)
    const sizeScale = this.config.size
    let maxResidual = 0

    ctx.lineCap = 'round'

    for (let i = 0; i < this.fieldNodes.length; i++) {
      const n = this.fieldNodes[i]
      const dx = n.bx - this.mx
      const dy = n.by - this.my
      const distSq = dx * dx + dy * dy

      let tx = 0
      let ty = 0
      let ease = 0

      if (this.presence > 0.01 && distSq < RPadSq) {
        const dist = Math.sqrt(distSq)
        const norm = clamp(1 - dist / R, 0, 1)
        ease = norm * norm * (3 - 2 * norm) * this.presence
        if (dist > 0.001) {
          // Gravity lens warp outward near cursor
          const push = ease * 18 * intensityNorm
          tx = (dx / dist) * push
          ty = (dy / dist) * push
        }
      }

      for (let bi = 0; bi < MAX_BURSTS; bi++) {
        const b = this.bursts[bi]
        if (!b.active) continue
        const bdx = n.bx - b.x
        const bdy = n.by - b.y
        const bDist = Math.hypot(bdx, bdy)
        const waveDiff = Math.abs(bDist - b.radius)
        if (waveDiff < 34 && bDist > 0.01) {
          const push = (1 - waveDiff / 34) * (1 - b.age / b.maxAge) * 18 * intensityNorm
          tx += (bdx / bDist) * push
          ty += (bdy / bDist) * push
          ease = Math.max(ease, (1 - waveDiff / 34) * (1 - b.age / b.maxAge) * 0.8)
        }
      }

      if (ease < 0.004 && Math.abs(n.ox) < 0.08 && Math.abs(n.oy) < 0.08) {
        n.ox = 0
        n.oy = 0
        continue
      }

      n.ox += (tx - n.ox) * spring
      n.oy += (ty - n.oy) * spring
      const res = Math.abs(tx - n.ox) + Math.abs(ty - n.oy)
      if (res > maxResidual) maxResidual = res

      const alpha = ease * (0.24 + 0.72 * intensityNorm)
      if (alpha < 0.015) continue

      const px = n.bx + n.ox
      const py = n.by + n.oy
      const colorT = clamp((px - (this.mx - R)) / (2 * R), 0, 1)
      const rgb = this.resolveRgb(this.config.colorMode, colorT, timeSec)

      // Crisp '+' crosshair near center, dot further out
      if (ease > 0.35) {
        const arm = (2.2 + ease * 3.4) * sizeScale
        ctx.strokeStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha.toFixed(3)})`
        ctx.lineWidth = Math.max(1, 1.35 * sizeScale)
        ctx.beginPath()
        ctx.moveTo(px - arm, py)
        ctx.lineTo(px + arm, py)
        ctx.moveTo(px, py - arm)
        ctx.lineTo(px, py + arm)
        ctx.stroke()
      } else {
        const dotR = (1.3 + ease * 2.2) * sizeScale
        ctx.fillStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha.toFixed(3)})`
        ctx.beginPath()
        ctx.arc(px, py, dotR, 0, Math.PI * 2)
        ctx.fill()
      }
    }

    if (!this.pointerInside && this.presence < 0.005 && maxResidual < 0.1) {
      this.presence = 0
      this.clearCanvas()
      return false
    }
    const idleMs = performance.now() - this.lastMoveAt
    if (this.pointerInside && idleMs > 550 && maxResidual < 0.1 && Math.abs(1 - this.presence) < 0.01) {
      return false
    }
    return true
  }

  private renderBurstRings(timeSec: number): void {
    const ctx = this.ctx!
    const intensityNorm = this.config.intensity / 100
    for (let i = 0; i < MAX_BURSTS; i++) {
      const b = this.bursts[i]
      if (!b.active) continue
      const life = 1 - b.age / b.maxAge
      const alpha = life * life * (0.28 + 0.52 * intensityNorm)
      const rgb = this.resolveRgb(this.config.colorMode, b.colorT, timeSec)
      ctx.strokeStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha.toFixed(3)})`
      ctx.lineWidth = Math.max(1, (2.4 * life + 0.6) * this.config.size)
      ctx.beginPath()
      ctx.arc(b.x, b.y, b.radius, 0, Math.PI * 2)
      ctx.stroke()
    }
  }
}
