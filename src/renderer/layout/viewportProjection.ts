import type { WidgetInstance } from '../../shared/types/layout'
import { REF_VIEWPORT_H, REF_VIEWPORT_W, round5 } from '../../shared/layoutPresets'
import type { Rect } from './snapMath'

export { REF_VIEWPORT_W, REF_VIEWPORT_H, round5 }

export interface ViewportSize {
  /** clientWidth контейнера LayoutCanvas */
  w: number
  /** clientHeight родительского <main> за вычетом вертикального padding (видимый viewport, НЕ scrollHeight!) */
  h: number
}

/**
 * Проекция нормализованных долей виджета в экранные пиксели текущего окна.
 * 100% обратима: при возврате окна к исходному (W, H) возвращает идентичные пиксели.
 */
export function projectWidgetRect(
  widget: Pick<WidgetInstance, 'nx' | 'ny' | 'nw' | 'nh' | 'hasCustomSize'>,
  vp: ViewportSize,
  uiScale: number,
  minW: number,
  minH: number
): Rect {
  const sizeMult = widget.hasCustomSize ? 1 : uiScale
  const rawW = widget.nw * vp.w * sizeMult
  const rawH = widget.nh * vp.h * sizeMult

  const w = Math.max(Math.min(minW, vp.w), Math.min(vp.w, Math.round(rawW)))
  const h = Math.max(minH, Math.round(rawH))
  const x = Math.max(0, Math.min(Math.round(widget.nx * vp.w), Math.max(0, vp.w - w)))
  const y = Math.max(0, Math.round(widget.ny * vp.h))

  return { x, y, w, h }
}

/**
 * Обратная конвертация экранных пикселей в доли после drag или resize.
 * При обычном drag (kind === 'drag') nw и nh НЕ перезаписываются — нулевой дрейф размера!
 */
export function commitRectToNormalized(
  widget: WidgetInstance,
  rect: Rect,
  vp: ViewportSize,
  kind: 'drag' | 'resize'
): WidgetInstance {
  const safeW = Math.max(1, vp.w)
  const safeH = Math.max(1, vp.h)

  if (kind === 'drag') {
    return {
      ...widget,
      nx: round5(Math.max(0, rect.x) / safeW),
      ny: round5(Math.max(0, rect.y) / safeH)
    }
  }

  return {
    ...widget,
    nx: round5(Math.max(0, rect.x) / safeW),
    ny: round5(Math.max(0, rect.y) / safeH),
    nw: round5(Math.max(24, rect.w) / safeW),
    nh: round5(Math.max(20, rect.h) / safeH),
    hasCustomSize: true
  }
}

/**
 * Контентный масштаб внутри WidgetFrame:
 * - reflow-виджеты не раздувают шрифт на фуллскрине (увеличенная площадь идёт на больше строк/шире график);
 * - proportional-виджеты мягко подрастают на фуллскрине (1.25..1.5x) и защищены от схлопывания в малом окне (>= 0.72x).
 */
export function computeContentScale(params: {
  scaleMode: 'proportional' | 'reflow'
  rect: Rect
  defaultW: number
  defaultH: number
  hasCustomSize: boolean
  uiScale: number
  fontScale: number
  isConnectButton?: boolean
}): number {
  const { scaleMode, rect, defaultW, defaultH, hasCustomSize, uiScale, fontScale, isConnectButton } = params
  const effectiveUi = hasCustomSize ? 1 : uiScale

  if (scaleMode === 'reflow') {
    return Math.min(2.0, Math.max(0.7, effectiveUi * fontScale))
  }

  // rect.w / rect.h already include effectiveUi when !hasCustomSize, so normalize against default * effectiveUi
  const ratio = Math.min(
    rect.w / Math.max(1, defaultW * effectiveUi),
    rect.h / Math.max(1, defaultH * effectiveUi)
  )

  let boxScale: number
  if (hasCustomSize) {
    boxScale = ratio >= 1 ? Math.min(2.4, ratio) : Math.max(0.68, ratio)
  } else if (ratio >= 1) {
    const damp = isConnectButton ? 0.52 : 0.36
    const maxCap = isConnectButton ? 1.5 : 1.38
    boxScale = Math.min(maxCap, 1 + (ratio - 1) * damp)
  } else {
    boxScale = Math.max(0.72, ratio)
  }

  return Math.min(2.6, Math.max(0.65, effectiveUi * boxScale * fontScale))
}
