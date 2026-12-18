import React, { useLayoutEffect, useMemo, useRef } from 'react'
import { X } from 'lucide-react'
import type { EditableTabId, WidgetInstance } from '../../../shared/types/layout'
import type { WidgetVpnVisibilityResult } from '../../../shared/widgetVisibility'
import { useAppStore } from '../../store/useAppStore'
import { WIDGET_REGISTRY } from '../../layout/widgetRegistry'
import { type Rect, type ResizeHandle } from '../../layout/snapMath'
import { computeContentScale } from '../../layout/viewportProjection'
import { getRectSnapshot } from '../../hooks/useClickOrInspect'
import { StyledWidgetShell } from './StyledWidgetShell'
import { WidgetVisibilityContext } from './WidgetVisibilityContext'

interface Props {
  tabId: EditableTabId
  widget: WidgetInstance
  rect: Rect
  uiScale: number
  editMode: boolean
  selected: boolean
  onSelect: () => void
  onStartDrag: (e: React.PointerEvent) => void
  onStartMiddleDrag: (e: React.PointerEvent) => void
  onStartResize: (handle: ResizeHandle, e: React.PointerEvent) => void
  onDelete: () => void
  dragging?: boolean
  lockVerticalResize?: boolean
  autoHeight?: boolean
  isCappedHeight?: boolean
  onMeasureHeight?: (widgetId: string, unscaledHeight: number) => void
  visibility?: WidgetVpnVisibilityResult
}

const HANDLES: Array<{ id: ResizeHandle; cls: string }> = [
  { id: 'nw', cls: '-top-1.5 -left-1.5 w-2.5 h-2.5 cursor-nwse-resize' },
  { id: 'ne', cls: '-top-1.5 -right-1.5 w-2.5 h-2.5 cursor-nesw-resize' },
  { id: 'sw', cls: '-bottom-1.5 -left-1.5 w-2.5 h-2.5 cursor-nesw-resize' },
  { id: 'se', cls: '-bottom-1.5 -right-1.5 w-2.5 h-2.5 cursor-nwse-resize' },
  { id: 'n', cls: '-top-1 left-4 right-4 h-2 cursor-ns-resize' },
  { id: 's', cls: '-bottom-1 left-4 right-4 h-2 cursor-ns-resize' },
  { id: 'w', cls: 'top-4 bottom-4 -left-1 w-2 cursor-ew-resize' },
  { id: 'e', cls: 'top-4 bottom-4 -right-1 w-2 cursor-ew-resize' }
]

