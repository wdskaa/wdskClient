import React, { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { Activity, Pause, Play, RefreshCw, Search, Shield, Split, X } from 'lucide-react'
import type { LiveConnectionItem } from '../../../shared/types/ipc'
import type { DomainAction } from '../../../shared/types/routing'
import { useAppStore } from '../../store/useAppStore'

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

function isIpLiteral(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':')
}

const VALID_DOMAIN_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/

function extractRootDomain(host: string): string {
  const clean = host.trim().toLowerCase().replace(/\.+$/, '').replace(/^www\./, '')
  if (!clean || isIpLiteral(clean) || !VALID_DOMAIN_RE.test(clean)) return ''
  const parts = clean.split('.').filter(Boolean)
  if (parts.length <= 2) return clean
  const lastTwo = parts.slice(-2).join('.')
  if (['co.uk', 'com.ua', 'org.ru', 'com.tr'].includes(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join('.')
  }
  return lastTwo
}

interface Props {
  onClose: () => void
}

export const LiveConnectionsModal: React.FC<Props> = ({ onClose }) => {
  const config = useAppStore((s) => s.config)
  const coreState = useAppStore((s) => s.coreStatus.state)
  const patchConfig = useAppStore((s) => s.patchConfig)
  const showNotice = useAppStore((s) => s.showNotice)

  const [items, setItems] = useState<LiveConnectionItem[]>([])
  const [query, setQuery] = useState('')
  const [paused, setPaused] = useState(false)
  const [loading, setLoading] = useState(true)
  const [addingKey, setAddingKey] = useState<string | null>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  useEffect(() => {
    let active = true
    let inFlight = false
    const load = async (): Promise<void> => {
      if (paused || document.hidden || inFlight) return
      if (coreState !== 'connected') {
        if (active) {
          setItems([])
          setLoading(false)
        }
        return
      }
      inFlight = true
      try {
        const list = await window.wdsk.routing.getLiveConnections()
        if (active) {
          setItems(list)
          setLoading(false)
        }
      } catch {
        if (active) setLoading(false)
      } finally {
        inFlight = false
      }
    }

    void load()
    const timer = window.setInterval(() => void load(), 2000)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [paused, coreState])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return items
    return items.filter(
      (c) =>
        c.host.toLowerCase().includes(q) ||
        c.processName.toLowerCase().includes(q) ||
        c.destinationIP.toLowerCase().includes(q) ||
        c.chains.join(' ').toLowerCase().includes(q)
    )
  }, [items, query])

  const existingPatterns = useMemo(
    () => new Set(config.domainRules.map((r) => r.pattern.trim().toLowerCase())),
    [config.domainRules]
  )

  const handleQuickRule = async (rawHost: string, action: DomainAction): Promise<void> => {
    const pattern = extractRootDomain(rawHost)
    if (!pattern || isIpLiteral(pattern)) {
      showNotice('Невозможно добавить IP', 'Для быстрого правила нужен домен, а не IP-адрес.', 'warning')
      return
    }
    if (existingPatterns.has(pattern)) {
      showNotice('Правило уже есть', `Домен «${pattern}» уже есть в списке маршрутизации.`, 'warning')
      return
    }
    const key = `${pattern}:${action}`
    setAddingKey(key)
    try {
      const next = await window.wdsk.routing.upsertDomainRule({
        pattern,
        matchType: 'domain_suffix',
        action,
        enabled: true,
        syncToZapret: action === 'direct_zapret',
        note: 'Из инспектора соединений'
      })
      await patchConfig({ domainRules: next })
      showNotice(
        `«${pattern}» → ${action === 'vpn' ? 'VPN' : 'Напрямую / Zapret'}`,
        'Правило добавлено. Перезапустите браузер или обновите вкладку для применения.',
        'info'
      )
    } catch (err) {
      showNotice(
        'Ошибка добавления правила',
        err instanceof Error ? err.message : 'Не удалось сохранить правило маршрутизации.',
        'warning'
      )
    } finally {
      setAddingKey(null)
    }
  }

  return createPortal(
    <div
      onMouseDown={(e) => {
        e.stopPropagation()
        if (e.target === e.currentTarget) onClose()
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      className="wdsk-backdrop-fade fixed inset-0 z-[9990] bg-black/55 backdrop-blur-[4px] flex items-center justify-center p-4"
    >
      <div
        onMouseDown={(e) => e.stopPropagation()}
        className="wdsk-surface-overlay wdsk-modal-spring w-full max-w-3xl rounded-2xl overflow-hidden flex flex-col max-h-[84vh] text-white"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/10">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-7 h-7 rounded-xl bg-[rgba(var(--acc-rgb),0.2)] border border-[rgba(var(--acc-rgb),0.4)] flex items-center justify-center">
              <Activity className="w-4 h-4 accent-text" />
            </span>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <span>Инспектор живых соединений</span>
                <span className="text-[11px] font-mono font-normal text-slate-400">
                  ({filtered.length})
                </span>
              </h3>
              <p className="text-[11px] text-slate-400 truncate">
                В реальном времени видно, куда идёт каждый сайт — добавляйте в VPN или Напрямую в 1 клик
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Search & controls */}
        <div className="px-4 py-2.5 border-b border-white/10 flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Фильтр по домену, процессу или маршруту..."
              className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-black/45 border border-white/12 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-white/30"
            />
          </div>
          <button
            type="button"
            onClick={() => setPaused((p) => !p)}
            className={`px-3 py-1.5 rounded-xl text-xs font-medium border cursor-pointer flex items-center gap-1.5 ${
              paused
                ? 'bg-amber-500/20 border-amber-400/40 text-amber-200'
                : 'bg-white/8 hover:bg-white/14 border-white/12 text-white'
            }`}
          >
            {paused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
            {paused ? 'Продолжить' : 'Пауза'}
          </button>
          <button
            type="button"
            onClick={() => {
              if (coreState !== 'connected') return
              void window.wdsk.routing
                .getLiveConnections()
                .then(setItems)
                .catch(() => undefined)
            }}
            className="px-2.5 py-1.5 rounded-xl text-xs bg-white/8 hover:bg-white/14 border border-white/12 text-slate-200 cursor-pointer"
            title="Обновить сейчас"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Connections Table */}
        <div className="p-3 overflow-y-auto flex-1 space-y-1.5 wdsk-scroll-mask">
          {coreState !== 'connected' ? (
            <div className="py-12 text-center text-xs text-slate-400">
              Подключите VPN, чтобы отслеживать живые соединения через Clash API.
            </div>
          ) : loading ? (
            <div className="py-12 text-center text-xs text-slate-400">Загрузка соединений...</div>
          ) : filtered.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-400">
              Активных соединений пока нет (откройте любой сайт в браузере).
            </div>
          ) : (
            filtered.map((conn) => {
              const chainStr = conn.chains.join(' → ') || 'direct'
              const isProxy = /proxy|vpn|game/i.test(chainStr)
              const isBlock = /block/i.test(chainStr)
              const rootDom = extractRootDomain(conn.host)
              const canAddDomain = Boolean(rootDom) && !isIpLiteral(rootDom)
              const alreadyAdded = canAddDomain && existingPatterns.has(rootDom)

              return (
                <div
                  key={conn.id}
                  className="px-3 py-2 rounded-xl bg-white/[0.035] hover:bg-white/[0.07] border border-white/[0.07] flex flex-wrap items-center justify-between gap-2 transition"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-xs font-semibold text-white truncate" title={conn.host}>
                        {conn.host}
                        {conn.destinationPort ? `:${conn.destinationPort}` : ''}
                      </span>
                      {conn.processName && (
                        <span className="px-1.5 py-0.5 rounded-md bg-white/8 text-[10px] font-mono text-slate-300 shrink-0">
                          {conn.processName}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 mt-0.5 text-[10px] text-slate-400 font-mono">
                      <span
                        className={`px-1.5 py-0.5 rounded border ${
                          isBlock
                            ? 'bg-rose-500/15 border-rose-400/35 text-rose-300'
                            : isProxy
                              ? 'bg-cyan-500/15 border-cyan-400/35 text-cyan-300'
                              : 'bg-emerald-500/15 border-emerald-400/35 text-emerald-300'
                        }`}
                      >
                        {chainStr}
                      </span>
                      <span>
                        ↓ {formatBytes(conn.download)} · ↑ {formatBytes(conn.upload)}
                      </span>
                      {conn.rule && <span className="truncate opacity-75">{conn.rule}</span>}
                    </div>
                  </div>

                  {canAddDomain && (
                    <div className="flex items-center gap-1.5 shrink-0">
                      {alreadyAdded ? (
                        <span className="text-[10px] text-slate-400 px-2 py-1 rounded-lg bg-white/5 border border-white/10">
                          В правилах ({rootDom})
                        </span>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={addingKey !== null}
                            onClick={() => void handleQuickRule(conn.host, 'vpn')}
                            title={`Добавить ${rootDom} через VPN`}
                            className="px-2 py-1 rounded-lg text-[10.5px] font-semibold bg-cyan-500/18 hover:bg-cyan-500/30 border border-cyan-400/40 text-cyan-200 cursor-pointer disabled:opacity-50 flex items-center gap-1 transition"
                          >
                            <Shield className="w-3 h-3" /> + В VPN
                          </button>
                          <button
                            type="button"
                            disabled={addingKey !== null}
                            onClick={() => void handleQuickRule(conn.host, 'direct_zapret')}
                            title={`Добавить ${rootDom} напрямую / Zapret`}
                            className="px-2 py-1 rounded-lg text-[10.5px] font-semibold bg-emerald-500/18 hover:bg-emerald-500/30 border border-emerald-400/40 text-emerald-200 cursor-pointer disabled:opacity-50 flex items-center gap-1 transition"
                          >
                            <Split className="w-3 h-3" /> + Напрямую
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              )
            })
          )}
        </div>
      </div>
    </div>,
    document.body
  )
}
