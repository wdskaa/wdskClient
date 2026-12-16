import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, Globe, Shield, Split } from 'lucide-react'
import type { RoutingMode } from '../../../shared/types/config'
import type { EditableTabId, WidgetInstance } from '../../../shared/types/layout'
import { useAppStore } from '../../store/useAppStore'
import { useClickOrInspect } from '../../hooks/useClickOrInspect'

interface ModeMeta {
  id: RoutingMode
  shortLabel: string
  title: string
  desc: string
  icon: React.ReactNode
}

const ROUTING_MODES: ModeMeta[] = [
  {
    id: 'hybrid',
    shortLabel: 'Гибрид (PAC)',
    title: 'Гибрид (PAC + Zapret)',
    desc: 'Только выбранные сайты и игры через VPN, остальное через Zapret',
    icon: <Split className="w-3.5 h-3.5 shrink-0" />
  },
  {
    id: 'system-proxy',
    shortLabel: 'Системный прокси',
    title: 'Системный прокси',
    desc: 'Все браузеры через VPN, кроме сайтов «Напрямую / Zapret»',
    icon: <Globe className="w-3.5 h-3.5 shrink-0" />
  },
  {
    id: 'tun',
    shortLabel: 'Весь ПК (TUN)',
    title: 'Весь ПК (TUN)',
    desc: 'Полный туннель на весь ПК и игры, кроме исключений Zapret',
    icon: <Shield className="w-3.5 h-3.5 shrink-0" />
  }
]

export const RoutingModePillWidget: React.FC<{
  widget: WidgetInstance
  tabId: EditableTabId
}> = ({ widget, tabId }) => {
  const routingMode = useAppStore((s) => s.config.network.routingMode ?? 'hybrid')
  const setRoutingMode = useAppStore((s) => s.setRoutingMode)
  const layoutEditMode = useAppStore((s) => s.layoutEditMode)
  const openInspector = useAppStore((s) => s.openInspector)

  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const closeTimerRef = useRef<number | null>(null)
  const rafRef = useRef<number | null>(null)
  const [open, setOpen] = useState(false)
  const [visible, setVisible] = useState(false)
  const [menuPos, setMenuPos] = useState<{ left: number; top: number; width: number }>({
    left: 0,
    top: 0,
    width: 248
  })

  const current = ROUTING_MODES.find((m) => m.id === routingMode) ?? ROUTING_MODES[0]
  const others = ROUTING_MODES.filter((m) => m.id !== current.id)

  const clearTimers = (): void => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
  }

  useEffect(() => clearTimers, [])

  const closeMenu = (): void => {
    clearTimers()
    setVisible(false)
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null
      setOpen(false)
    }, 180)
  }

  const toggleMenu = (): void => {
    if (open && visible) {
      closeMenu()
      return
    }
    clearTimers()
    const el = triggerRef.current
    if (el) {
      const r = el.getBoundingClientRect()
      const width = Math.max(250, Math.round(r.width))
      const left = Math.max(12, Math.min(window.innerWidth - width - 12, Math.round(r.left + r.width / 2 - width / 2)))
      const estHeight = 132
      const top =
        r.bottom + 8 + estHeight > window.innerHeight - 12
          ? Math.max(12, Math.round(r.top - estHeight - 8))
          : Math.round(r.bottom + 8)
      setMenuPos({ left, top, width })
    }
    setOpen(true)
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null
      setVisible(true)
    })
  }

  useEffect(() => {
    if (layoutEditMode && open) {
      setVisible(false)
      setOpen(false)
    }
  }, [layoutEditMode, open])

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      const t = e.target as Node | null
      if (triggerRef.current?.contains(t) || menuRef.current?.contains(t)) return
      closeMenu()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopImmediatePropagation()
        closeMenu()
      }
    }
    const onScrollOrResize = (): void => closeMenu()
    window.addEventListener('mousedown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', onScrollOrResize)
    return () => {
      window.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('resize', onScrollOrResize)
    }
  }, [open])

  const handlers = useClickOrInspect(
    toggleMenu,
    (anchor) => openInspector({ kind: 'widget', tabId, widgetId: widget.id, anchor }),
    { disabled: layoutEditMode }
  )

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        {...handlers}
        title="Клик — сменить режим маршрутизации · Двойной клик или ПКМ — настроить виджет"
        className={`wdsk-card wdsk-radius-target w-full h-full px-3 rounded-xl flex items-center justify-center gap-2 text-xs font-semibold text-white cursor-pointer transition-all duration-200 ${
          open ? 'border-[rgba(var(--acc-rgb),0.75)] accent-glow' : 'hover:border-white/30'
        }`}
      >
        <span className="accent-text">{current.icon}</span>
        <span className="truncate wdsk-readable wdsk-custom-text">
          {widget.customTitle || current.shortLabel}
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-slate-300 shrink-0 transition-transform duration-200 ${
            open && visible ? 'rotate-180 accent-text' : ''
          }`}
        />
      </button>

      {open &&
        createPortal(
          <div
            ref={menuRef}
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.stopPropagation()}
            style={{
              position: 'fixed',
              left: menuPos.left,
              top: menuPos.top,
              width: menuPos.width
            }}
            className={`wdsk-surface-overlay z-[9955] rounded-2xl p-1.5 space-y-1 shadow-2xl origin-top transition-all duration-200 ease-out ${
              visible ? 'opacity-100 scale-100 translate-y-0' : 'opacity-0 scale-95 -translate-y-2'
            }`}
          >
            {others.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => {
                  closeMenu()
                  void setRoutingMode(m.id)
                }}
                className="w-full px-2.5 py-2 rounded-xl text-left hover:bg-white/10 border border-transparent hover:border-[rgba(var(--acc-rgb),0.45)] transition cursor-pointer flex items-start gap-2.5"
              >
                <span className="accent-text mt-0.5">{m.icon}</span>
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-semibold text-white leading-tight">{m.title}</div>
                  <div className="text-[10px] text-slate-300 leading-snug mt-0.5">{m.desc}</div>
                </div>
              </button>
            ))}
          </div>,
          document.body
        )}
    </>
  )
}