export const WidgetFrame: React.FC<Props> = ({
  tabId,
  widget,
  rect,
  uiScale,
  editMode,
  selected,
  onSelect,
  onStartDrag,
  onStartMiddleDrag,
  onStartResize,
  onDelete,
  dragging = false,
  lockVerticalResize = false,
  autoHeight = false,
  isCappedHeight = false,
  onMeasureHeight,
  visibility
}) => {
  const meta = WIDGET_REGISTRY[widget.type]
  const openInspector = useAppStore((s) => s.openInspector)
  const measureRef = useRef<HTMLDivElement | null>(null)

  const visMode = visibility?.mode ?? 'visible'
  const isHidden = visMode === 'hidden'
  const isGhost = visMode === 'ghost'
  const effectiveVpnOn = visibility?.effectiveVpnOn ?? false
  const badgeLabel = visibility?.badgeLabel ?? null

  const visCtx = useMemo(
    () => ({ isHidden, effectiveVpnOn }),
    [isHidden, effectiveVpnOn]
  )

  useLayoutEffect(() => {
    if (!autoHeight || !onMeasureHeight) return
    const el = measureRef.current
    if (!el) return
    const report = (): void => {
      const h = el.offsetHeight
      if (h > 0) onMeasureHeight(widget.id, h)
    }
    report()
    const ro = new ResizeObserver(report)
    ro.observe(el)
    return () => ro.disconnect()
  }, [autoHeight, onMeasureHeight, widget.id])

  if (!meta) return null

  const fontScale = widget.style?.fontScale ?? 1
  const contentScale = computeContentScale({
    scaleMode: meta.scaleMode,
    rect,
    defaultW: meta.defaultW,
    defaultH: meta.defaultH,
    hasCustomSize: widget.hasCustomSize,
    uiScale,
    fontScale,
    isConnectButton: widget.type === 'connect-button' || widget.type === 'connect-orb-only'
  })

  return (
    <div
      aria-hidden={isHidden ? true : undefined}
      inert={isHidden ? true : undefined}
      style={{
        position: 'absolute',
        left: 0,
        top: 0,
        width: rect.w,
        height: rect.h,
        transform: `translate3d(${rect.x}px, ${rect.y}px, 0)`,
        zIndex: dragging || selected ? Math.max(40, widget.zIndex + 1000) : widget.zIndex
      }}
      onMouseDown={(e) => {
        if (e.button === 1) e.preventDefault()
      }}
      onAuxClick={(e) => {
        if (e.button === 1) e.preventDefault()
      }}
      onPointerDown={(e) => {
        if (isHidden) return
        if (e.button === 1 && !editMode) {
          e.preventDefault()
          e.stopPropagation()
          onStartMiddleDrag(e)
          return
        }
        if (editMode) onSelect()
      }}
      className={`group ${
        isHidden
          ? 'wdsk-widget-vpn-hidden'
          : !editMode && widget.style?.frameless
            ? 'wdsk-frameless-passthrough'
            : ''
      } ${
        dragging && !editMode
          ? 'rounded-2xl outline-2 outline-[var(--acc)] cursor-grabbing select-none'
          : editMode
            ? `rounded-2xl outline-1 ${
                selected
                  ? 'outline-[var(--acc)]'
                  : 'outline-dashed outline-white/25 hover:outline-white/55'
              }`
            : ''
      }`}
    >
      {/* Smooth VPN-state visibility fade/scale wrapper (kept inside outer translate3d frame) */}
      <div
        className={`w-full h-full transition-[opacity,transform] duration-300 ease-out ${
          isHidden
            ? 'opacity-0 scale-[0.97]'
            : isGhost
              ? 'opacity-45 scale-100'
              : 'opacity-100 scale-100'
        }`}
      >
        {/* Styled content container with pixel-exact transform scale compensation */}
        <WidgetVisibilityContext.Provider value={visCtx}>
          <StyledWidgetShell
            tabId={tabId}
            widget={widget}
            enableDoubleClickInspect={!editMode && !isHidden}
            className="w-full h-full"
          >
            <div
              style={
                contentScale !== 1
                  ? {
                      width: `${100 / contentScale}%`,
                      height: `${100 / contentScale}%`,
                      transform: `scale(${contentScale})`,
                      transformOrigin: '0 0'
                    }
                  : { width: '100%', height: '100%' }
              }
              className={isCappedHeight ? 'overflow-y-auto overflow-x-hidden' : undefined}
            >
              {autoHeight ? (
                <div ref={measureRef} className="w-full block">
                  {meta.render(widget, tabId)}
                </div>
              ) : (
                meta.render(widget, tabId)
              )}
            </div>
          </StyledWidgetShell>
        </WidgetVisibilityContext.Provider>
      </div>

      {/* VPN visibility mode badge shown in Edit Mode or while Ghost-previewed */}
      {badgeLabel && (editMode || isGhost) && (
        <span
          className={`absolute -top-2.5 left-2.5 z-[35] pointer-events-none select-none px-1.5 py-0.5 rounded-md text-[9.5px] font-semibold tracking-wide border shadow-md ${
            badgeLabel === 'Только ON'
              ? 'bg-emerald-950/90 border-emerald-400/50 text-emerald-200'
              : 'bg-amber-950/90 border-amber-400/50 text-amber-200'
          }`}
        >
          {badgeLabel}
        </span>
      )}

      {/* Transparent drag + dblclick-to-inspect overlay in editMode */}
      {editMode && (
        <div
          onPointerDown={onStartDrag}
          onDoubleClick={(e) => {
            e.stopPropagation()
            openInspector({
              kind: 'widget',
              tabId,
              widgetId: widget.id,
              anchor: getRectSnapshot(e.currentTarget)
            })
          }}
          onContextMenu={(e) => {
            e.preventDefault()
            e.stopPropagation()
            openInspector({
              kind: 'widget',
              tabId,
              widgetId: widget.id,
              anchor: getRectSnapshot(e.currentTarget)
            })
          }}
          title="Перетащите для перемещения · Двойной клик — настройки элемента"
          className="absolute inset-0 z-20 cursor-move rounded-2xl bg-black/[0.06] hover:bg-black/[0.12] transition"
        />
      )}

      {/* Minimalist small × delete button offset left of NE resize handle */}
      {editMode && (
        <button
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            onDelete()
          }}
          data-selected={selected}
          title="Удалить элемент"
          className="absolute -top-2.5 right-3 z-[35] w-[18px] h-[18px] rounded-full bg-[#0d1220]/95 border border-white/25 text-slate-300 hover:bg-rose-500 hover:text-white hover:border-rose-400 flex items-center justify-center opacity-0 group-hover:opacity-100 data-[selected=true]:opacity-100 transition shadow-md cursor-pointer"
        >
          <X className="w-2.5 h-2.5" />
        </button>
      )}

      {/* 8 Resize Handles (horizontal only when server board is collapsed) */}
      {editMode &&
        HANDLES.filter((h) => !lockVerticalResize || h.id === 'w' || h.id === 'e').map((h) => (
          <div
            key={h.id}
            onPointerDown={(e) => {
              e.stopPropagation()
              onStartResize(h.id, e)
            }}
            className={`absolute z-30 ${h.cls} ${
              h.id.length === 2
                ? 'rounded-full bg-[var(--acc)] border border-slate-950 shadow opacity-0 group-hover:opacity-100 transition'
                : ''
            } ${selected && h.id.length === 2 ? '!opacity-100' : ''}`}
          />
        ))}
    </div>
  )
}
