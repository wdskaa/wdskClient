import { describe, expect, it } from 'vitest'
import { pxWidget } from '../src/shared/layoutPresets'
import {
  PUSH_DOWN_GAP_PX,
  resolveEffectiveRects
} from '../src/renderer/layout/autoLayoutSolver'

const VP = { w: 880, h: 580 }
const getMinSize = () => ({ minW: 80, minH: 32 })

describe('autoLayoutSolver (auto-height & vertical push-down)', () => {
  it('hugs real measured content height for small groups with zero empty bottom tail', () => {
    const zip = pxWidget('w-zip', 'server-group', 0, 238, 864, 190, 2, {
      props: { groupId: 'grp-zip' }
    })

    const rects = resolveEffectiveRects({
      widgets: [zip],
      viewport: VP,
      uiScale: 1,
      measuredUnscaledHeights: { 'w-zip': 88 },
      collapsedConfig: { serverGroups: [{ id: 'grp-zip', collapsed: false }] },
      activeSession: null,
      getMinSize
    })

    expect(rects.get('w-zip')?.h).toBe(88)
  })

  it('cascades push-down smoothly when an upper group expands and restores original y on collapse', () => {
    const grpA = pxWidget('w-a', 'server-group', 0, 186, 864, 440, 1, {
      props: { groupId: 'grp-a' }
    })
    const grpB = pxWidget('w-b', 'server-group', 0, 238, 864, 190, 2, {
      props: { groupId: 'grp-b' }
    })
    const grpC = pxWidget('w-c', 'server-group', 0, 340, 864, 190, 3, {
      props: { groupId: 'grp-c' }
    })

    // 1. Collapsed state: A=38px (bottom 224), B sits cleanly at 238 (h=88 -> bottom 326), C at 340
    const collapsedRects = resolveEffectiveRects({
      widgets: [grpA, grpB, grpC],
      viewport: VP,
      uiScale: 1,
      measuredUnscaledHeights: { 'w-a': 38, 'w-b': 88, 'w-c': 88 },
      collapsedConfig: {
        serverGroups: [
          { id: 'grp-a', collapsed: true },
          { id: 'grp-b', collapsed: false },
          { id: 'grp-c', collapsed: false }
        ]
      },
      activeSession: null,
      getMinSize
    })
    expect(collapsedRects.get('w-a')?.h).toBe(38)
    expect(collapsedRects.get('w-b')?.y).toBe(238)
    expect(collapsedRects.get('w-c')?.y).toBe(340)

    // 2. Expanded state: A grows to 500px (bottom 686) -> B pushed to 698, C cascaded to 798!
    const expandedRects = resolveEffectiveRects({
      widgets: [grpA, grpB, grpC],
      viewport: VP,
      uiScale: 1,
      measuredUnscaledHeights: { 'w-a': 500, 'w-b': 88, 'w-c': 88 },
      collapsedConfig: {
        serverGroups: [
          { id: 'grp-a', collapsed: false },
          { id: 'grp-b', collapsed: false },
          { id: 'grp-c', collapsed: false }
        ]
      },
      activeSession: null,
      getMinSize
    })
    expect(expandedRects.get('w-a')?.h).toBe(500)
    expect(expandedRects.get('w-b')?.y).toBe(186 + 500 + PUSH_DOWN_GAP_PX)
    expect(expandedRects.get('w-c')?.y).toBe(186 + 500 + PUSH_DOWN_GAP_PX + 88 + PUSH_DOWN_GAP_PX)

    // 3. Re-collapsed: B & C return cleanly to exact original positions (238, 340)
    const recollapsedRects = resolveEffectiveRects({
      widgets: [grpA, grpB, grpC],
      viewport: VP,
      uiScale: 1,
      measuredUnscaledHeights: { 'w-a': 38, 'w-b': 88, 'w-c': 88 },
      collapsedConfig: {
        serverGroups: [
          { id: 'grp-a', collapsed: true },
          { id: 'grp-b', collapsed: false },
          { id: 'grp-c', collapsed: false }
        ]
      },
      activeSession: null,
      getMinSize
    })
    expect(recollapsedRects.get('w-b')?.y).toBe(238)
    expect(recollapsedRects.get('w-c')?.y).toBe(340)
  })

  it('does not push side-by-side columns or non-auto decorative widgets', () => {
    const leftGrp = pxWidget('w-left', 'server-group', 0, 186, 420, 190, 1, {
      props: { groupId: 'grp-left' }
    })
    const rightGrp = pxWidget('w-right', 'server-group', 440, 220, 420, 190, 2, {
      props: { groupId: 'grp-right' }
    })
    const media = pxWidget('w-media', 'custom-media', 100, 50, 200, 200, 3)
    const pill = pxWidget('w-pill', 'server-pill', 120, 100, 180, 48, 4)

    const rects = resolveEffectiveRects({
      widgets: [leftGrp, rightGrp, media, pill],
      viewport: VP,
      uiScale: 1,
      measuredUnscaledHeights: { 'w-left': 480, 'w-right': 88 },
      collapsedConfig: {
        serverGroups: [
          { id: 'grp-left', collapsed: false },
          { id: 'grp-right', collapsed: false }
        ]
      },
      activeSession: null,
      getMinSize
    })

    // Side-by-side groups do not push each other
    expect(rects.get('w-right')?.y).toBe(220)
    // Decorative custom-media does not push server-pill
    expect(rects.get('w-pill')?.y).toBe(100)
  })

  it('respects explicit shorter manual vertical cap while still avoiding empty bottom void', () => {
    const capped = {
      ...pxWidget('w-cap', 'server-group', 0, 186, 864, 240, 1, {
        hasCustomSize: true,
        props: { groupId: 'grp-cap' }
      }),
      hasCustomHeight: true
    }

    // 12 servers (500px) capped by user at 240px -> stays 240px (scrollable)
    const big = resolveEffectiveRects({
      widgets: [capped],
      viewport: VP,
      uiScale: 1,
      measuredUnscaledHeights: { 'w-cap': 500 },
      collapsedConfig: { serverGroups: [{ id: 'grp-cap', collapsed: false }] },
      activeSession: null,
      getMinSize
    })
    expect(big.get('w-cap')?.h).toBe(240)

    // Same widget if only 1 server remains (88px < 240px) -> hugs 88px (no empty void!)
    const small = resolveEffectiveRects({
      widgets: [capped],
      viewport: VP,
      uiScale: 1,
      measuredUnscaledHeights: { 'w-cap': 88 },
      collapsedConfig: { serverGroups: [{ id: 'grp-cap', collapsed: false }] },
      activeSession: null,
      getMinSize
    })
    expect(small.get('w-cap')?.h).toBe(88)
  })
})
