import React, { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { X, Plus, ImagePlus } from 'lucide-react'
import type { EditableTabId, WidgetType } from '../../../shared/types/layout'
import { getActiveProfile, useAppStore } from '../../store/useAppStore'
import { CATALOG_WIDGET_TYPES, WIDGET_REGISTRY, type WidgetCatalogCategory } from '../../layout/widgetRegistry'
import { REF_VIEWPORT_H, REF_VIEWPORT_W, round5 } from '../../layout/viewportProjection'
import { detectWallpaperType } from '../../services/mediaHistory'
import { CountryFlagSvg } from '../common/CountryFlagSvg'
import { GROUP_ICON_MAP } from '../servers/ServerGroupModal'

const CATEGORY_LABELS: Array<{ id: WidgetCatalogCategory; title: string }> = [
  { id: 'atomic', title: 'Атомарные элементы' },
  { id: 'utility', title: 'Утилиты и мини-виджеты' },
  { id: 'panel', title: 'Готовые панели' }
]

interface Props {
  tabId: EditableTabId
  onClose: () => void
}

export const WidgetCatalogPopover: React.FC<Props> = ({ tabId, onClose }) => {
  const config = useAppStore((s) => s.config)
  const servers = useAppStore((s) => s.servers)
  const updateTabWidgets = useAppStore((s) => s.updateTabWidgets)
  const showNotice = useAppStore((s) => s.showNotice)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const addingRef = useRef(false)
  const profile = getActiveProfile(config)

  useEffect(() => {
    const onDown = (e: MouseEvent): void => {
      const target = e.target as HTMLElement | null
      if (target?.closest('[data-catalog-trigger="true"]')) return
      if (panelRef.current && !panelRef.current.contains(target)) {
        onClose()
      }
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopImmediatePropagation()
        onClose()
      }
    }
    window.addEventListener('mousedown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [onClose])

  const handleAddWidget = async (type: WidgetType, propsOverride?: Record<string, unknown>): Promise<void> => {
    if (addingRef.current) return
    const meta = WIDGET_REGISTRY[type]
    if (!meta) return

    const cur = profile.tabs[tabId].widgets
    const resolvedProps =
      propsOverride ??
      (type === 'server-pill'
        ? { serverId: config.activeMainServerId ?? servers[0]?.id, showPing: true, showProtocol: false }
        : undefined)

    if (type === 'server-pill') {
      const targetSrvId = resolvedProps?.serverId as string | undefined
      if (targetSrvId && cur.some((w) => w.type === 'server-pill' && w.props?.serverId === targetSrvId)) {
        const srv = servers.find((s) => s.id === targetSrvId)
        const srvName = config.serverCustomizations?.[targetSrvId]?.customName || srv?.name || 'Этот сервер'
        showNotice(
          'Плашка уже добавлена',
          `Кнопка «${srvName}» уже находится на этой вкладке.`,
          'warning'
        )
        onClose()
        return
      }
    } else if (type === 'server-group') {
      const targetGroupId = resolvedProps?.groupId as string | undefined
      if (targetGroupId && cur.some((w) => w.type === 'server-group' && w.props?.groupId === targetGroupId)) {
        const grp = (config.serverGroups ?? []).find((g) => g.id === targetGroupId)
        showNotice(
          'Группа уже добавлена',
          `Борд группы «${grp?.name || 'Группа'}» уже находится на этой вкладке.`,
          'warning'
        )
        onClose()
        return
      }
    } else if (
      type !== 'page-header' &&
      type !== 'custom-media' &&
      cur.some((w) => w.type === type)
    ) {
      showNotice(
        'Элемент уже добавлен',
        `Виджет «${meta.label}» уже есть на этой вкладке.`,
        'warning'
      )
      onClose()
      return
    }

    addingRef.current = true
    try {
      const maxZ = cur.reduce((m, w) => Math.max(m, w.zIndex), 1)
      const offset = (cur.length % 6) * 24
      const mainEl = document.querySelector('main')
      const vpW = Math.max(REF_VIEWPORT_W, (mainEl?.clientWidth ?? REF_VIEWPORT_W + 40) - 40)
      const vpH = Math.max(REF_VIEWPORT_H, (mainEl?.clientHeight ?? REF_VIEWPORT_H + 40) - 40)
      const nextWidget = {
        id: `w-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        type,
        nx: round5((24 + offset) / vpW),
        ny: round5((24 + offset) / vpH),
        nw: round5(meta.defaultW / REF_VIEWPORT_W),
        nh: round5(meta.defaultH / REF_VIEWPORT_H),
        zIndex: maxZ + 1,
        hasCustomSize: false,
        props: resolvedProps
      }
      await updateTabWidgets(tabId, [...cur, nextWidget], profile.tabs[tabId].mode)
      onClose()
    } finally {
      addingRef.current = false
    }
  }

  const handleAddCustomMedia = async (): Promise<void> => {
    if (addingRef.current) return
    addingRef.current = true
    try {
      const filePath = await window.wdsk.config.pickMediaFile('wallpaper')
      if (!filePath) return
      const mediaType = detectWallpaperType(filePath)
      const meta = WIDGET_REGISTRY['custom-media']
      const cur = profile.tabs[tabId].widgets
      const maxZ = cur.reduce((m, w) => Math.max(m, w.zIndex), 1)
      const offset = (cur.length % 6) * 24
      const mainEl = document.querySelector('main')
      const vpW = Math.max(REF_VIEWPORT_W, (mainEl?.clientWidth ?? REF_VIEWPORT_W + 40) - 40)
      const vpH = Math.max(REF_VIEWPORT_H, (mainEl?.clientHeight ?? REF_VIEWPORT_H + 40) - 40)
      const nextWidget = {
        id: `w-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        type: 'custom-media' as const,
        nx: round5((24 + offset) / vpW),
        ny: round5((24 + offset) / vpH),
        nw: round5(meta.defaultW / REF_VIEWPORT_W),
        nh: round5(meta.defaultH / REF_VIEWPORT_H),
        zIndex: maxZ + 1,
        hasCustomSize: false,
        props: {
          mediaPath: filePath,
          mediaType,
          objectFit: 'cover' as const
        }
      }
      await updateTabWidgets(tabId, [...cur, nextWidget], 'freeform')
      onClose()
    } finally {
      addingRef.current = false
    }
  }

  return createPortal(
    <div
      ref={panelRef}
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      className="wdsk-surface-overlay wdsk-modal-spring fixed right-5 bottom-16 z-[9950] w-80 max-h-[calc(100vh-120px)] origin-bottom-right rounded-2xl p-3.5 text-white flex flex-col gap-3"
    >
      <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-white/10 shrink-0">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
          <Plus className="w-3.5 h-3.5 accent-text" />
          <span>Добавить на вкладку</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="overflow-y-auto space-y-3.5 pr-1 flex-1">
        {/* Direct Standalone Floating Server Buttons */}
        {servers.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[10px] uppercase tracking-wider text-white font-semibold px-1">
              Отдельные серверы (плавающие кнопки)
            </div>
            <div className="space-y-1">
              {servers.map((srv) => {
                const name = config.serverCustomizations?.[srv.id]?.customName || srv.name
                return (
                  <button
                    key={srv.id}
                    type="button"
                    onClick={() =>
                      void handleAddWidget('server-pill', {
                        serverId: srv.id,
                        showPing: true,
                        showProtocol: false
                      })
                    }
                    className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.14] border border-white/10 text-left text-xs text-slate-100 cursor-pointer transition"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <CountryFlagSvg code={srv.countryCode} className="w-5 h-3.5 shrink-0" />
                      <span className="truncate">{name}</span>
                    </div>
                    <Plus className="w-3 h-3 text-slate-400 shrink-0" />
                  </button>
                )
              })}
            </div>
          </div>
        )}

        {/* User Server Groups (independent boards) */}
        {(config.serverGroups ?? []).length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[10px] uppercase tracking-wider text-white font-semibold px-1">
              Группы серверов (отдельные борды)
            </div>
            <div className="space-y-1">
              {(config.serverGroups ?? []).map((grp) => (
                <button
                  key={grp.id}
                  type="button"
                  onClick={() =>
                    void handleAddWidget('server-group', {
                      groupId: grp.id
                    })
                  }
                  className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.14] border border-white/10 text-left text-xs text-slate-100 cursor-pointer transition"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span style={{ color: grp.color }} className="shrink-0">
                      {GROUP_ICON_MAP[grp.icon]}
                    </span>
                    <span className="truncate">{grp.name}</span>
                    <span className="text-[10px] font-mono text-slate-400 shrink-0">
                      ({grp.serverIds.length})
                    </span>
                  </div>
                  <Plus className="w-3 h-3 text-slate-400 shrink-0" />
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Categorized Widgets */}
        {CATEGORY_LABELS.map((cat) => {
          const items = CATALOG_WIDGET_TYPES.map((t) => WIDGET_REGISTRY[t]).filter(
            (m) => m.category === cat.id
          )
          return (
            <div key={cat.id} className="space-y-1">
              <div className="text-[10px] uppercase tracking-wider text-white/90 font-semibold px-1">
                {cat.title}
              </div>
              {items.map((meta) => (
                <button
                  key={meta.type}
                  type="button"
                  onClick={() => void handleAddWidget(meta.type)}
                  className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-xl bg-white/[0.05] hover:bg-white/[0.13] border border-white/8 text-left text-xs text-slate-200 cursor-pointer transition"
                >
                  <span className="truncate">{meta.label}</span>
                  <span className="text-[10px] font-mono text-slate-400 shrink-0 ml-2">
                    {meta.defaultW}×{meta.defaultH}
                  </span>
                </button>
              ))}
            </div>
          )
        })}

        {/* Add Custom Photo / GIF / Video Widget at the very bottom */}
        <div className="pt-2 border-t border-white/10 space-y-1.5">
          <div className="text-[10px] uppercase tracking-wider text-white/90 font-semibold px-1">
            Своё медиа
          </div>
          <button
            type="button"
            onClick={() => void handleAddCustomMedia()}
            className="w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl bg-[rgba(var(--acc-rgb),0.16)] hover:bg-[rgba(var(--acc-rgb),0.28)] border border-[rgba(var(--acc-rgb),0.48)] text-left text-xs font-semibold text-white cursor-pointer transition"
          >
            <div className="flex items-center gap-2 min-w-0">
              <ImagePlus className="w-4 h-4 accent-text shrink-0" />
              <div className="min-w-0">
                <div className="truncate">Добавить своё</div>
                <div className="text-[10px] font-normal text-slate-300 truncate">
                  Фото, GIF, видео (PNG, WebP, MP4, WebM...)
                </div>
              </div>
            </div>
            <Plus className="w-3.5 h-3.5 accent-text shrink-0" />
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
