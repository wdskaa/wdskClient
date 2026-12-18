import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { X, RotateCcw, Trash2, Pin, Check, Sparkles, GripHorizontal, Ungroup, ImagePlus, Eye, AlertTriangle } from 'lucide-react'
import type { EditableTabId, WidgetStyleOverrides } from '../../../shared/types/layout'
import { toggleVpnVisibilityFlag } from '../../../shared/widgetVisibility'
import { getActiveProfile, useAppStore } from '../../store/useAppStore'
import { EXPLODABLE_WIDGET_TYPES } from '../../layout/widgetRegistry'
import { detectWallpaperType, getFileBasename } from '../../services/mediaHistory'
import { TogglePill } from '../common/TogglePill'
import { SlidingSegmentedControl } from '../common/SlidingSegmentedControl'

const COLOR_PRESETS = ['#ffffff', '#22d3ee', '#a855f7', '#34d399', '#fbbf24', '#fb7185']
const BG_PRESETS = ['#0c101c', '#111827', '#1e1b4b', '#172554', '#052e16', '#3b0764']
const RADIUS_PRESETS = [0, 8, 16, 24]
const FONT_PRESETS = [
  { label: '0.85×', val: 0.85 },
  { label: '1×', val: 1 },
  { label: '1.15×', val: 1.15 },
  { label: '1.3×', val: 1.3 }
]

const TAB_DEFAULT_NAMES: Record<EditableTabId, string> = {
  dashboard: 'Главная',
  servers: 'Серверы',
  rules: 'Сайты и Игры',
  speed: 'Тест скорости',
  extras: 'Доп. функции'
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v))
}

