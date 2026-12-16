import { describe, expect, it } from 'vitest'
import {
  computeSnappedDrag,
  computeSnappedResize,
  getEffectiveScale
} from '../src/renderer/layout/snapMath'
import { projectWidgetRect } from '../src/renderer/layout/viewportProjection'

describe('snapMath', () => {
  it('snaps dragged widget to canvas horizontal center within +-6px when snapEnabled=true', () => {
    // canvasWidth = 800 -> center = 400; widget width = 200 -> centered x = 300
    const res = computeSnappedDrag(
      { x: 304, y: 50, w: 200, h: 100 },
      [],
      800,
      true,
      16
    )
    expect(res.rect.x).toBe(300)
    expect(res.guides.some((g) => g.orientation === 'v' && g.pos === 400 && g.kind === 'center')).toBe(true)
  })

  it('returns exact freeform pixel coordinates when snapEnabled=false', () => {
    const res = computeSnappedDrag(
      { x: 303, y: 51, w: 200, h: 100 },
      [],
      800,
      false,
      16
    )
    expect(res.rect.x).toBe(303)
    expect(res.rect.y).toBe(51)
    expect(res.guides).toHaveLength(0)
  })

  it('enforces uiScale vs hasCustomSize invariant strictly', () => {
    expect(getEffectiveScale(false, 1.25)).toBe(1.25)
    expect(getEffectiveScale(true, 1.25)).toBe(1)

    const vp = { w: 880, h: 580 }
    const autoWidget = projectWidgetRect(
      { nx: 10 / 880, ny: 20 / 580, nw: 200 / 880, nh: 100 / 580, hasCustomSize: false },
      vp,
      1.25,
      60,
      30
    )
    expect(autoWidget.w).toBe(250)
    expect(autoWidget.h).toBe(125)

    const customWidget = projectWidgetRect(
      { nx: 10 / 880, ny: 20 / 580, nw: 200 / 880, nh: 100 / 580, hasCustomSize: true },
      vp,
      1.25,
      60,
      30
    )
    expect(customWidget.w).toBe(200)
    expect(customWidget.h).toBe(100)
  })

  it('enforces minW/minH and grid quantization on resize', () => {
    const resized = computeSnappedResize(
      { x: 32, y: 32, w: 200, h: 100 },
      'se',
      -150,
      -80,
      120,
      60,
      800,
      true,
      16
    )
    expect(resized.w).toBe(120)
    expect(resized.h).toBe(60)
  })
})
