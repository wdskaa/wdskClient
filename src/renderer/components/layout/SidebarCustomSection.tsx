import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Power,
  Loader2,
  Gauge,
  Shield,
  Layers,
  Plus,
  X,
  Check
} from 'lucide-react'
import type { SidebarCustomItem, SidebarCustomItemKind } from '../../../shared/types/layout'
import type { RoutingMode } from '../../../shared/types/config'
import { getActiveProfile, useAppStore } from '../../store/useAppStore'
import { CountryFlagSvg } from '../common/CountryFlagSvg'

const ROUTING_CYCLE: RoutingMode[] = ['hybrid', 'system-proxy', 'tun']
const ROUTING_LABELS: Record<RoutingMode, string> = {
  hybrid: 'Гибрид',
  'system-proxy': 'Прокси',
  tun: 'TUN'
}

interface Props {
  isIconOnly: boolean
}

export const SidebarCustomSection: React.FC<Props> = ({ isIconOnly }) => {
  const config = useAppStore((s) => s.config)
  const servers = useAppStore((s) => s.servers)
  const coreStatus = useAppStore((s) => s.coreStatus)
  const speedtestRunning = useAppStore((s) => s.speedtestRunning)
  const layoutEditMode = useAppStore((s) => s.layoutEditMode)

  const connect = useAppStore((s) => s.connect)
  const disconnect = useAppStore((s) => s.disconnect)
  const setRoutingMode = useAppStore((s) => s.setRoutingMode)
  const runSpeedtest = useAppStore((s) => s.runSpeedtest)
  const selectServer = useAppStore((s) => s.selectServer)
  const updateSidebarLayout = useAppStore((s) => s.updateSidebarLayout)
  const showNotice = useAppStore((s) => s.showNotice)

  const profile = getActiveProfile(config)
  const items = profile.sidebar.customItems ?? []
  const hasZapretItem = items.some((i) => i.kind === 'zapret-toggle')

  const [zapretRunning, setZapretRunning] = useState(false)
  const [zapretBusy, setZapretBusy] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)

  useEffect(() => {
    if (!hasZapretItem) return
    let alive = true
    const poll = async (): Promise<void> => {
      try {
        const st = await window.wdsk.extras.getZapretServiceStatus()
        if (alive) setZapretRunning(st.running)
      } catch {
        // ignore
      }
    }
    void poll()
    const id = window.setInterval(() => void poll(), 8000)
    return () => {
      alive = false
      window.clearInterval(id)
    }
  }, [hasZapretItem])
  const [pickerPos, setPickerPos] = useState<{ left: number; top: number }>({ left: 210, top: 260 })
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const addBtnRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!pickerOpen) return
    const onDown = (e: MouseEvent): void => {
      const target = e.target as Node | null
      if (addBtnRef.current?.contains(target)) return
      if (popoverRef.current?.contains(target)) return
      setPickerOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setPickerOpen(false)
    }
    window.addEventListener('mousedown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [pickerOpen])

  const openPicker = (): void => {
    const rect = addBtnRef.current?.getBoundingClientRect()
    if (rect) {
      const maxTop = Math.max(56, window.innerHeight - 360)
      setPickerPos({
        left: Math.min(window.innerWidth - 290, Math.round(rect.right + 10)),
        top: Math.min(maxTop, Math.max(56, Math.round(rect.top - 40)))
      })
    }
    setPickerOpen((v) => !v)
  }

  const addItem = async (kind: SidebarCustomItemKind, extra?: { serverId?: string; label?: string }): Promise<void> => {
    const duplicate =
      kind === 'server-select'
        ? items.some((i) => i.kind === 'server-select' && i.serverId === extra?.serverId)
        : items.some((i) => i.kind === kind)
    if (duplicate) {
      showNotice('Уже добавлено', 'Эта кнопка уже есть в боковой панели.', 'warning')
      setPickerOpen(false)
      return
    }
    const nextItem: SidebarCustomItem = {
      id: `sb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      kind,
      ...(extra?.serverId ? { serverId: extra.serverId } : {}),
      ...(extra?.label ? { label: extra.label } : {})
    }
    await updateSidebarLayout({ customItems: [...items, nextItem] })
    setPickerOpen(false)
  }

  const removeItem = async (id: string): Promise<void> => {
    await updateSidebarLayout({ customItems: items.filter((i) => i.id !== id) })
  }

  const commitRename = async (id: string): Promise<void> => {
    const trimmed = renameDraft.trim()
    await updateSidebarLayout({
      customItems: items.map((i) => (i.id === id ? { ...i, label: trimmed || undefined } : i))
    })
    setRenamingId(null)
  }

  const connected = coreStatus.state === 'connected'
  const busy = coreStatus.state === 'connecting' || coreStatus.state === 'reloading'

  const renderItem = (item: SidebarCustomItem): React.ReactNode => {
    if (renamingId === item.id && !isIconOnly) {
      return (
        <div key={item.id} className="flex items-center gap-1 px-2 py-1.5 rounded-xl bg-white/8 border border-white/20">
          <input
            autoFocus
            value={renameDraft}
            onChange={(e) => setRenameDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void commitRename(item.id)
              if (e.key === 'Escape') setRenamingId(null)
            }}
            className="w-full bg-black/50 border border-white/15 rounded px-1.5 py-0.5 text-xs text-white focus:outline-none"
          />
          <button
            type="button"
            onClick={() => void commitRename(item.id)}
            className="text-emerald-400 cursor-pointer shrink-0"
          >
            <Check className="w-3.5 h-3.5" />
          </button>
        </div>
      )
    }

    let icon: React.ReactNode
    let defaultLabel = ''
    let subBadge: string | null = null
    let isActive = false
    let onClick: () => void

    if (item.kind === 'vpn-toggle') {
      isActive = connected
      defaultLabel = connected ? 'Отключить VPN' : busy ? 'Подключение...' : 'Запустить VPN'
      subBadge = connected ? 'ON' : busy ? '...' : 'OFF'
      icon = busy ? (
        <Loader2 className="w-4 h-4 animate-spin text-amber-300 shrink-0" />
      ) : (
        <Power className={`w-4 h-4 shrink-0 ${connected ? 'accent-text' : ''}`} />
      )
      onClick = () => {
        if (connected) void disconnect()
        else void connect()
      }
    } else if (item.kind === 'routing-cycle') {
      const mode = config.network.routingMode
      defaultLabel = `Режим: ${ROUTING_LABELS[mode]}`
      icon = <Layers className="w-4 h-4 accent-text shrink-0" />
      onClick = () => {
        const idx = ROUTING_CYCLE.indexOf(mode)
        const nextMode = ROUTING_CYCLE[(idx + 1) % ROUTING_CYCLE.length]
        void setRoutingMode(nextMode)
      }
    } else if (item.kind === 'speedtest') {
      isActive = speedtestRunning
      defaultLabel = speedtestRunning ? 'Замер...' : 'Замер скорости'
      icon = speedtestRunning ? (
        <Loader2 className="w-4 h-4 animate-spin accent-text shrink-0" />
      ) : (
        <Gauge className="w-4 h-4 accent-text shrink-0" />
      )
      onClick = () => {
        if (!speedtestRunning) void runSpeedtest(false)
      }
    } else if (item.kind === 'zapret-toggle') {
      isActive = zapretRunning
      defaultLabel = zapretBusy ? 'Zapret...' : zapretRunning ? 'Zapret: Вкл' : 'Zapret: Выкл'
      icon = zapretBusy ? (
        <Loader2 className="w-4 h-4 animate-spin text-emerald-400 shrink-0" />
      ) : (
        <Shield className={`w-4 h-4 shrink-0 ${zapretRunning ? 'text-emerald-400' : 'text-slate-400'}`} />
      )
      onClick = () => {
        if (zapretBusy) return
        setZapretBusy(true)
        void window.wdsk.extras
          .toggleZapretService()
          .then((res) => {
            setZapretRunning(res.running)
          })
          .finally(() => setZapretBusy(false))
      }
    } else {
      const srv = servers.find((s) => s.id === item.serverId)
      const srvCustom = srv ? config.serverCustomizations?.[srv.id] : undefined
      isActive = Boolean(srv && config.activeMainServerId === srv.id)
      defaultLabel = srvCustom?.customName || srv?.name || 'Сервер удалён'
      icon = <CountryFlagSvg code={srv?.countryCode ?? ''} className="w-4 h-3 shrink-0" />
      onClick = () => {
        if (srv) void selectServer(srv.id, 'main')
      }
    }

    const displayLabel = item.label || defaultLabel

    return (
      <div
        key={item.id}
        className={`group/sb relative flex items-center rounded-xl border transition-all ${
          isActive
            ? 'border-[rgba(var(--acc-rgb),0.55)] bg-[rgba(var(--acc-rgb),0.18)] text-white shadow-[0_0_12px_-3px_rgba(var(--acc-rgb),var(--glow-opacity)),inset_0_0_12px_rgba(var(--acc-rgb),0.18)]'
            : 'border-white/8 bg-white/[0.04] hover:bg-white/[0.09] hover:border-white/15 text-slate-200'
        }`}
      >
        <button
          type="button"
          onClick={onClick}
          onDoubleClick={(e) => {
            if (isIconOnly) return
            e.stopPropagation()
            setRenameDraft(displayLabel)
            setRenamingId(item.id)
          }}
          title={`${displayLabel}${isIconOnly ? '' : ' · двойной клик — переименовать'}`}
          className={`flex-1 flex items-center ${
            isIconOnly ? 'justify-center px-2' : 'gap-2.5 px-3'
          } py-2 text-xs font-medium cursor-pointer min-w-0`}
        >
          {icon}
          {!isIconOnly && <span className="truncate flex-1 text-left">{displayLabel}</span>}
          {!isIconOnly && subBadge && (
            <span
              className={`text-[9px] font-mono px-1.5 py-0.5 rounded uppercase shrink-0 ${
                connected
                  ? 'bg-[rgba(var(--acc-rgb),0.28)] text-white'
                  : 'bg-white/10 text-slate-400'
              }`}
            >
              {subBadge}
            </span>
          )}
        </button>

        <button
          type="button"
          title="Убрать из боковой панели"
          onClick={(e) => {
            e.stopPropagation()
            void removeItem(item.id)
          }}
          className={`${
            layoutEditMode ? 'opacity-100' : 'opacity-0 group-hover/sb:opacity-100'
          } ${
            isIconOnly ? 'absolute -top-1 -right-1 w-4 h-4 bg-black/80 border border-white/20 rounded-full' : 'mr-1.5 p-1 rounded-md'
          } text-slate-400 hover:text-rose-300 hover:bg-rose-500/20 flex items-center justify-center cursor-pointer transition`}
        >
          <X className="w-3 h-3" />
        </button>
      </div>
    )
  }

  return (
    <div className="mt-2 pt-1 border-t border-white/10 flex flex-col min-h-0 flex-1">
      <div className="-mx-2.5 px-2.5 py-2 flex flex-col gap-1.5 min-h-0 flex-1 overflow-y-auto">
        {items.map((item) => renderItem(item))}

        <button
          ref={addBtnRef}
          type="button"
          onClick={openPicker}
          title="Добавить свою кнопку в боковую панель"
          className={`flex items-center ${
            isIconOnly ? 'justify-center px-2' : 'justify-center gap-1.5 px-2.5'
          } py-1.5 rounded-xl border border-dashed border-white/15 hover:border-[rgba(var(--acc-rgb),0.55)] bg-white/[0.02] hover:bg-[rgba(var(--acc-rgb),0.12)] text-[11px] font-medium text-slate-400 hover:text-white cursor-pointer transition shrink-0`}
        >
          <Plus className="w-3.5 h-3.5 accent-text shrink-0" />
          {!isIconOnly && <span className="truncate">Добавить кнопку</span>}
        </button>
      </div>

      {pickerOpen &&
        createPortal(
          <div
            ref={popoverRef}
            style={{ left: pickerPos.left, top: pickerPos.top }}
            onMouseDown={(e) => e.stopPropagation()}
            className="wdsk-surface-overlay wdsk-modal-spring fixed z-[9960] w-68 max-h-[340px] rounded-2xl p-3 text-white flex flex-col gap-2"
          >
            <div className="flex items-center justify-between pb-1.5 border-b border-white/10 shrink-0">
              <span className="text-xs font-semibold text-white">Добавить в боковую панель</span>
              <button
                type="button"
                onClick={() => setPickerOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="overflow-y-auto space-y-1.5 pr-0.5 flex-1">
              <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold px-1">
                Быстрые действия
              </div>
              <button
                type="button"
                onClick={() => void addItem('vpn-toggle')}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.14] border border-white/10 text-left text-xs text-white cursor-pointer transition"
              >
                <Power className="w-4 h-4 accent-text shrink-0" />
                <span className="truncate">Старт / Стоп VPN</span>
              </button>
              <button
                type="button"
                onClick={() => void addItem('routing-cycle')}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.14] border border-white/10 text-left text-xs text-white cursor-pointer transition"
              >
                <Layers className="w-4 h-4 accent-text shrink-0" />
                <span className="truncate">Переключатель режима сети</span>
              </button>
              <button
                type="button"
                onClick={() => void addItem('speedtest')}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.14] border border-white/10 text-left text-xs text-white cursor-pointer transition"
              >
                <Gauge className="w-4 h-4 accent-text shrink-0" />
                <span className="truncate">Быстрый замер скорости</span>
              </button>
              <button
                type="button"
                onClick={() => void addItem('zapret-toggle')}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.14] border border-white/10 text-left text-xs text-white cursor-pointer transition"
              >
                <Shield className="w-4 h-4 text-emerald-400 shrink-0" />
                <span className="truncate">Вкл / Выкл Zapret</span>
              </button>

              {servers.length > 0 && (
                <>
                  <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold px-1 pt-1.5">
                    Быстрый выбор сервера
                  </div>
                  {servers.map((srv) => {
                    const name = config.serverCustomizations?.[srv.id]?.customName || srv.name
                    return (
                      <button
                        key={srv.id}
                        type="button"
                        onClick={() => void addItem('server-select', { serverId: srv.id })}
                        className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-white/[0.05] hover:bg-white/[0.13] border border-white/8 text-left text-xs text-slate-100 cursor-pointer transition"
                      >
                        <CountryFlagSvg code={srv.countryCode} className="w-4 h-3 shrink-0" />
                        <span className="truncate flex-1">{name}</span>
                        <Plus className="w-3 h-3 text-slate-400 shrink-0" />
                      </button>
                    )
                  })}
                </>
              )}
            </div>
          </div>,
          document.body
        )}
    </div>
  )
}
