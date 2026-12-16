import React from 'react'
import { ArrowLeft, Check, Globe, Shield, Split } from 'lucide-react'
import type { RoutingMode } from '../../shared/types/config'

interface Props {
  activeMode: RoutingMode
  busy: boolean
  onBack: () => void
  onSelectMode: (mode: RoutingMode) => void
}

const MODES: Array<{
  id: RoutingMode
  title: string
  badge: string
  desc: string
  icon: React.ReactNode
}> = [
  {
    id: 'hybrid',
    title: 'Гибрид (PAC + Zapret)',
    badge: 'Рекомендуется',
    desc: 'Выбранные сайты и игры через VPN, остальной трафик через Zapret',
    icon: <Split className="w-4 h-4" />
  },
  {
    id: 'system-proxy',
    title: 'Системный прокси',
    badge: 'Браузеры',
    desc: 'Все браузеры через VPN, кроме сайтов «Напрямую / Zapret»',
    icon: <Globe className="w-4 h-4" />
  },
  {
    id: 'tun',
    title: 'Весь ПК (TUN)',
    badge: 'Полный',
    desc: 'Полный туннель на весь ПК и игры, кроме исключений Zapret',
    icon: <Shield className="w-4 h-4" />
  }
]

export const TrayRoutingView: React.FC<Props> = ({ activeMode, busy, onBack, onSelectMode }) => {
  return (
    <div className="wdsk-tray-slide-in-right flex flex-col">
      {/* Subview header */}
      <div className="flex items-center justify-between px-3 py-2.5 border-b border-white/[0.08]">
        <button
          type="button"
          onClick={onBack}
          className="flex items-center gap-1.5 text-xs font-semibold text-slate-200 hover:text-white transition cursor-pointer group"
        >
          <span className="w-6 h-6 rounded-lg bg-white/[0.06] group-hover:bg-[#7c5cff]/25 border border-white/[0.08] group-hover:border-[#7c5cff]/50 flex items-center justify-center transition">
            <ArrowLeft className="w-3.5 h-3.5 text-[#a78bfa]" />
          </span>
          <span>Режим маршрутизации</span>
        </button>
      </div>

      {/* Mode cards */}
      <div className="p-2.5 space-y-2">
        {MODES.map((m) => {
          const isActive = m.id === activeMode
          return (
            <button
              key={m.id}
              type="button"
              disabled={busy}
              onClick={() => onSelectMode(m.id)}
              className={`w-full p-2.5 rounded-xl text-left transition-all duration-150 cursor-pointer border flex items-start gap-2.5 disabled:opacity-60 ${
                isActive
                  ? 'bg-gradient-to-r from-[#7c5cff]/25 via-[#5b7cfa]/18 to-[#38bdf8]/14 border-[#7c5cff]/65 shadow-[0_0_18px_-4px_rgba(124,92,255,0.55)]'
                  : 'bg-white/[0.03] hover:bg-[#7c5cff]/[0.12] border-white/[0.07] hover:border-[#7c5cff]/40'
              }`}
            >
              <span
                className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${
                  isActive
                    ? 'bg-gradient-to-br from-[#7c5cff] to-[#38bdf8] text-white shadow-[0_0_12px_rgba(124,92,255,0.55)]'
                    : 'bg-white/[0.06] text-[#93c5fd]'
                }`}
              >
                {m.icon}
              </span>

              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-xs font-semibold text-white leading-tight">{m.title}</span>
                  <span className="px-1.5 py-0.5 rounded text-[9px] font-semibold bg-[#7c5cff]/20 text-[#c4b5fd] border border-[#7c5cff]/30 leading-none">
                    {m.badge}
                  </span>
                </div>
                <div className="text-[10px] text-slate-300/90 leading-snug mt-1">{m.desc}</div>
              </div>

              <div className="shrink-0 mt-1">
                {isActive ? (
                  <span className="w-4 h-4 rounded-full bg-gradient-to-br from-[#7c5cff] to-[#38bdf8] flex items-center justify-center shadow-[0_0_8px_rgba(56,189,248,0.8)]">
                    <Check className="w-2.5 h-2.5 text-white stroke-[3]" />
                  </span>
                ) : (
                  <span className="w-4 h-4 rounded-full border border-white/20 block" />
                )}
              </div>
            </button>
          )
        })}
      </div>
    </div>
  )
}
