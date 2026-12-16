export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export interface GuideLine {
  orientation: 'v' | 'h'
  pos: number
  kind: 'center' | 'edge'
}

export interface SnapResult {
  rect: Rect
  guides: GuideLine[]
}

export type ResizeHandle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

const GUIDE_THRESHOLD = 6

export function getEffectiveScale(hasCustomSize: boolean, uiScale: number): number {
  return hasCustomSize ? 1 : uiScale
}

function quantize(value: number, gridSize: number): number {
  return Math.round(value / gridSize) * gridSize
}

export function computeSnappedDrag(
  proposed: Rect,
  others: Rect[],
  canvasWidth: number,
  snapEnabled: boolean,
  gridSize: number
): SnapResult {
  let { x, y } = proposed
  const { w, h } = proposed
  const guides: GuideLine[] = []

  if (snapEnabled) {
    const vTargets: Array<{ pos: number; kind: 'center' | 'edge' }> = [
      { pos: Math.round(canvasWidth / 2), kind: 'center' }
    ]
    const hTargets: Array<{ pos: number; kind: 'center' | 'edge' }> = []

    for (const o of others) {
      vTargets.push(
        { pos: o.x, kind: 'edge' },
        { pos: o.x + o.w, kind: 'edge' },
        { pos: Math.round(o.x + o.w / 2), kind: 'center' }
      )
      hTargets.push(
        { pos: o.y, kind: 'edge' },
        { pos: o.y + o.h, kind: 'edge' },
        { pos: Math.round(o.y + o.h / 2), kind: 'center' }
      )
    }

    let snappedX = false
    const xPoints = [
      { offset: 0, val: x },
      { offset: Math.round(w / 2), val: x + Math.round(w / 2) },
      { offset: w, val: x + w }
    ]
    for (const t of vTargets) {
      const hit = xPoints.find((p) => Math.abs(p.val - t.pos) <= GUIDE_THRESHOLD)
      if (hit) {
        x = t.pos - hit.offset
        guides.push({ orientation: 'v', pos: t.pos, kind: t.kind })
        snappedX = true
        break
      }
    }
    if (!snappedX) x = quantize(x, gridSize)

    let snappedY = false
    const yPoints = [
      { offset: 0, val: y },
      { offset: Math.round(h / 2), val: y + Math.round(h / 2) },
      { offset: h, val: y + h }
    ]
    for (const t of hTargets) {
      const hit = yPoints.find((p) => Math.abs(p.val - t.pos) <= GUIDE_THRESHOLD)
      if (hit) {
        y = t.pos - hit.offset
        guides.push({ orientation: 'h', pos: t.pos, kind: t.kind })
        snappedY = true
        break
      }
    }
    if (!snappedY) y = quantize(y, gridSize)
  }

  x = Math.max(0, Math.min(Math.round(x), Math.max(0, canvasWidth - w)))
  y = Math.max(0, Math.round(y))
  return { rect: { x, y, w, h }, guides }
}

export function computeSnappedResize(
  start: Rect,
  handle: ResizeHandle,
  dx: number,
  dy: number,
  minW: number,
  minH: number,
  canvasWidth: number,
  snapEnabled: boolean,
  gridSize: number
): Rect {
  let { x, y, w, h } = start

  if (handle.includes('e')) w = start.w + dx
  if (handle.includes('s')) h = start.h + dy
  if (handle.includes('w')) {
    const maxDx = start.w - minW
    const clampedDx = Math.min(dx, maxDx)
    x = start.x + clampedDx
    w = start.w - clampedDx
  }
  if (handle.includes('n')) {
    const maxDy = start.h - minH
    const clampedDy = Math.min(dy, maxDy)
    y = start.y + clampedDy
    h = start.h - clampedDy
  }

  if (snapEnabled) {
    if (handle.includes('w')) {
      const right = start.x + start.w
      x = quantize(x, gridSize)
      w = right - x
    } else if (handle.includes('e')) {
      w = quantize(w, gridSize)
    }
    if (handle.includes('n')) {
      const bottom = start.y + start.h
      y = quantize(y, gridSize)
      h = bottom - y
    } else if (handle.includes('s')) {
      h = quantize(h, gridSize)
    }
  }

  x = Math.max(0, x)
  y = Math.max(0, y)
  w = Math.max(minW, Math.min(w, canvasWidth - x))
  h = Math.max(minH, h)
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) }
}
