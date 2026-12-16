import type { WidgetInstance, WidgetType } from '../../shared/types/layout'
import type { Rect } from './snapMath'
import { projectWidgetRect, type ViewportSize } from './viewportProjection'

/**
 * Виджеты с динамическим содержимым (списки, группы, формы), чья рамка должна
 * автоматически подстраиваться под реальную высоту контента (без пустого «хвоста» снизу)
 * и плавно сдвигать расположенные ниже элементы при росте / раскрытии.
 */
export const AUTO_HEIGHT_WIDGET_TYPES: ReadonlySet<WidgetType> = new Set<WidgetType>([
  'server-group',
  'servers-list',
  'subscription-input',
  'rules-add-form',
  'rules-domains-list',
  'rules-apps-list',
  'rules-game-server',
  'speed-history',
  'quick-server-picker',
  'extras-zapret-card',
  'extras-guard-card',
  'extras-rl-card'
])

export const COLLAPSED_BOARD_PX = 40
export const PUSH_DOWN_GAP_PX = 12
const MIN_HORIZONTAL_OVERLAP_PX = 8

export function isAutoHeightWidget(type: WidgetType): boolean {
  return AUTO_HEIGHT_WIDGET_TYPES.has(type)
}

export function isCollapsedServerBoard(
  w: WidgetInstance,
  cfg: {
    ungroupedServersCollapsed?: boolean
    serverGroups?: Array<{ id: string; collapsed?: boolean }>
  }
): boolean {
  if (w.type === 'servers-list') return Boolean(cfg.ungroupedServersCollapsed)
  if (w.type === 'server-group') {
    return Boolean(cfg.serverGroups?.find((g) => g.id === w.props?.groupId)?.collapsed)
  }
  return false
}

export function getReflowContentScale(w: WidgetInstance, uiScale: number): number {
  return Math.min(2.0, Math.max(0.7, (w.hasCustomSize ? 1 : uiScale) * (w.style?.fontScale ?? 1)))
}

export function getCollapsedBoardHeight(w: WidgetInstance, uiScale: number): number {
  return Math.round(COLLAPSED_BOARD_PX * getReflowContentScale(w, uiScale))
}

export interface ResolveLayoutInput {
  widgets: WidgetInstance[]
  viewport: ViewportSize
  uiScale: number
  measuredUnscaledHeights: Record<string, number>
  collapsedConfig: {
    ungroupedServersCollapsed?: boolean
    serverGroups?: Array<{ id: string; collapsed?: boolean }>
  }
  activeSession: {
    widgetId: string
    kind: 'drag' | 'resize'
    currentRect: Rect
  } | null
  getMinSize: (type: WidgetType) => { minW: number; minH: number }
}

/**
 * Вычисляет итоговые экранные прямоугольники всех виджетов на вкладке:
 * 1. Для AUTO_HEIGHT_WIDGET_TYPES высота автоматически подстраивается под измеренную высоту контента
 *    (или сворачивается до шапки ~40px). Если пользователь вручную ужал высоту по вертикали
 *    (hasCustomHeight), используется Math.min(naturalH, projectedH) — никогда не образуется пустой хвост.
 * 2. Каскадный вертикальный push-down: если auto-height виджет растёт/раскрывается и пересекается
 *    по горизонтали с виджетами ниже себя, те плавно сдвигаются вниз с зазором PUSH_DOWN_GAP_PX,
 *    а при сворачивании возвращаются ровно на свои исходные позиции (сохранённые ny не мутируются).
 */
export function resolveEffectiveRects(input: ResolveLayoutInput): Map<string, Rect> {
  const {
    widgets,
    viewport,
    uiScale,
    measuredUnscaledHeights,
    collapsedConfig,
    activeSession,
    getMinSize
  } = input

  const baseRects = new Map<string, Rect>()

  for (const w of widgets) {
    if (activeSession && activeSession.widgetId === w.id) {
      baseRects.set(w.id, { ...activeSession.currentRect })
      continue
    }

    const { minW, minH } = getMinSize(w.type)
    const projected = projectWidgetRect(w, viewport, uiScale, minW, minH)

    if (isAutoHeightWidget(w.type)) {
      const collapsed = isCollapsedServerBoard(w, collapsedConfig)
      const rawMeasured = measuredUnscaledHeights[w.id]
      if (typeof rawMeasured === 'number' && rawMeasured > 0) {
        const scale = getReflowContentScale(w, uiScale)
        const naturalH = Math.max(38, Math.ceil(rawMeasured * scale))
        const finalH =
          w.hasCustomHeight && !collapsed
            ? Math.min(naturalH, Math.max(38, projected.h))
            : naturalH
        baseRects.set(w.id, { ...projected, h: finalH })
        continue
      }
      if (collapsed) {
        baseRects.set(w.id, { ...projected, h: getCollapsedBoardHeight(w, uiScale) })
        continue
      }
    }

    baseRects.set(w.id, projected)
  }

  // Сортируем сверху вниз по исходному (base) Y — чтобы каскадный push-down шёл строго сверху вниз
  const ordered = [...widgets].sort((a, b) => {
    const ra = baseRects.get(a.id)!
    const rb = baseRects.get(b.id)!
    if (ra.y !== rb.y) return ra.y - rb.y
    if (ra.x !== rb.x) return ra.x - rb.x
    return a.zIndex - b.zIndex
  })

  const resolved = new Map<string, Rect>()
  const canPushBelow = new Set<string>()
  const resolvedOrder: WidgetInstance[] = []

  for (const w of ordered) {
    const base = baseRects.get(w.id)!
    const rect: Rect = { ...base }
    const isActivelyManipulated = activeSession?.widgetId === w.id

    if (!isActivelyManipulated) {
      let pushed = false
      for (const prev of resolvedOrder) {
        // Не толкаем другие виджеты от виджета, который прямо сейчас летит под курсором при drag
        if (activeSession?.kind === 'drag' && activeSession.widgetId === prev.id) continue
        if (!isAutoHeightWidget(prev.type) && !canPushBelow.has(prev.id)) continue

        const prevBase = baseRects.get(prev.id)!
        // Виджеты в одной строке (рядом друг с другом) не должны сталкивать друг друга
        if (prevBase.y + 4 >= base.y) continue

        const prevRect = resolved.get(prev.id)!
        const overlapX =
          Math.min(prevRect.x + prevRect.w, rect.x + rect.w) - Math.max(prevRect.x, rect.x)
        if (overlapX < MIN_HORIZONTAL_OVERLAP_PX) continue

        const minY = prevRect.y + prevRect.h + PUSH_DOWN_GAP_PX
        if (minY > rect.y) {
          rect.y = minY
          pushed = true
        }
      }

      if (pushed || isAutoHeightWidget(w.type)) {
        canPushBelow.add(w.id)
      }
    } else if (isAutoHeightWidget(w.type)) {
      canPushBelow.add(w.id)
    }

    resolved.set(w.id, rect)
    resolvedOrder.push(w)
  }

  return resolved
}