export const InspectorPopover: React.FC = () => {
  const target = useAppStore((s) => s.inspectorTarget)
  const closeInspector = useAppStore((s) => s.closeInspector)
  const config = useAppStore((s) => s.config)
  const servers = useAppStore((s) => s.servers)
  const updateWidget = useAppStore((s) => s.updateWidget)
  const deleteWidget = useAppStore((s) => s.deleteWidget)
  const explodeWidget = useAppStore((s) => s.explodeWidget)
  const updateSidebarLayout = useAppStore((s) => s.updateSidebarLayout)
  const updateServerCustomization = useAppStore((s) => s.updateServerCustomization)
  const pinServerPillToDashboard = useAppStore((s) => s.pinServerPillToDashboard)

  const popRef = useRef<HTMLDivElement | null>(null)
  const userDraggedRef = useRef(false)
  const lastTargetKeyRef = useRef('')
  const dragStateRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null)
  const [pos, setPos] = useState<{ x: number; y: number }>({ x: -9999, y: -9999 })
  const [pinnedFeedback, setPinnedFeedback] = useState(false)

  const targetKey = !target
    ? ''
    : target.kind === 'widget'
      ? `w:${target.tabId}:${target.widgetId}`
      : target.kind === 'server'
        ? `s:${target.serverId}`
        : `t:${target.tabId}`

  useEffect(() => {
    setPinnedFeedback(false)
  }, [targetKey])

  // Smart viewport positioning (reset drag state synchronously when targetKey changes)
  useLayoutEffect(() => {
    if (lastTargetKeyRef.current !== targetKey) {
      lastTargetKeyRef.current = targetKey
      userDraggedRef.current = false
    }
    if (!target || !popRef.current || userDraggedRef.current) return
    const rect = popRef.current.getBoundingClientRect()
    const popW = rect.width || 296
    const popH = rect.height || 360
    const vw = window.innerWidth
    const vh = window.innerHeight
    const a = target.anchor
    const gap = 10

    let x = a.right + gap
    let y = a.top

    if (x + popW > vw - 12) {
      if (a.left - popW - gap >= 12) {
        x = a.left - popW - gap
      } else {
        x = a.left
        if (a.bottom + popH + gap <= vh - 12) {
          y = a.bottom + gap
        } else {
          y = a.top - popH - gap
        }
      }
    }

    x = clamp(x, 12, Math.max(12, vw - popW - 12))
    y = clamp(y, 50, Math.max(50, vh - popH - 12))
    setPos({ x: Math.round(x), y: Math.round(y) })
  }, [target, targetKey])

  // Close on outside mousedown or Escape, and keep inside viewport on resize
  useEffect(() => {
    if (!target) return
    const onDown = (e: MouseEvent): void => {
      if (popRef.current && !popRef.current.contains(e.target as Node)) {
        closeInspector()
      }
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopImmediatePropagation()
        closeInspector()
      }
    }
    const onResize = (): void => {
      if (!popRef.current) return
      const rect = popRef.current.getBoundingClientRect()
      setPos((prev) => ({
        x: Math.round(clamp(prev.x, 12, Math.max(12, window.innerWidth - rect.width - 12))),
        y: Math.round(clamp(prev.y, 48, Math.max(48, window.innerHeight - rect.height - 12)))
      }))
    }
    window.addEventListener('mousedown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('resize', onResize)
    }
  }, [target, closeInspector])

  // Header drag handlers
  const handleHeaderPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return
    if ((e.target as HTMLElement).closest('button')) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    dragStateRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: pos.x,
      origY: pos.y
    }
  }

  const handleHeaderPointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    const ds = dragStateRef.current
    if (!ds || !popRef.current) return
    const rect = popRef.current.getBoundingClientRect()
    const nx = clamp(ds.origX + (e.clientX - ds.startX), 12, Math.max(12, window.innerWidth - rect.width - 12))
    const ny = clamp(ds.origY + (e.clientY - ds.startY), 48, Math.max(48, window.innerHeight - rect.height - 12))
    userDraggedRef.current = true
    setPos({ x: Math.round(nx), y: Math.round(ny) })
  }

  const handleHeaderPointerUp = (): void => {
    dragStateRef.current = null
  }

  if (!target) return null

  const profile = getActiveProfile(config)

  // --- WIDGET INSPECTOR ---
  if (target.kind === 'widget') {
    const widget = profile.tabs[target.tabId]?.widgets.find((w) => w.id === target.widgetId)
    if (!widget) return null

    const style = widget.style ?? {}
    const patchStyle = (next: Partial<WidgetStyleOverrides>): void => {
      const merged: WidgetStyleOverrides = { ...style, ...next }
      if (!merged.textColor) delete merged.textColor
      if (!merged.accentColor) delete merged.accentColor
      if (!merged.bgColor) delete merged.bgColor
      if (!merged.frameless) delete merged.frameless
      void updateWidget(target.tabId, widget.id, { style: merged })
    }

    const supportsSubtitle =
      widget.type === 'page-header' || widget.type === 'connect-button' || widget.type === 'connect-status-text'
    const canExplode = EXPLODABLE_WIDGET_TYPES.has(widget.type)
    const vpnVis = widget.vpnVisibility
    const vpnVisEnabled = Boolean(vpnVis?.enabled)
    const showWhenOff = vpnVis?.showWhenDisconnected ?? true
    const showWhenOn = vpnVis?.showWhenConnected ?? true
    const isConnectWidget = widget.type === 'connect-button' || widget.type === 'connect-orb-only'

    return createPortal(
      <div
        ref={popRef}
        style={{ left: pos.x, top: pos.y }}
        onMouseDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        className="wdsk-surface-overlay wdsk-modal-spring fixed z-[9950] w-[296px] max-h-[calc(100vh-64px)] overflow-y-auto rounded-2xl text-white p-3.5 space-y-3"
      >
        {/* Draggable Header */}
        <div
          onPointerDown={handleHeaderPointerDown}
          onPointerMove={handleHeaderPointerMove}
          onPointerUp={handleHeaderPointerUp}
          onPointerCancel={handleHeaderPointerUp}
          title="Потяните, чтобы переместить окно"
          className="flex items-center justify-between gap-2 pb-1.5 border-b border-white/12 cursor-grab active:cursor-grabbing select-none"
        >
          <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
            <GripHorizontal className="w-3.5 h-3.5 text-slate-400" />
            <Sparkles className="w-3.5 h-3.5 accent-text" />
            <span>Настройка элемента</span>
          </div>
          <button
            type="button"
            onClick={closeInspector}
            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Text / Title */}
        <div className="space-y-2">
          <div>
            <label className="block text-[10px] uppercase tracking-wider text-slate-300/80 mb-1">
              Название / текст
            </label>
            <input
              type="text"
              value={widget.customTitle ?? ''}
              onChange={(e) =>
                void updateWidget(target.tabId, widget.id, { customTitle: e.target.value })
              }
              placeholder="По умолчанию..."
              className="w-full bg-black/40 border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-slate-400 focus:outline-none focus:border-[var(--acc)]"
            />
          </div>

          {supportsSubtitle && (
            <div>
              <label className="block text-[10px] uppercase tracking-wider text-slate-300/80 mb-1">
                Подзаголовок
              </label>
              <input
                type="text"
                value={widget.customSubtitle ?? ''}
                onChange={(e) =>
                  void updateWidget(target.tabId, widget.id, { customSubtitle: e.target.value })
                }
                placeholder="По умолчанию..."
                className="w-full bg-black/40 border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-slate-400 focus:outline-none focus:border-[var(--acc)]"
              />
            </div>
          )}
        </div>

        {/* Widget-specific props: server-pill */}
        {widget.type === 'server-pill' && (
          <div className="space-y-2 pt-2 border-t border-white/10">
            <label className="block text-[10px] uppercase tracking-wider text-slate-300/80">
              Привязанный сервер
            </label>
            <select
              value={widget.props?.serverId ?? ''}
              onChange={(e) =>
                void updateWidget(target.tabId, widget.id, {
                  props: { ...widget.props, serverId: e.target.value || undefined }
                })
              }
              className="w-full bg-black/55 border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none"
            >
              <option value="">Выберите сервер...</option>
              {servers.map((s) => (
                <option key={s.id} value={s.id}>
                  {config.serverCustomizations?.[s.id]?.customName || s.name}
                </option>
              ))}
            </select>
            <div className="flex items-center justify-between text-xs text-slate-200">
              <span>Показывать пинг</span>
              <TogglePill
                checked={widget.props?.showPing ?? true}
                onChange={(v) =>
                  void updateWidget(target.tabId, widget.id, { props: { ...widget.props, showPing: v } })
                }
              />
            </div>
            <div className="flex items-center justify-between text-xs text-slate-200">
              <span>Показывать протокол</span>
              <TogglePill
                checked={widget.props?.showProtocol ?? false}
                onChange={(v) =>
                  void updateWidget(target.tabId, widget.id, { props: { ...widget.props, showProtocol: v } })
                }
              />
            </div>
          </div>
        )}

        {/* Widget-specific props: quick-server-picker */}
        {widget.type === 'quick-server-picker' && (
          <div className="space-y-1.5 pt-2 border-t border-white/10">
            <div className="text-[10px] uppercase tracking-wider text-slate-300/80">
              Серверы в списке (пусто = первые 4)
            </div>
            <div className="max-h-32 overflow-y-auto space-y-1 pr-1">
              {servers.map((srv) => {
                const selectedIds = widget.props?.serverIds ?? []
                const checked = selectedIds.includes(srv.id)
                return (
                  <label
                    key={srv.id}
                    className="flex items-center gap-2 px-2 py-1 rounded-lg hover:bg-white/8 text-[11px] text-slate-200 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => {
                        const next = checked
                          ? selectedIds.filter((id) => id !== srv.id)
                          : [...selectedIds, srv.id]
                        void updateWidget(target.tabId, widget.id, { props: { ...widget.props, serverIds: next } })
                      }}
                    />
                    <span className="truncate">
                      {config.serverCustomizations?.[srv.id]?.customName || srv.name}
                    </span>
                  </label>
                )
              })}
            </div>
          </div>
        )}

        {/* Custom Media Widget controls (replace file + dual OFF/ON mode + Cover/Contain fit) */}
        {widget.type === 'custom-media' && (
          <div className="space-y-2.5 pt-2 border-t border-white/10">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] uppercase tracking-wider text-slate-300/80">
                  {widget.props?.dualModeEnabled ? 'Медиа при выкл. VPN (OFF)' : 'Медиафайл'}
                </span>
                <span className="text-[10px] text-slate-400 truncate max-w-[130px]">
                  {widget.props?.mediaPath ? getFileBasename(widget.props.mediaPath) : 'Не выбран'}
                </span>
              </div>
              <button
                type="button"
                onClick={async () => {
                  const filePath = await window.wdsk.config.pickMediaFile('wallpaper')
                  if (!filePath) return
                  const mediaType = detectWallpaperType(filePath)
                  await updateWidget(target.tabId, widget.id, {
                    props: { ...widget.props, mediaPath: filePath, mediaType }
                  })
                }}
                className="w-full py-1.5 px-3 rounded-xl text-xs font-medium bg-white/10 hover:bg-white/18 border border-white/15 text-white cursor-pointer flex items-center justify-center gap-1.5 transition"
              >
                <ImagePlus className="w-3.5 h-3.5 accent-text" />
                <span>
                  {widget.props?.dualModeEnabled ? 'Выбрать файл (OFF)' : 'Заменить фото / GIF / видео'}
                </span>
              </button>
            </div>

            {/* Dual-state media toggle (OFF / ON) */}
            <div className="rounded-xl bg-white/[0.03] border border-white/10 p-2 space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs text-slate-200">
                <span>Смена медиа по статусу VPN</span>
                <TogglePill
                  checked={Boolean(widget.props?.dualModeEnabled)}
                  onChange={(v) =>
                    void updateWidget(target.tabId, widget.id, {
                      props: { ...widget.props, dualModeEnabled: v }
                    })
                  }
                />
              </div>

              <div
                aria-hidden={!widget.props?.dualModeEnabled}
                inert={!widget.props?.dualModeEnabled ? true : undefined}
                className={`grid transition-[grid-template-rows,opacity] duration-250 ease-out ${
                  widget.props?.dualModeEnabled
                    ? 'grid-rows-[1fr] opacity-100'
                    : 'grid-rows-[0fr] opacity-0 pointer-events-none'
                }`}
              >
                <div className="overflow-hidden min-h-0 space-y-1.5 pt-1 border-t border-white/8">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] uppercase tracking-wider text-slate-300/80">
                      Медиа при вкл. VPN (ON)
                    </span>
                    <div className="flex items-center gap-1 min-w-0">
                      <span className="text-[10px] text-slate-400 truncate max-w-[110px]">
                        {widget.props?.connectedMediaPath
                          ? getFileBasename(widget.props.connectedMediaPath)
                          : 'Не выбран'}
                      </span>
                      {widget.props?.connectedMediaPath && (
                        <button
                          type="button"
                          onClick={() =>
                            void updateWidget(target.tabId, widget.id, {
                              props: {
                                ...widget.props,
                                connectedMediaPath: undefined,
                                connectedMediaType: undefined
                              }
                            })
                          }
                          title="Убрать файл ON"
                          className="p-0.5 rounded text-slate-400 hover:text-rose-300 hover:bg-rose-500/15 cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      const filePath = await window.wdsk.config.pickMediaFile('wallpaper')
                      if (!filePath) return
                      const connectedMediaType = detectWallpaperType(filePath)
                      await updateWidget(target.tabId, widget.id, {
                        props: {
                          ...widget.props,
                          dualModeEnabled: true,
                          connectedMediaPath: filePath,
                          connectedMediaType
                        }
                      })
                    }}
                    className="w-full py-1.5 px-3 rounded-xl text-xs font-medium bg-[rgba(var(--acc-rgb),0.16)] hover:bg-[rgba(var(--acc-rgb),0.26)] border border-[rgba(var(--acc-rgb),0.42)] text-white cursor-pointer flex items-center justify-center gap-1.5 transition"
                  >
                    <ImagePlus className="w-3.5 h-3.5 accent-text" />
                    <span>Выбрать файл (ON)</span>
                  </button>
                </div>
              </div>
            </div>

            <div>
              <div className="text-[10px] uppercase tracking-wider text-slate-300/80 mb-1">
                Заполнение
              </div>
              <SlidingSegmentedControl
                options={[
                  { id: 'cover' as const, label: 'Обрезать (Cover)' },
                  { id: 'contain' as const, label: 'Целиком (Contain)' }
                ]}
                value={widget.props?.objectFit === 'contain' ? 'contain' : 'cover'}
                onChange={(fit) =>
                  void updateWidget(target.tabId, widget.id, {
                    props: { ...widget.props, objectFit: fit }
                  })
                }
              />
            </div>
          </div>
        )}

        {/* Universal VPN Activity State Visibility (available for ALL widgets) */}
        <div className="pt-2 border-t border-white/10">
          <div className="rounded-xl bg-white/[0.03] border border-white/10 p-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs text-slate-200">
              <div className="flex items-center gap-1.5 min-w-0">
                <Eye className="w-3.5 h-3.5 accent-text shrink-0" />
                <span className="truncate font-medium">Состояние активности (VPN)</span>
              </div>
              <TogglePill
                checked={vpnVisEnabled}
                onChange={(enabled) =>
                  void updateWidget(target.tabId, widget.id, {
                    vpnVisibility: {
                      enabled,
                      showWhenDisconnected: showWhenOff,
                      showWhenConnected: showWhenOn
                    }
                  })
                }
              />
            </div>

            <div
              aria-hidden={!vpnVisEnabled}
              inert={!vpnVisEnabled ? true : undefined}
              className={`grid transition-[grid-template-rows,opacity] duration-250 ease-out ${
                vpnVisEnabled
                  ? 'grid-rows-[1fr] opacity-100'
                  : 'grid-rows-[0fr] opacity-0 pointer-events-none'
              }`}
            >
              <div className="overflow-hidden min-h-0 space-y-2 pt-2 border-t border-white/8">
                <div className="flex items-center justify-between gap-2 text-[11.5px] text-slate-200">
                  <span>При выкл. VPN (OFF)</span>
                  <TogglePill
                    checked={showWhenOff}
                    onChange={(v) =>
                      void updateWidget(target.tabId, widget.id, {
                        vpnVisibility: toggleVpnVisibilityFlag(vpnVis, 'showWhenDisconnected', v)
                      })
                    }
                  />
                </div>
                <div className="flex items-center justify-between gap-2 text-[11.5px] text-slate-200">
                  <span>При вкл. VPN (ON)</span>
                  <TogglePill
                    checked={showWhenOn}
                    onChange={(v) =>
                      void updateWidget(target.tabId, widget.id, {
                        vpnVisibility: toggleVpnVisibilityFlag(vpnVis, 'showWhenConnected', v)
                      })
                    }
                  />
                </div>
                <div className="text-[10px] text-slate-400 leading-snug">
                  Скрытые элементы остаются полупрозрачными в редакторе раскладки.
                </div>
                {isConnectWidget && !showWhenOff && (
                  <div className="flex items-start gap-1.5 p-2 rounded-lg bg-amber-500/12 border border-amber-400/35 text-[10.5px] text-amber-200 leading-snug">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-300 shrink-0 mt-0.5" />
                    <span>
                      Кнопка скрыта при выкл. VPN — запускайте туннель через трей, хоткей или другой виджет.
                    </span>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Style overrides */}
        <div className="space-y-2.5 pt-2 border-t border-white/10">
          <div className="flex items-center justify-between text-xs text-slate-200">
            <span>Без рамки / борда</span>
            <TogglePill
              checked={Boolean(style.frameless)}
              onChange={(v) => patchStyle({ frameless: v })}
            />
          </div>

          {/* Animated Floating / Explode Mode (appears smoothly when frameless is ON) */}
          {canExplode && (
            <div
              className={`grid transition-[grid-template-rows,opacity] duration-250 ease-out ${
                style.frameless ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
              }`}
            >
              <div className="overflow-hidden min-h-0">
                <button
                  type="button"
                  onClick={() => void explodeWidget(target.tabId, widget.id)}
                  className="w-full py-2 px-3 rounded-xl text-xs font-semibold bg-[rgba(var(--acc-rgb),0.18)] hover:bg-[rgba(var(--acc-rgb),0.3)] border border-[rgba(var(--acc-rgb),0.48)] text-white cursor-pointer flex items-center justify-center gap-1.5 transition"
                >
                  <Ungroup className="w-3.5 h-3.5 accent-text" />
                  <span>Плавающий режим (разделить)</span>
                </button>
              </div>
            </div>
          )}

          {/* Text Color */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <span className="text-[10px] uppercase tracking-wider text-slate-300/80">Цвет текста</span>
              {style.textColor && (
                <button
                  type="button"
                  onClick={() => patchStyle({ textColor: undefined })}
                  className="text-[10px] text-slate-300 hover:text-white cursor-pointer"
                >
                  сброс
                </button>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              {COLOR_PRESETS.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  onClick={() => patchStyle({ textColor: hex })}
                  style={{ backgroundColor: hex }}
                  className={`w-5 h-5 rounded-full border cursor-pointer transition ${
                    style.textColor === hex ? 'border-white scale-110' : 'border-white/25'
                  }`}
                />
              ))}
              <input
                type="color"
                value={style.textColor || '#ffffff'}
                onChange={(e) => patchStyle({ textColor: e.target.value })}
                className="w-6 h-5 bg-transparent border-0 cursor-pointer"
                title="Свой цвет текста"
              />
            </div>
          </div>

          {/* Accent Color */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <span className="text-[10px] uppercase tracking-wider text-slate-300/80">Цвет акцента</span>
              {style.accentColor && (
                <button
                  type="button"
                  onClick={() => patchStyle({ accentColor: undefined })}
                  className="text-[10px] text-slate-300 hover:text-white cursor-pointer"
                >
                  сброс
                </button>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              {COLOR_PRESETS.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  onClick={() => patchStyle({ accentColor: hex })}
                  style={{ backgroundColor: hex }}
                  className={`w-5 h-5 rounded-full border cursor-pointer transition ${
                    style.accentColor === hex ? 'border-white scale-110' : 'border-white/25'
                  }`}
                />
              ))}
              <input
                type="color"
                value={style.accentColor || '#22d3ee'}
                onChange={(e) => patchStyle({ accentColor: e.target.value })}
                className="w-6 h-5 bg-transparent border-0 cursor-pointer"
                title="Свой акцент"
              />
            </div>
          </div>

          {/* Background Color & Opacity */}
          {!style.frameless && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[10px] uppercase tracking-wider text-slate-300/80">
                  Фон и прозрачность ({style.bgOpacity ?? config.theme.surface.cardOpacity}%)
                </span>
                {(style.bgColor || style.bgOpacity !== undefined) && (
                  <button
                    type="button"
                    onClick={() => patchStyle({ bgColor: undefined, bgOpacity: undefined })}
                    className="text-[10px] text-slate-300 hover:text-white cursor-pointer"
                  >
                    сброс
                  </button>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                {BG_PRESETS.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    onClick={() => patchStyle({ bgColor: hex })}
                    style={{ backgroundColor: hex }}
                    className={`w-5 h-5 rounded-md border cursor-pointer ${
                      style.bgColor === hex ? 'border-white scale-110' : 'border-white/25'
                    }`}
                  />
                ))}
                <input
                  type="color"
                  value={style.bgColor || '#0c101c'}
                  onChange={(e) => patchStyle({ bgColor: e.target.value })}
                  className="w-6 h-5 bg-transparent border-0 cursor-pointer"
                />
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={style.bgOpacity ?? config.theme.surface.cardOpacity}
                onChange={(e) => patchStyle({ bgOpacity: Number(e.target.value) })}
                className="w-full"
              />
            </div>
          )}

          {/* Border Radius & Font Scale */}
          <div className="grid grid-cols-2 gap-2">
            <div>
              <div className="text-[10px] uppercase tracking-wider text-slate-300/80 mb-1">Скругление</div>
              <div className="flex gap-1">
                {RADIUS_PRESETS.map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => patchStyle({ borderRadius: r })}
                    className={`flex-1 py-1 rounded text-[10px] font-mono border cursor-pointer ${
                      (style.borderRadius ?? 16) === r
                        ? 'bg-[rgba(var(--acc-rgb),0.24)] border-[var(--acc)] text-white'
                        : 'bg-white/6 border-white/10 text-slate-300 hover:text-white'
                    }`}
                  >
                    {r}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-slate-300/80 mb-1">Шрифт</div>
              <div className="flex gap-1">
                {FONT_PRESETS.map((f) => (
                  <button
                    key={f.val}
                    type="button"
                    onClick={() => patchStyle({ fontScale: f.val })}
                    className={`flex-1 py-1 rounded text-[10px] font-mono border cursor-pointer ${
                      (style.fontScale ?? 1) === f.val
                        ? 'bg-[rgba(var(--acc-rgb),0.24)] border-[var(--acc)] text-white'
                        : 'bg-white/6 border-white/10 text-slate-300 hover:text-white'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Footer actions */}
        <div className="flex items-center justify-between gap-1.5 pt-2 border-t border-white/10">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() =>
                void updateWidget(target.tabId, widget.id, {
                  customTitle: '',
                  customSubtitle: '',
                  style: {},
                  vpnVisibility: undefined
                })
              }
              title="Сбросить стиль и название"
              className="px-2 py-1.5 rounded-lg text-[11px] bg-white/8 hover:bg-white/15 text-slate-200 cursor-pointer flex items-center gap-1"
            >
              <RotateCcw className="w-3 h-3" /> Сброс
            </button>
            {widget.hasCustomSize && (
              <button
                type="button"
                onClick={() => void updateWidget(target.tabId, widget.id, { hasCustomSize: false })}
                className="px-2 py-1.5 rounded-lg text-[11px] bg-white/8 hover:bg-white/15 text-slate-200 cursor-pointer"
                title="Снова подчиняться общему масштабу"
              >
                Авто
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => void deleteWidget(target.tabId, widget.id)}
            className="px-2.5 py-1.5 rounded-lg text-[11px] bg-rose-500/20 hover:bg-rose-500/35 border border-rose-400/35 text-rose-200 cursor-pointer flex items-center gap-1"
          >
            <Trash2 className="w-3 h-3" /> Удалить
          </button>
        </div>
      </div>,
      document.body
    )
  }

  // --- SERVER INSPECTOR ---
  if (target.kind === 'server') {
    const server = servers.find((s) => s.id === target.serverId)
    if (!server) return null
    const custom = config.serverCustomizations?.[server.id] ?? {}

    return createPortal(
      <div
        ref={popRef}
        style={{ left: pos.x, top: pos.y }}
        onMouseDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        className="wdsk-surface-overlay fixed z-[9950] w-[288px] rounded-2xl text-white p-3.5 space-y-3"
      >
        <div
          onPointerDown={handleHeaderPointerDown}
          onPointerMove={handleHeaderPointerMove}
          onPointerUp={handleHeaderPointerUp}
          onPointerCancel={handleHeaderPointerUp}
          className="flex items-center justify-between gap-2 pb-1.5 border-b border-white/12 cursor-grab active:cursor-grabbing select-none"
        >
          <div className="flex items-center gap-1.5 text-xs font-semibold truncate">
            <GripHorizontal className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <span className="truncate">Сервер: {server.name}</span>
          </div>
          <button
            type="button"
            onClick={closeInspector}
            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="space-y-2">
          <div>
            <label className="block text-[10px] uppercase tracking-wider text-slate-300/80 mb-1">
              Своё название
            </label>
            <input
              type="text"
              value={custom.customName ?? ''}
              onChange={(e) =>
                void updateServerCustomization(server.id, { customName: e.target.value })
              }
              placeholder={server.name}
              className="w-full bg-black/40 border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-slate-400 focus:outline-none focus:border-[var(--acc)]"
            />
          </div>

          <div>
            <label className="block text-[10px] uppercase tracking-wider text-slate-300/80 mb-1">
              Короткий бейдж (RL, 4K, AI)
            </label>
            <input
              type="text"
              maxLength={6}
              value={custom.badge ?? ''}
              onChange={(e) =>
                void updateServerCustomization(server.id, { badge: e.target.value })
              }
              placeholder="Без бейджа"
              className="w-full bg-black/40 border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-slate-400 focus:outline-none focus:border-[var(--acc)]"
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <span className="text-[10px] uppercase tracking-wider text-slate-300/80">Цвет акцента</span>
              {custom.accentColor && (
                <button
                  type="button"
                  onClick={() => void updateServerCustomization(server.id, { accentColor: '' })}
                  className="text-[10px] text-slate-300 hover:text-white cursor-pointer"
                >
                  сброс
                </button>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              {COLOR_PRESETS.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  onClick={() => void updateServerCustomization(server.id, { accentColor: hex })}
                  style={{ backgroundColor: hex }}
                  className={`w-5 h-5 rounded-full border cursor-pointer ${
                    custom.accentColor === hex ? 'border-white scale-110' : 'border-white/25'
                  }`}
                />
              ))}
              <input
                type="color"
                value={custom.accentColor || '#22d3ee'}
                onChange={(e) => void updateServerCustomization(server.id, { accentColor: e.target.value })}
                className="w-6 h-5 bg-transparent border-0 cursor-pointer"
              />
            </div>
          </div>
        </div>

        <div className="pt-2 border-t border-white/10 space-y-2">
          <button
            type="button"
            onClick={async () => {
              await pinServerPillToDashboard(server.id)
              setPinnedFeedback(true)
            }}
            className="w-full py-2 rounded-xl text-xs font-semibold text-slate-950 accent-bg cursor-pointer flex items-center justify-center gap-1.5"
          >
            {pinnedFeedback ? (
              <>
                <Check className="w-3.5 h-3.5" /> Вынесено на Главную ✓
              </>
            ) : (
              <>
                <Pin className="w-3.5 h-3.5" /> Вынести плашкой на Главную
              </>
            )}
          </button>
          <button
            type="button"
            onClick={() => void updateServerCustomization(server.id, null)}
            className="w-full py-1.5 rounded-lg text-[11px] bg-white/8 hover:bg-white/15 text-slate-200 cursor-pointer flex items-center justify-center gap-1"
          >
            <RotateCcw className="w-3 h-3" /> Сбросить настройки сервера
          </button>
        </div>
      </div>,
      document.body
    )
  }

  // --- SIDEBAR TAB INSPECTOR ---
  const tabId = target.tabId
  const isHidden = profile.sidebar.hiddenTabs.includes(tabId)
  const label = profile.sidebar.tabLabels[tabId] ?? ''

  return createPortal(
    <div
      ref={popRef}
      style={{ left: pos.x, top: pos.y }}
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      className="wdsk-surface-overlay fixed z-[9950] w-[268px] rounded-2xl text-white p-3.5 space-y-3"
    >
      <div
        onPointerDown={handleHeaderPointerDown}
        onPointerMove={handleHeaderPointerMove}
        onPointerUp={handleHeaderPointerUp}
        onPointerCancel={handleHeaderPointerUp}
        className="flex items-center justify-between gap-2 pb-1.5 border-b border-white/12 cursor-grab active:cursor-grabbing select-none"
      >
        <div className="flex items-center gap-1.5 text-xs font-semibold">
          <GripHorizontal className="w-3.5 h-3.5 text-slate-400" />
          <span>Вкладка: {TAB_DEFAULT_NAMES[tabId]}</span>
        </div>
        <button
          type="button"
          onClick={closeInspector}
          className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
      <div>
        <label className="block text-[10px] uppercase tracking-wider text-slate-300/80 mb-1">
          Название вкладки
        </label>
        <input
          type="text"
          value={label}
          onChange={(e) => {
            const next = { ...profile.sidebar.tabLabels }
            if (e.target.value.trim()) next[tabId] = e.target.value
            else delete next[tabId]
            void updateSidebarLayout({ tabLabels: next })
          }}
          placeholder={TAB_DEFAULT_NAMES[tabId]}
          className="w-full bg-black/40 border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-slate-400 focus:outline-none focus:border-[var(--acc)]"
        />
      </div>
      <div className="flex items-center justify-between text-xs text-slate-200">
        <span>Скрыть вкладку</span>
        <TogglePill
          checked={isHidden}
          onChange={(hide) => {
            const cur = profile.sidebar.hiddenTabs ?? []
            const next = hide ? Array.from(new Set([...cur, tabId])) : cur.filter((t) => t !== tabId)
            void updateSidebarLayout({ hiddenTabs: next })
          }}
        />
      </div>
    </div>,
    document.body
  )
}
