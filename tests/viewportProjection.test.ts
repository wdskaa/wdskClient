import { describe, expect, it } from 'vitest'
import {
  commitRectToNormalized,
  computeContentScale,
  projectWidgetRect
} from '../src/renderer/layout/viewportProjection'
import {
  createDefaultDashboardWidgets,
  migrateTabToNormalized,
  REF_VIEWPORT_H,
  REF_VIEWPORT_W
} from '../src/shared/layoutPresets'
import type { WidgetInstance } from '../src/shared/types/layout'

describe('viewportProjection (Normalized 2D v4)', () => {
  const smallVp = { w: REF_VIEWPORT_W, h: REF_VIEWPORT_H } // 880x580
  const fullVp = { w: 1820, h: 980 }

  it('is 100% reversible across Small -> Fullscreen -> Small cycles', () => {
    const widgets = createDefaultDashboardWidgets()
    for (const w of widgets) {
      const r1 = projectWidgetRect(w, smallVp, 1, 72, 32)
      const rFull = projectWidgetRect(w, fullVp, 1, 72, 32)
      const r2 = projectWidgetRect(w, smallVp, 1, 72, 32)

      expect(r2).toEqual(r1)
      // Fullscreen distributes across the full width rather than huddling in top-left
      expect(rFull.w).toBeGreaterThan(r1.w)
    }

    const chart = widgets.find((w) => w.type === 'traffic-chart')!
    const chartFull = projectWidgetRect(chart, fullVp, 1, 200, 96)
    expect(chartFull.x + chartFull.w).toBeGreaterThan(1750)
  })

  it('fixes stale designWidth=1820 bug during v3 -> v4 migration', () => {
    const staleTab = {
      mode: 'freeform' as const,
      designWidth: 1820,
      widgets: [
        { id: 'w-connect', type: 'connect-button', x: 16, y: 16, w: 236, h: 280, zIndex: 1, hasCustomSize: false },
        { id: 'w-chart', type: 'traffic-chart', x: 268, y: 218, w: 512, h: 152, zIndex: 2, hasCustomSize: false }
      ]
    }
    const migrated = migrateTabToNormalized(staleTab)
    const chart = migrated.widgets.find((w) => w.id === 'w-chart')!
    // Right edge of chart was 780 -> refW must be ~880 (not 1820!), so nx + nw ≈ 0.886
    expect(chart.nx + chart.nw).toBeGreaterThan(0.85)
    expect(chart.nx + chart.nw).toBeLessThanOrEqual(1)

    // When projected back onto small 880px window, chart is NOT shrunk to tiny 380px!
    const rSmall = projectWidgetRect(chart, smallVp, 1, 200, 96)
    expect(rSmall.w).toBeGreaterThan(480)
  })

  it('has zero size drift over 20 consecutive drag commits', () => {
    let widget: WidgetInstance = createDefaultDashboardWidgets()[0]
    const initialNw = widget.nw
    const initialNh = widget.nh

    for (let i = 0; i < 20; i++) {
      const vp = i % 2 === 0 ? fullVp : smallVp
      const r = projectWidgetRect(widget, vp, 1, 140, 140)
      widget = commitRectToNormalized(widget, { ...r, x: r.x + 12, y: r.y + 8 }, vp, 'drag')
    }

    expect(widget.nw).toBe(initialNw)
    expect(widget.nh).toBe(initialNh)
    expect(widget.hasCustomSize).toBe(false)
  })

  it('scales content cleanly: reflow keeps crisp 1x font on fullscreen, proportional scales smoothly', () => {
    const reflowFull = computeContentScale({
      scaleMode: 'reflow',
      rect: { x: 500, y: 400, w: 1200, h: 300 },
      defaultW: 604,
      defaultH: 152,
      hasCustomSize: false,
      uiScale: 1,
      fontScale: 1
    })
    expect(reflowFull).toBe(1)

    const propFull = computeContentScale({
      scaleMode: 'proportional',
      rect: { x: 500, y: 200, w: 400, h: 160 },
      defaultW: 190,
      defaultH: 92,
      hasCustomSize: false,
      uiScale: 1,
      fontScale: 1
    })
    expect(propFull).toBeGreaterThan(1.15)
    expect(propFull).toBeLessThanOrEqual(1.38)

    const propSmall = computeContentScale({
      scaleMode: 'proportional',
      rect: { x: 10, y: 10, w: 90, h: 45 },
      defaultW: 190,
      defaultH: 92,
      hasCustomSize: false,
      uiScale: 1,
      fontScale: 1
    })
    expect(propSmall).toBeGreaterThanOrEqual(0.72)

    // Regression: uiScale=1.25 must NOT be double-multiplied on proportional widgets
    const propUiScaled = computeContentScale({
      scaleMode: 'proportional',
      rect: { x: 0, y: 0, w: Math.round(236 * 1.25), h: Math.round(280 * 1.25) },
      defaultW: 236,
      defaultH: 280,
      hasCustomSize: false,
      uiScale: 1.25,
      fontScale: 1,
      isConnectButton: true
    })
    expect(propUiScaled).toBeCloseTo(1.25, 2)
  })
})
