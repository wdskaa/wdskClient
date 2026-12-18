import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Plus, RotateCcw } from 'lucide-react'
import type { EditableTabId, WidgetInstance } from '../../../shared/types/layout'
import { getActiveProfile, useAppStore } from '../../store/useAppStore'
import { WIDGET_REGISTRY } from '../../layout/widgetRegistry'
import {
  getReflowContentScale,
  isAutoHeightWidget,
  isCollapsedServerBoard,
  resolveEffectiveRects
} from '../../layout/autoLayoutSolver'
import {
  computeSnappedDrag,
  computeSnappedResize,
  type GuideLine,
  type Rect,
  type ResizeHandle
} from '../../layout/snapMath'
import {
  commitRectToNormalized,
  projectWidgetRect,
  REF_VIEWPORT_H,
  REF_VIEWPORT_W,
  round5,
  type ViewportSize
} from '../../layout/viewportProjection'
import { WidgetFrame } from './WidgetFrame'
import { StyledWidgetShell } from './StyledWidgetShell'
import { WidgetCatalogPopover } from './WidgetCatalogPopover'
import { WidgetVisibilityContext } from './WidgetVisibilityContext'
import {
  resolveEffectiveVpnOn,
  resolveWidgetVpnVisibility,
  type WidgetVpnVisibilityResult
} from '../../../shared/widgetVisibility'

interface ActiveSession {
  kind: 'drag' | 'resize'
  widgetId: string
  handle?: ResizeHandle
  startPointerX: number
  startPointerY: number
  startRect: Rect
  currentRect: Rect
  activated: boolean
  middleButton?: boolean
}

interface Props {
  tabId: EditableTabId
}

const FlowWidget: React.FC<{
  tabId: EditableTabId
  widget: WidgetInstance
  className?: string
  visibility: WidgetVpnVisibilityResult
  onMiddleDragStart?: (w: WidgetInstance, e: React.PointerEvent) => void
}> = ({ tabId, widget, className = '', visibility, onMiddleDragStart }) => {
  const meta = WIDGET_REGISTRY[widget.type]
  const isHidden = visibility.mode === 'hidden'
  const isGhost = visibility.mode === 'ghost'
  const visCtx = useMemo(
    () => ({ isHidden, effectiveVpnOn: visibility.effectiveVpnOn }),
    [isHidden, visibility.effectiveVpnOn]
  )
  if (!meta) return null
  return (
    <div
      data-flow-widget-id={widget.id}
      aria-hidden={isHidden ? true : undefined}
      inert={isHidden ? true : undefined}
      className={`relative transition-[opacity,transform] duration-300 ease-out ${
        isHidden
          ? 'wdsk-widget-vpn-hidden opacity-0 scale-[0.97]'
          : isGhost
            ? 'opacity-45 scale-100'
            : 'opacity-100 scale-100'
      } ${className}`}
      onMouseDown={(e) => {
        if (e.button === 1) e.preventDefault()
      }}
      onAuxClick={(e) => {
        if (e.button === 1) e.preventDefault()
      }}
      onPointerDown={(e) => {
        if (isHidden) return
        if (e.button === 1 && onMiddleDragStart) {
          e.preventDefault()
          e.stopPropagation()
          onMiddleDragStart(widget, e)
        }
      }}
    >
      <WidgetVisibilityContext.Provider value={visCtx}>
        <StyledWidgetShell
          tabId={tabId}
          widget={widget}
          enableDoubleClickInspect={!isHidden}
          applyFlowFontZoom
          className="w-full h-full"
        >
          {meta.render(widget, tabId)}
        </StyledWidgetShell>
      </WidgetVisibilityContext.Provider>
      {visibility.badgeLabel && isGhost && (
        <span
          className={`absolute -top-2 left-2 z-30 pointer-events-none select-none px-1.5 py-0.5 rounded-md text-[9.5px] font-semibold tracking-wide border shadow-md ${
            visibility.badgeLabel === 'Только ON'
              ? 'bg-emerald-950/90 border-emerald-400/50 text-emerald-200'
              : 'bg-amber-950/90 border-amber-400/50 text-amber-200'
          }`}
        >
          {visibility.badgeLabel}
        </span>
      )}
    </div>
  )
}

