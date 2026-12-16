import React, { useMemo, useState } from 'react'
import { Activity, ArrowLeft, Check, RefreshCw, Search, Server } from 'lucide-react'
import type { AppConfig } from '../../shared/types/config'
import type { ServerNode } from '../../shared/types/server'
import { CountryFlagSvg } from '../components/common/CountryFlagSvg'

interface Props {
  config: AppConfig
  servers: ServerNode[]
  activeServerId: string | null
  testingProgress: { done: number; total: number } | null
  refreshingSubs: boolean
  onBack: () => void
  onSelectServer: (serverId: string) => void
  onRefreshSubs: () => void
  onRunPingTest: () => void
}

function latencyColor(ms: number | null | undefined): string {
  if (ms == null) return 'text-slate-500'
  if (ms <= 110) return 'text-emerald-400'
  if (ms <= 220) return 'text-amber-400'
  return 'text-rose-400'
}

export const TrayServersView: React.FC<Props> = ({
  config,
  servers,
  activeServerId,
  testingProgress,
  refreshingSubs,
  onBack,
  onSelectServer,
  onRefreshSubs,
  onRunPingTest
}) => {
  const [query, setQuery] = useState('')
  const customizations = config.serverCustomizations ?? {}

  const getDisplayName = (srv: ServerNode): string =>
    customizations[srv.id]?.customName?.trim() || srv.name

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return servers
    return servers.filter((srv) => {
      const displayName = getDisplayName(srv).toLowerCase()
      return (
        displayName.includes(q) ||
        srv.name.toLowerCase().includes(q) ||
        srv.countryCode.toLowerCase().includes(q) ||
        srv.address.toLowerCase().includes(q)
      )
    })
  }, [servers, query, customizations])

  const sections = useMemo(() => {
    const groups = config.serverGroups ?? []
    if (groups.length === 0) {
      return [{ id: 'all', title: null as string | null, color: '#7c5cff', items: filtered }]
    }

    const byId = new Map(filtered.map((s) => [s.id, s]))
    const groupedIds = new Set<string>()
    const result: Array<{ id: string; title: string | null; color: string; items: ServerNode[] }> = []

    for (const g of groups) {
      const items: ServerNode[] = []
      for (const sid of g.serverIds) {
        const node = byId.get(sid)
        if (node && !groupedIds.has(sid)) {
          groupedIds.add(sid)
          items.push(node)
        }
      }
      if (items.length > 0) {
        result.push({ id: g.id, title: g.name, color: g.color || '#7c5cff', items })
      }
    }

    const ungrouped = filtered.filter((s) => !groupedIds.has(s.id))
    if (ungrouped.length > 0) {
      result.push({
        id: 'ungrouped',
        title: result.length > 0 ? 'Остальные' : null,
        color: '#38bdf8',
        items: ungrouped
      })
    }

    return result
  }, [config.serverGroups, filtered])

  return (
    <div className="wdsk-tray-slide-in-right flex flex-col">
      {/* Subview header */}
      <div className="flex items-center justify-between gap-2 px-3 py-2.5 border-b border-white/[0.08]">
        <button
          type="button"
          onClick={onBack}
          className="flex items-center gap-1.5 text-xs font-semibold text-slate-200 hover:text-white transition cursor-pointer group"
        >
          <span className="w-6 h-6 rounded-lg bg-white/[0.06] group-hover:bg-[#7c5cff]/25 border border-white/[0.08] group-hover:border-[#7c5cff]/50 flex items-center justify-center transition">
            <ArrowLeft className="w-3.5 h-3.5 text-[#a78bfa]" />
          </span>
          <span>Сменить сервер</span>
          <span className="text-[10px] font-medium text-slate-400">({servers.length})</span>
        </button>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onRunPingTest}
            disabled={servers.length === 0}
            title={testingProgress ? 'Остановить пинг-тест' : 'Быстрый пинг-тест всех серверов'}
            className={`h-6 px-2 rounded-lg border text-[10px] font-medium flex items-center gap-1 transition cursor-pointer disabled:opacity-40 ${
              testingProgress
                ? 'bg-[#38bdf8]/20 border-[#38bdf8]/50 text-[#7dd3fc]'
                : 'bg-white/[0.05] hover:bg-[#7c5cff]/20 border-white/[0.08] hover:border-[#7c5cff]/45 text-slate-300 hover:text-white'
            }`}
          >
            <Activity className={`w-3 h-3 ${testingProgress ? 'animate-pulse text-[#38bdf8]' : ''}`} />
            {testingProgress ? `${testingProgress.done}/${testingProgress.total}` : 'Пинг'}
          </button>
          <button
            type="button"
            onClick={onRefreshSubs}
            disabled={refreshingSubs}
            title="Обновить подписки"
            className="w-6 h-6 rounded-lg bg-white/[0.05] hover:bg-[#7c5cff]/20 border border-white/[0.08] hover:border-[#7c5cff]/45 flex items-center justify-center text-slate-300 hover:text-white transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3 h-3 ${refreshingSubs ? 'animate-spin text-[#a78bfa]' : ''}`} />
          </button>
        </div>
      </div>

      {/* Optional compact search */}
      {servers.length > 5 && (
        <div className="px-3 pt-2.5 pb-1">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Поиск сервера..."
              className="w-full h-7 pl-8 pr-2.5 rounded-lg bg-white/[0.05] border border-white/[0.09] focus:border-[#7c5cff]/65 focus:bg-[#7c5cff]/[0.08] outline-none text-[11px] text-white placeholder:text-slate-500 transition"
            />
          </div>
        </div>
      )}

      {/* Scrollable server list */}
      <div className="p-2 max-h-[296px] overflow-y-auto space-y-2">
        {filtered.length === 0 ? (
          <div className="py-8 px-3 text-center">
            <Server className="w-6 h-6 mx-auto text-slate-500 mb-2" />
            <div className="text-xs text-slate-300 font-medium">
              {servers.length === 0 ? 'Нет серверов' : 'Ничего не найдено'}
            </div>
            <div className="text-[10px] text-slate-500 mt-0.5">
              {servers.length === 0
                ? 'Добавьте подписку или JSON из буфера'
                : 'Попробуйте другой запрос'}
            </div>
          </div>
        ) : (
          sections.map((section) => (
            <div key={section.id} className="space-y-1">
              {section.title && (
                <div className="px-2 pt-1 pb-0.5 flex items-center gap-1.5">
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{ backgroundColor: section.color }}
                  />
                  <span className="text-[10px] uppercase tracking-wider font-semibold text-slate-400 truncate">
                    {section.title}
                  </span>
                </div>
              )}

              {section.items.map((srv) => {
                const isActive = srv.id === activeServerId
                const displayName = getDisplayName(srv)
                return (
                  <button
                    key={srv.id}
                    type="button"
                    onClick={() => onSelectServer(srv.id)}
                    className={`w-full px-2.5 py-2 rounded-xl flex items-center gap-2.5 text-left transition-all duration-150 cursor-pointer border ${
                      isActive
                        ? 'bg-gradient-to-r from-[#7c5cff]/25 via-[#5b7cfa]/18 to-[#38bdf8]/14 border-[#7c5cff]/60 shadow-[0_0_16px_-4px_rgba(124,92,255,0.55)]'
                        : 'bg-white/[0.025] hover:bg-[#7c5cff]/[0.13] border-transparent hover:border-[#7c5cff]/35'
                    }`}
                  >
                    {/* Round flag badge */}
                    <div className="relative w-6 h-6 rounded-full overflow-hidden ring-1 ring-white/20 shrink-0 bg-slate-900">
                      <CountryFlagSvg
                        code={srv.countryCode}
                        className="w-full h-full object-cover scale-[1.35]"
                      />
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className={`text-xs truncate ${
                            isActive ? 'font-semibold text-white' : 'font-medium text-slate-200'
                          }`}
                        >
                          {displayName}
                        </span>
                        {srv.rawJson && (
                          <span className="px-1 py-0.5 rounded text-[9px] font-semibold bg-[#7c5cff]/25 text-[#c4b5fd] border border-[#7c5cff]/35 shrink-0">
                            JSON
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] text-slate-400 truncate">
                        {srv.countryCode.toUpperCase()} · {srv.protocol.toUpperCase()}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className={`text-[10px] font-mono font-semibold ${latencyColor(srv.lastLatencyMs)}`}>
                        {srv.lastLatencyMs != null ? `${srv.lastLatencyMs}ms` : '—'}
                      </span>
                      {isActive && (
                        <span className="w-4 h-4 rounded-full bg-gradient-to-br from-[#7c5cff] to-[#38bdf8] flex items-center justify-center shadow-[0_0_8px_rgba(56,189,248,0.75)]">
                          <Check className="w-2.5 h-2.5 text-white stroke-[3]" />
                        </span>
                      )}
                    </div>
                  </button>
                )
              })}
            </div>
          ))
        )}
      </div>
    </div>
  )
}