export const LayoutCanvas: React.FC<Props> = ({ tabId }) => {
  const config = useAppStore((s) => s.config)
  const coreState = useAppStore((s) => s.coreStatus.state)
  const inspectorTarget = useAppStore((s) => s.inspectorTarget)
  const layoutEditMode = useAppStore((s) => s.layoutEditMode)
  const selectedWidgetId = useAppStore((s) => s.selectedWidgetId)
  const setSelectedWidgetId = useAppStore((s) => s.setSelectedWidgetId)
  const updateTabWidgets = useAppStore((s) => s.updateTabWidgets)
  const deleteWidget = useAppStore((s) => s.deleteWidget)
  const resetTabLayout = useAppStore((s) => s.resetTabLayout)

  const prevVpnOnRef = useRef<boolean>(coreState === 'connected' || coreState === 'reloading')
  const effectiveVpnOn = resolveEffectiveVpnOn(coreState, prevVpnOnRef.current)
  useEffect(() => {
    prevVpnOnRef.current = effectiveVpnOn
  }, [effectiveVpnOn])

  const getWidgetVisibility = (w: WidgetInstance): WidgetVpnVisibilityResult =>
    resolveWidgetVpnVisibility({
      rule: w.vpnVisibility,
      coreState,
      previousVpnOn: prevVpnOnRef.current,
      editMode: layoutEditMode,
      isBeingInspected: inspectorTarget?.kind === 'widget' && inspectorTarget.widgetId === w.id
    })

  const profile = getActiveProfile(config)
  const tabLayout = profile.tabs[tabId]
  const uiScale = config.uiScale ?? 1
  const snapEnabled = config.layout.snapToGrid
  const gridSize = config.layout.gridSize || 16

  const containerRef = useRef<HTMLDivElement | null>(null)
  const [viewport, setViewport] = useState<ViewportSize>({ w: REF_VIEWPORT_W, h: REF_VIEWPORT_H })
  const [session, setSession] = useState<ActiveSession | null>(null)
  const [guides, setGuides] = useState<GuideLine[]>([])
  const [quickCatalogOpen, setQuickCatalogOpen] = useState(false)
  const [measuredHeights, setMeasuredHeights] = useState<Record<string, number>>({})

  const handleMeasureHeight = useCallback((widgetId: string, unscaledH: number) => {
    setMeasuredHeights((prev) => {
      const cur = prev[widgetId]
      if (cur !== undefined && Math.abs(cur - unscaledH) < 1) return prev
      return { ...prev, [widgetId]: unscaledH }
    })
  }, [])

  useEffect(() => {
    setQuickCatalogOpen(false)
    setMeasuredHeights({})
  }, [tabId])

  const floatingAddButton = !layoutEditMode
    ? createPortal(
        <>
          <button
            type="button"
            data-catalog-trigger="true"
            onClick={() => setQuickCatalogOpen((v) => !v)}
            title="Добавить виджет или плавающую кнопку сервера"
            className="wdsk-surface-overlay fixed right-5 bottom-5 z-[60] w-9 h-9 rounded-xl flex items-center justify-center text-white hover:scale-105 active:scale-95 transition cursor-pointer"
          >
            <Plus className="w-4 h-4 accent-text" />
          </button>
          {quickCatalogOpen && (
            <WidgetCatalogPopover tabId={tabId} onClose={() => setQuickCatalogOpen(false)} />
          )}
        </>,
        document.body
      )
    : null

  const widgets = tabLayout.widgets
  const renderBranch =
    tabLayout.mode === 'flow' && !layoutEditMode
      ? widgets.length === 0
        ? 'empty'
        : `flow-${tabId}`
      : 'freeform'

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const mainEl = el.closest('main') as HTMLElement | null

    const readViewport = (): void => {
      const nextW = el.clientWidth > 200 ? Math.round(el.clientWidth) : undefined
      let nextH: number | undefined
      if (mainEl && mainEl.clientHeight > 200) {
        const cs = window.getComputedStyle(mainEl)
        const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0)
        nextH = Math.max(480, Math.round(mainEl.clientHeight - padY))
      }
      setViewport((prev) => {
        const w = nextW ?? prev.w
        const h = nextH ?? prev.h
        return w === prev.w && h === prev.h ? prev : { w, h }
      })
    }

    readViewport()
    const ro = new ResizeObserver(readViewport)
    ro.observe(el)
    if (mainEl) ro.observe(mainEl)
    return () => ro.disconnect()
  }, [renderBranch])

  useEffect(() => {
    setSession(null)
    setGuides([])
  }, [tabId])

  useEffect(() => {
    if (!layoutEditMode) {
      setSession((prev) => (prev?.middleButton ? prev : null))
      setGuides([])
    }
  }, [layoutEditMode])

  // Keep middle-mouse drag smooth even when transitioning from flow -> freeform
  const resolvedRects = useMemo(
    () =>
      resolveEffectiveRects({
        widgets,
        viewport,
        uiScale,
        measuredUnscaledHeights: measuredHeights,
        collapsedConfig: config,
        activeSession: session
          ? { widgetId: session.widgetId, kind: session.kind, currentRect: session.currentRect }
          : null,
        getMinSize: (type) => {
          const m = WIDGET_REGISTRY[type]
          return { minW: m?.minW ?? 72, minH: m?.minH ?? 32 }
        }
      }),
    [widgets, viewport, uiScale, measuredHeights, config, session]
  )

  const sessionRef = useRef<ActiveSession | null>(null)
  sessionRef.current = session
  const widgetsRef = useRef(widgets)
  widgetsRef.current = widgets
  const resolvedRectsRef = useRef(resolvedRects)
  resolvedRectsRef.current = resolvedRects
  const viewportRef = useRef(viewport)
  viewportRef.current = viewport

  useEffect(() => {
    if (!session?.middleButton) return
    const onWinMove = (ev: PointerEvent): void => {
      const s = sessionRef.current
      if (!s || !s.middleButton) return
      const vp = viewportRef.current
      const dx = ev.clientX - s.startPointerX
      const dy = ev.clientY - s.startPointerY
      const curWidgets = widgetsRef.current
      const curResolved = resolvedRectsRef.current
      const others = curWidgets
        .filter((w) => w.id !== s.widgetId)
        .map((w) => {
          const existing = curResolved.get(w.id)
          if (existing) return existing
          const meta = WIDGET_REGISTRY[w.type]
          return projectWidgetRect(w, vp, uiScale, meta?.minW ?? 72, meta?.minH ?? 32)
        })
      const proposed: Rect = {
        ...s.startRect,
        x: s.startRect.x + dx,
        y: s.startRect.y + dy
      }
      const res = computeSnappedDrag(proposed, others, vp.w, snapEnabled, gridSize)
      setSession((prev) => (prev ? { ...prev, activated: true, currentRect: res.rect } : null))
      setGuides(res.guides)
    }
    const onWinUp = (): void => {
      const s = sessionRef.current
      if (!s || !s.middleButton) return
      setSession(null)
      setGuides([])
      const moved =
        s.currentRect.x !== s.startRect.x ||
        s.currentRect.y !== s.startRect.y ||
        s.currentRect.w !== s.startRect.w ||
        s.currentRect.h !== s.startRect.h
      if (!moved) return
      const vp = viewportRef.current
      const curList = widgetsRef.current
      const maxZ = curList.reduce((m, w) => Math.max(m, w.zIndex), 1)
      const next = curList
        .map((w) =>
          w.id === s.widgetId
            ? { ...commitRectToNormalized(w, s.currentRect, vp, 'drag'), zIndex: maxZ + 1 }
            : w
        )
        .sort((a, b) => a.zIndex - b.zIndex)
        .map((w, idx) => ({ ...w, zIndex: idx + 1 }))
      void updateTabWidgets(tabId, next, 'freeform')
    }
    window.addEventListener('pointermove', onWinMove)
    window.addEventListener('pointerup', onWinUp)
    window.addEventListener('pointercancel', onWinUp)
    return () => {
      window.removeEventListener('pointermove', onWinMove)
      window.removeEventListener('pointerup', onWinUp)
      window.removeEventListener('pointercancel', onWinUp)
    }
  }, [session?.middleButton, tabId, uiScale, snapEnabled, gridSize, updateTabWidgets])

  // Convert flow layout into freeform using live DOM rects when user middle-drags any element
  const startFlowMiddleDrag = (targetWidget: WidgetInstance, e: React.PointerEvent): void => {
    const container = containerRef.current
    if (!container) return
    const cRect = container.getBoundingClientRect()
    const vpW = Math.max(200, viewportRef.current.w || Math.round(cRect.width))
    const vpH = Math.max(480, viewportRef.current.h)
    let targetRect: Rect | null = null

    const measuredWidgets = widgets.map((w) => {
      const el = container.querySelector(`[data-flow-widget-id="${w.id}"]`) as HTMLElement | null
      if (!el) return w
      const r = el.getBoundingClientRect()
      const pxRect: Rect = {
        x: Math.max(0, Math.round(r.left - cRect.left)),
        y: Math.max(0, Math.round(r.top - cRect.top)),
        w: Math.max(60, Math.round(r.width)),
        h: Math.max(30, Math.round(r.height))
      }
      if (w.id === targetWidget.id) targetRect = pxRect
      const sizeMult = w.hasCustomSize ? 1 : Math.max(0.5, uiScale)
      return {
        ...w,
        nx: round5(pxRect.x / vpW),
        ny: round5(pxRect.y / vpH),
        nw: round5(pxRect.w / (vpW * sizeMult)),
        nh: isCollapsedServerBoard(w, config) ? w.nh : round5(pxRect.h / (vpH * sizeMult))
      }
    })

    const meta = WIDGET_REGISTRY[targetWidget.type]
    const startRect: Rect =
      targetRect ??
      projectWidgetRect(targetWidget, { w: vpW, h: vpH }, uiScale, meta?.minW ?? 72, meta?.minH ?? 32)

    void updateTabWidgets(tabId, measuredWidgets, 'freeform')
    setSession({
      kind: 'drag',
      widgetId: targetWidget.id,
      startPointerX: e.clientX,
      startPointerY: e.clientY,
      startRect,
      currentRect: startRect,
      activated: true,
      middleButton: true
    })
  }

  // --- FLOW MODE (adaptive layout with full double-click Inspector support) ---
  if (tabLayout.mode === 'flow' && !layoutEditMode) {
    if (widgets.length === 0) {
      return (
        <div
          ref={containerRef}
          className="max-w-4xl mx-auto py-16 flex flex-col items-center justify-center gap-3 text-xs text-slate-400"
        >
          {floatingAddButton}
          <span>Вкладка пуста — все элементы удалены.</span>
          <button
            type="button"
            onClick={() => void resetTabLayout(tabId)}
            className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/16 border border-white/15 text-white cursor-pointer flex items-center gap-1.5"
          >
            <RotateCcw className="w-3.5 h-3.5" /> Сбросить вкладку
          </button>
        </div>
      )
    }

    if (tabId === 'dashboard') {
      const routingModeW = widgets.find((w) => w.type === 'routing-mode-pill')
      const connectW = widgets.find((w) => w.type === 'connect-button')
      const activeInfoW = widgets.find((w) => w.type === 'active-server-info' || w.type === 'active-server-card')
      const speedBtnW = widgets.find((w) => w.type === 'action-speedtest-btn')
      const srvBtnW = widgets.find((w) => w.type === 'action-servers-btn')
      const metrics = widgets.filter((w) => w.type === 'metric-dl' || w.type === 'metric-ul' || w.type === 'metric-ping')
      const chartW = widgets.find((w) => w.type === 'traffic-chart')
      const coreIds = new Set(
        [routingModeW, connectW, activeInfoW, speedBtnW, srvBtnW, ...metrics, chartW]
          .filter(Boolean)
          .map((w) => w!.id)
      )
      const extraWidgets = widgets.filter((w) => !coreIds.has(w.id))

      return (
        <div
          ref={containerRef}
          className="w-full space-y-4"
          style={uiScale !== 1 ? { zoom: uiScale } : undefined}
        >
          {floatingAddButton}
          <div className="grid grid-cols-1 lg:grid-cols-[240px_1fr] 2xl:grid-cols-[280px_1fr] gap-5 items-start">
            {(routingModeW || connectW) && (
              <div className="flex flex-col items-center gap-2.5">
                {routingModeW && (
                  <FlowWidget
                    tabId={tabId}
                    widget={routingModeW}
                    visibility={getWidgetVisibility(routingModeW)}
                    onMiddleDragStart={startFlowMiddleDrag}
                    className="w-[216px] h-[38px]"
                  />
                )}
                {connectW && (
                  <FlowWidget
                    tabId={tabId}
                    widget={connectW}
                    visibility={getWidgetVisibility(connectW)}
                    onMiddleDragStart={startFlowMiddleDrag}
                    className="min-h-[260px] flex items-center justify-center"
                  />
                )}
              </div>
            )}
            <div className={`space-y-3 min-w-0 ${!connectW && !routingModeW ? 'lg:col-span-2' : ''}`}>
              {(activeInfoW || speedBtnW || srvBtnW) && (
                <div className="flex flex-wrap items-stretch gap-2">
                  {activeInfoW && (
                    <FlowWidget
                      tabId={tabId}
                      widget={activeInfoW}
                      visibility={getWidgetVisibility(activeInfoW)}
                      onMiddleDragStart={startFlowMiddleDrag}
                      className="flex-1 min-w-[220px]"
                    />
                  )}
                  {speedBtnW && (
                    <FlowWidget
                      tabId={tabId}
                      widget={speedBtnW}
                      visibility={getWidgetVisibility(speedBtnW)}
                      onMiddleDragStart={startFlowMiddleDrag}
                      className="w-[104px] min-h-[48px] self-center"
                    />
                  )}
                  {srvBtnW && (
                    <FlowWidget
                      tabId={tabId}
                      widget={srvBtnW}
                      visibility={getWidgetVisibility(srvBtnW)}
                      onMiddleDragStart={startFlowMiddleDrag}
                      className="w-[112px] min-h-[48px] self-center"
                    />
                  )}
                </div>
              )}

              {metrics.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {metrics.map((m) => (
                    <FlowWidget
                      key={m.id}
                      tabId={tabId}
                      widget={m}
                      visibility={getWidgetVisibility(m)}
                      onMiddleDragStart={startFlowMiddleDrag}
                      className="min-h-[90px]"
                    />
                  ))}
                </div>
              )}

              {chartW && (
                <FlowWidget
                  tabId={tabId}
                  widget={chartW}
                  visibility={getWidgetVisibility(chartW)}
                  onMiddleDragStart={startFlowMiddleDrag}
                  className="h-[156px] xl:h-[210px]"
                />
              )}
            </div>
          </div>

          {extraWidgets.length > 0 && (
            <div className="flex flex-wrap gap-2.5">
              {extraWidgets.map((ew) => (
                <FlowWidget
                  key={ew.id}
                  tabId={tabId}
                  widget={ew}
                  visibility={getWidgetVisibility(ew)}
                  onMiddleDragStart={startFlowMiddleDrag}
                  className={
                    ew.type === 'server-pill'
                      ? 'w-[208px] h-[46px]'
                      : 'min-w-[220px] flex-1 max-w-[340px]'
                  }
                />
              ))}
            </div>
          )}
        </div>
      )
    }

    // Other tabs (servers, rules, speed, extras) in atomic flow mode
    const headerW = widgets.find((w) => w.type === 'page-header')
    const topActionW = widgets.find((w) => w.type === 'servers-actions' || w.type === 'speed-controls')
    const guardW = widgets.find((w) => w.type === 'extras-guard-card')
    const rlW = widgets.find((w) => w.type === 'extras-rl-card')
    const consumed = new Set([headerW, topActionW].filter(Boolean).map((w) => w!.id))
    const pairExtras = tabId === 'extras' && guardW && rlW
    if (pairExtras) {
      consumed.add(guardW.id)
      consumed.add(rlW.id)
    }
    const rest = widgets.filter((w) => !consumed.has(w.id))

    return (
      <div
        ref={containerRef}
        className="w-full space-y-4"
        style={uiScale !== 1 ? { zoom: uiScale } : undefined}
      >
        {floatingAddButton}
        {(headerW || topActionW) && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            {headerW && (
              <FlowWidget
                tabId={tabId}
                widget={headerW}
                visibility={getWidgetVisibility(headerW)}
                onMiddleDragStart={startFlowMiddleDrag}
                className="flex-1 min-w-[240px]"
              />
            )}
            {topActionW && (
              <FlowWidget
                tabId={tabId}
                widget={topActionW}
                visibility={getWidgetVisibility(topActionW)}
                onMiddleDragStart={startFlowMiddleDrag}
                className="shrink-0"
              />
            )}
          </div>
        )}

        {rest.map((w) => (
          <FlowWidget
            key={w.id}
            tabId={tabId}
            widget={w}
            visibility={getWidgetVisibility(w)}
            onMiddleDragStart={startFlowMiddleDrag}
            className={
              w.type === 'traffic-chart'
                ? 'h-[156px]'
                : w.type === 'server-pill'
                  ? 'inline-block w-[208px] h-[46px] mr-2'
                  : ''
            }
          />
        ))}

        {pairExtras && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <FlowWidget
              tabId={tabId}
              widget={guardW}
              visibility={getWidgetVisibility(guardW)}
              onMiddleDragStart={startFlowMiddleDrag}
            />
            <FlowWidget
              tabId={tabId}
              widget={rlW}
              visibility={getWidgetVisibility(rlW)}
              onMiddleDragStart={startFlowMiddleDrag}
            />
          </div>
        )}
      </div>
    )
  }

  // --- FREEFORM / EDIT MODE (Normalized 2D Viewport Projection + Auto-Height & Push-Down) ---
  const getVisualRect = (w: WidgetInstance): Rect => {
    if (session && session.widgetId === w.id) return session.currentRect
    const resolved = resolvedRects.get(w.id)
    if (resolved) return resolved
    const meta = WIDGET_REGISTRY[w.type]
    return projectWidgetRect(w, viewport, uiScale, meta?.minW ?? 72, meta?.minH ?? 32)
  }

  const startDrag = (w: WidgetInstance, e: React.PointerEvent): void => {
    if (e.button !== 0) return
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    const startRect = getVisualRect(w)
    setSelectedWidgetId(w.id)
    setSession({
      kind: 'drag',
      widgetId: w.id,
      startPointerX: e.clientX,
      startPointerY: e.clientY,
      startRect,
      currentRect: startRect,
      activated: false
    })
  }

  const startMiddleDrag = (w: WidgetInstance, e: React.PointerEvent): void => {
    if (e.button !== 1) return
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    const startRect = getVisualRect(w)
    setSession({
      kind: 'drag',
      widgetId: w.id,
      startPointerX: e.clientX,
      startPointerY: e.clientY,
      startRect,
      currentRect: startRect,
      activated: true,
      middleButton: true
    })
  }

  const startResize = (w: WidgetInstance, handle: ResizeHandle, e: React.PointerEvent): void => {
    if (e.button !== 0) return
    e.preventDefault()
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    const startRect = getVisualRect(w)
    setSelectedWidgetId(w.id)
    setSession({
      kind: 'resize',
      widgetId: w.id,
      handle,
      startPointerX: e.clientX,
      startPointerY: e.clientY,
      startRect,
      currentRect: startRect,
      activated: true
    })
  }

  const handlePointerMove = (e: React.PointerEvent): void => {
    if (!session || session.middleButton || !layoutEditMode) return
    const dx = e.clientX - session.startPointerX
    const dy = e.clientY - session.startPointerY

    if (session.kind === 'drag') {
      if (!session.activated && Math.hypot(dx, dy) < 4) return
      const others = widgets
        .filter((w) => w.id !== session.widgetId)
        .map((w) => getVisualRect(w))
      const proposed: Rect = {
        ...session.startRect,
        x: session.startRect.x + dx,
        y: session.startRect.y + dy
      }
      const res = computeSnappedDrag(proposed, others, viewport.w, snapEnabled, gridSize)
      setSession({ ...session, activated: true, currentRect: res.rect })
      setGuides(res.guides)
    } else if (session.kind === 'resize' && session.handle) {
      const target = widgets.find((w) => w.id === session.widgetId)
      const meta = target ? WIDGET_REGISTRY[target.type] : null
      const effectiveMinH =
        target && isCollapsedServerBoard(target, config)
          ? session.startRect.h
          : target && isAutoHeightWidget(target.type)
            ? 44
            : (meta?.minH ?? 32)
      const nextRect = computeSnappedResize(
        session.startRect,
        session.handle,
        dx,
        dy,
        meta?.minW ?? 72,
        effectiveMinH,
        viewport.w,
        snapEnabled,
        gridSize
      )
      setSession({ ...session, currentRect: nextRect })
      setGuides([])
    }
  }

  const handlePointerUp = (): void => {
    if (!session || session.middleButton) return
    const { widgetId, kind, handle, currentRect, startRect } = session
    setSession(null)
    setGuides([])

    const moved =
      currentRect.x !== startRect.x ||
      currentRect.y !== startRect.y ||
      currentRect.w !== startRect.w ||
      currentRect.h !== startRect.h
    if (!moved) return

    const isHorizontalOnlyResize = kind === 'resize' && (handle === 'w' || handle === 'e')
    const maxZ = widgets.reduce((m, w) => Math.max(m, w.zIndex), 1)
    const next = widgets
      .map((w) => {
        if (w.id !== widgetId) return w
        const committed = commitRectToNormalized(w, currentRect, viewport, kind)
        let nextNh = committed.nh
        let nextHasCustomHeight = w.hasCustomHeight

        if (kind === 'resize' && isAutoHeightWidget(w.type)) {
          if (isCollapsedServerBoard(w, config) || isHorizontalOnlyResize) {
            nextNh = w.nh
          } else {
            const rawH = measuredHeights[w.id]
            const naturalH =
              rawH && rawH > 0 ? Math.ceil(rawH * getReflowContentScale(w, uiScale)) : 0
            // Если пользователь сжал авто-виджет ниже реального контента — фиксируем лимит со скроллом;
            // если растянул обратно до/больше контента — снова авто-подгонка без пустого хвоста.
            nextHasCustomHeight = naturalH > 0 && currentRect.h < naturalH - 4
          }
        }

        return {
          ...committed,
          nh: nextNh,
          ...(nextHasCustomHeight !== undefined ? { hasCustomHeight: nextHasCustomHeight } : {}),
          zIndex: maxZ + 1
        }
      })
      .sort((a, b) => a.zIndex - b.zIndex)
      .map((w, idx) => ({ ...w, zIndex: idx + 1 }))
    void updateTabWidgets(tabId, next, 'freeform')
  }

  const minHeight = Math.max(
    Math.max(460, viewport.h - (layoutEditMode ? 8 : 0)),
    ...widgets.map((w) => {
      const r = getVisualRect(w)
      return r.y + r.h + 48
    })
  )

  return (
    <div
      ref={containerRef}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget && layoutEditMode) {
          setSelectedWidgetId(null)
        }
      }}
      style={{
        minHeight,
        backgroundImage:
          layoutEditMode && snapEnabled
            ? 'radial-gradient(rgba(255,255,255,0.14) 1px, transparent 1px)'
            : undefined,
        backgroundSize: layoutEditMode && snapEnabled ? `${gridSize}px ${gridSize}px` : undefined
      }}
      className={`relative w-full rounded-2xl transition-colors ${
        layoutEditMode ? 'border border-dashed border-white/15 bg-black/15 mt-2' : ''
      }`}
    >
      {floatingAddButton}
      {/* Neon Alignment Guide Lines (also shown during middle-mouse quick drag) */}
      {(layoutEditMode || session?.middleButton) &&
        guides.map((g, i) =>
          g.orientation === 'v' ? (
            <div
              key={`v-${i}`}
              style={{ left: g.pos }}
              className="absolute top-0 bottom-0 w-px z-50 pointer-events-none bg-[var(--acc)] shadow-[0_0_8px_var(--acc)]"
            />
          ) : (
            <div
              key={`h-${i}`}
              style={{ top: g.pos }}
              className="absolute left-0 right-0 h-px z-50 pointer-events-none bg-[var(--acc)] shadow-[0_0_8px_var(--acc)]"
            />
          )
        )}

      {widgets.map((w) => {
        const rect = getVisualRect(w)
        const autoH = isAutoHeightWidget(w.type)
        const collapsed = isCollapsedServerBoard(w, config)
        const rawMeasured = measuredHeights[w.id]
        const isCapped = Boolean(
          autoH &&
            w.hasCustomHeight &&
            !collapsed &&
            rawMeasured &&
            rawMeasured * getReflowContentScale(w, uiScale) > rect.h + 2
        )
        return (
          <WidgetFrame
            key={w.id}
            tabId={tabId}
            widget={w}
            rect={rect}
            uiScale={uiScale}
            editMode={layoutEditMode}
            selected={selectedWidgetId === w.id}
            dragging={session?.widgetId === w.id && session.activated}
            lockVerticalResize={collapsed}
            autoHeight={autoH}
            isCappedHeight={isCapped}
            visibility={getWidgetVisibility(w)}
            onMeasureHeight={handleMeasureHeight}
            onSelect={() => setSelectedWidgetId(w.id)}
            onStartDrag={(e) => startDrag(w, e)}
            onStartMiddleDrag={(e) => startMiddleDrag(w, e)}
            onStartResize={(handle, e) => startResize(w, handle, e)}
            onDelete={() => void deleteWidget(tabId, w.id)}
          />
        )
      })}

      {widgets.length === 0 && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-xs text-slate-400">
          <span>Вкладка пуста — нажмите «+ Виджет» сверху, чтобы добавить элементы</span>
          <button
            type="button"
            onClick={() => void resetTabLayout(tabId)}
            className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/16 border border-white/15 text-white cursor-pointer flex items-center gap-1.5"
          >
            <RotateCcw className="w-3.5 h-3.5" /> Сбросить вкладку
          </button>
        </div>
      )}
    </div>
  )
}
