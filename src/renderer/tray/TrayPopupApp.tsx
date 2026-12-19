import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  AppWindow,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  ClipboardPaste,
  Compass,
  Copy,
  Globe,
  Loader2,
  LogOut,
  Power,
  Shield,
  ShieldCheck,
  Split
} from 'lucide-react'
import { DEFAULT_CONFIG } from '../../shared/constants'
import type { AppConfig, RoutingMode } from '../../shared/types/config'
import type { ClipboardImportResult } from '../../shared/types/ipc'
import type { ServerNode } from '../../shared/types/server'
import type { CoreStatus, IpGeoInfo, TrafficTick } from '../../shared/types/telemetry'
import { CountryFlagSvg } from '../components/common/CountryFlagSvg'
import appIconUrl from '../assets/app-icon.png'
import { TrayServersView } from './TrayServersView'
import { TrayRoutingView } from './TrayRoutingView'

type TrayView = 'main' | 'servers' | 'routing'

function formatRate(bps: number): string {
  const mbps = (bps * 8) / 1_000_000
  if (mbps >= 10) return `${mbps.toFixed(1)} Мбит`
  if (mbps >= 0.1) return `${mbps.toFixed(2)} Мбит`
  const kbps = (bps * 8) / 1000
  return `${Math.max(0, Math.round(kbps))} Кбит`
}

function routingShortLabel(mode: RoutingMode): string {
  if (mode === 'tun') return 'Весь ПК (TUN)'
  if (mode === 'system-proxy') return 'Прокси'
  return 'Гибрид'
}

export const TrayPopupApp: React.FC = () => {
  const [view, setView] = useState<TrayView>('main')
  const [config, setConfig] = useState<AppConfig>(DEFAULT_CONFIG)
  const [servers, setServers] = useState<ServerNode[]>([])
  const [coreStatus, setCoreStatus] = useState<CoreStatus>({
    state: 'disconnected',
    mode: 'core',
    tunActive: false,
    happAlive: false,
    mixedPort: 12080,
    clashApiPort: 19090,
    activeMainServerId: null,
    activeGameServerId: null,
    startedAt: null
  })
  const [tick, setTick] = useState<TrafficTick | null>(null)
  const [exitIp, setExitIp] = useState<IpGeoInfo | null>(null)
  const [zapretStatus, setZapretStatus] = useState<{ installed: boolean; running: boolean } | null>(null)
  const [zapretBusy, setZapretBusy] = useState(false)
  const [connectAction, setConnectAction] = useState<'connect' | 'disconnect' | null>(null)
  const [routingBusy, setRoutingBusy] = useState(false)
  const [importBusy, setImportBusy] = useState(false)
  const [importFeedback, setImportFeedback] = useState<ClipboardImportResult | null>(null)
  const [copiedIp, setCopiedIp] = useState(false)
  const [refreshingSubs, setRefreshingSubs] = useState(false)
  const [testingProgress, setTestingProgress] = useState<{ done: number; total: number } | null>(null)

  const cardRef = useRef<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const feedbackTimerRef = useRef<number | null>(null)
  const copyTimerRef = useRef<number | null>(null)
  const syncSeqRef = useRef(0)

  const showFeedback = useCallback((res: ClipboardImportResult) => {
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current)
      feedbackTimerRef.current = null
    }
    setImportFeedback(res)
    feedbackTimerRef.current = window.setTimeout(() => {
      feedbackTimerRef.current = null
      setImportFeedback(null)
    }, 3200)
  }, [])

  const syncAll = useCallback(async () => {
    const seq = ++syncSeqRef.current
    try {
      const [cfg, srvList, status, telem, zapret] = await Promise.all([
        window.wdsk.config.get(),
        window.wdsk.servers.list(),
        window.wdsk.core.getStatus(),
        window.wdsk.tray.getLastTelemetry(),
        window.wdsk.extras.getZapretServiceStatus().catch(() => null)
      ])
      if (seq !== syncSeqRef.current) return
      setConfig(cfg)
      setServers(srvList)
      setCoreStatus(status)
      setTick(status.state === 'connected' ? telem.tick : null)
      setExitIp(status.state === 'connected' ? telem.ip : null)
      if (zapret) {
        setZapretStatus({ installed: zapret.installed, running: zapret.running })
      }
    } catch {
      // ignore transient startup sync error
    }
  }, [])

  useEffect(() => {
    void syncAll()

    const offs = [
      window.wdsk.onEvent('core:state', (st) => {
        setCoreStatus(st)
        if (st.state === 'disconnected') {
          setTick(null)
          setExitIp(null)
        }
      }),
      window.wdsk.onEvent('telemetry:tick', (t) => setTick(t)),
      window.wdsk.onEvent('telemetry:ip', (ip) => setExitIp(ip)),
      window.wdsk.onEvent('config:updated', (cfg) => setConfig(cfg)),
      window.wdsk.onEvent('servers:updated', (list) => setServers(list)),
      window.wdsk.onEvent('server:testProgress', (p) => {
        setTestingProgress(p.done >= p.total ? null : { done: p.done, total: p.total })
        setServers((prev) =>
          prev.map((srv) => (srv.id === p.serverId ? { ...srv, lastLatencyMs: p.latencyMs } : srv))
        )
      }),
      window.wdsk.onEvent('tray:opened', ({ resetToMain, skipSync }) => {
        if (resetToMain) setView('main')
        if (!skipSync) void syncAll()
      })
    ]

    return () => {
      for (const off of offs) off()
      if (feedbackTimerRef.current !== null) window.clearTimeout(feedbackTimerRef.current)
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
    }
  }, [syncAll])

  // Report dynamic card height to main process so popup grows upward from taskbar seamlessly
  useLayoutEffect(() => {
    const cardEl = cardRef.current
    const innerEl = contentRef.current
    if (!cardEl || !innerEl) return

    const report = (): void => {
      // +2px accent bar +2px borders, measured on inner content so max-h clamp still reports full desired height
      const h = Math.ceil(Math.max(cardEl.scrollHeight, innerEl.getBoundingClientRect().height + 4))
      if (h > 40) {
        window.wdsk.tray.resize(h + 24) // +12px top & +12px bottom transparent glow margin
      }
    }

    report()
    const ro = new ResizeObserver(() => report())
    ro.observe(innerEl)
    ro.observe(cardEl)
    return () => ro.disconnect()
  }, [])

  // Escape key: subview -> main, main -> hide popup
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      if (view !== 'main') {
        setView('main')
      } else {
        window.wdsk.tray.hide()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [view])

  const activeSrv =
    servers.find((s) => s.id === config.activeMainServerId) ??
    servers.find((s) => s.id === coreStatus.activeMainServerId) ??
    servers[0] ??
    null

  const activeName = activeSrv
    ? config.serverCustomizations?.[activeSrv.id]?.customName?.trim() || activeSrv.name
    : 'Сервер не выбран'

  const isConnected = coreStatus.state === 'connected'
  const isTransitioning =
    connectAction !== null || coreStatus.state === 'connecting' || coreStatus.state === 'reloading'
  const routingMode: RoutingMode = config.network?.routingMode ?? 'hybrid'
  const serverFlag =
    activeSrv?.countryCode && activeSrv.countryCode !== 'UN' ? activeSrv.countryCode : undefined
  const displayFlagCode =
    config.mode === 'happ-bridge'
      ? exitIp?.countryCode ?? 'UN'
      : serverFlag ?? (isConnected && exitIp?.countryCode ? exitIp.countryCode : 'UN')

  const handleToggleConnect = async (): Promise<void> => {
    if (isTransitioning) return
    const action: 'connect' | 'disconnect' = isConnected ? 'disconnect' : 'connect'
    setConnectAction(action)
    try {
      if (action === 'disconnect') {
        await window.wdsk.core.disconnect()
      } else {
        await window.wdsk.core.connect()
      }
    } catch (err) {
      showFeedback({
        ok: false,
        message:
          err instanceof Error
            ? err.message.slice(0, 88)
            : action === 'disconnect'
              ? 'Ошибка отключения'
              : 'Ошибка подключения',
        addedCount: 0
      })
    } finally {
      setConnectAction(null)
    }
  }

  const handleSelectServer = async (serverId: string): Promise<void> => {
    setView('main')
    try {
      await window.wdsk.core.selectServer(serverId, 'main')
    } catch (err) {
      showFeedback({
        ok: false,
        message: err instanceof Error ? err.message.slice(0, 88) : 'Не удалось переключить сервер',
        addedCount: 0
      })
    }
  }

  const handleSelectRoutingMode = async (mode: RoutingMode): Promise<void> => {
    if (routingBusy) return
    setRoutingBusy(true)
    setView('main')
    try {
      await window.wdsk.core.setRoutingMode(mode)
    } catch (err) {
      showFeedback({
        ok: false,
        message: err instanceof Error ? err.message.slice(0, 88) : 'Ошибка смены режима',
        addedCount: 0
      })
    } finally {
      setRoutingBusy(false)
    }
  }

  const handleToggleZapret = async (): Promise<void> => {
    if (zapretBusy || !zapretStatus?.installed) return
    setZapretBusy(true)
    try {
      const next = await window.wdsk.extras.toggleZapretService()
      setZapretStatus({ installed: next.installed, running: next.running })
      if (next.error) {
        showFeedback({ ok: false, message: next.error.slice(0, 88), addedCount: 0 })
      }
    } catch (err) {
      showFeedback({
        ok: false,
        message: err instanceof Error ? err.message.slice(0, 88) : 'Ошибка переключения Zapret',
        addedCount: 0
      })
    } finally {
      setZapretBusy(false)
    }
  }

  const handleImportClipboard = async (): Promise<void> => {
    if (importBusy) return
    setImportBusy(true)
    try {
      const res = await window.wdsk.tray.importClipboard()
      showFeedback(res)
    } catch (err) {
      showFeedback({
        ok: false,
        message: err instanceof Error ? err.message.slice(0, 88) : 'Ошибка импорта из буфера',
        addedCount: 0
      })
    } finally {
      setImportBusy(false)
    }
  }

  const handleCopyIp = (): void => {
    if (!exitIp?.ip) return
    window.wdsk.tray.copyText(exitIp.ip)
    setCopiedIp(true)
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null
      setCopiedIp(false)
    }, 1600)
  }

  const handleRefreshSubs = async (): Promise<void> => {
    if (refreshingSubs) return
    setRefreshingSubs(true)
    try {
      const list = await window.wdsk.servers.refreshSubscriptions()
      setServers(list)
    } catch (err) {
      showFeedback({
        ok: false,
        message: err instanceof Error ? err.message.slice(0, 88) : 'Ошибка обновления подписок',
        addedCount: 0
      })
    } finally {
      setRefreshingSubs(false)
    }
  }

  const handleRunPingTest = async (): Promise<void> => {
    if (testingProgress) {
      try {
        await window.wdsk.servers.cancelAutoTest()
      } catch {
        // ignore cancel error
      }
      setTestingProgress(null)
      return
    }
    setTestingProgress({ done: 0, total: servers.length })
    try {
      const updated = await window.wdsk.servers.autoTestAll()
      setServers(updated)
    } catch {
      // ignore ping test error
    } finally {
      setTestingProgress(null)
    }
  }

  return (
    <div className="p-3 w-[332px] select-none bg-transparent">
      <div
        ref={cardRef}
        className="wdsk-tray-shell relative rounded-2xl max-h-[calc(100vh-24px)] overflow-y-auto overflow-x-hidden text-[#f4f6fb]"
      >
        {/* Top signature violet-blue gradient hairline */}
        <div className="wdsk-tray-accent-bar h-[2px] w-full shrink-0" />

        {/* Subtle violet-blue corner aura glows */}
        <div
          aria-hidden
          className="pointer-events-none absolute -top-12 -left-10 w-36 h-36 rounded-full bg-[#7c5cff]/25 blur-2xl"
        />
        <div
          aria-hidden
          className="pointer-events-none absolute -bottom-14 -right-10 w-36 h-36 rounded-full bg-[#38bdf8]/20 blur-2xl"
        />

        <div ref={contentRef} className="relative z-10">
          {view === 'servers' ? (
            <TrayServersView
              config={config}
              servers={servers}
              activeServerId={activeSrv?.id ?? null}
              testingProgress={testingProgress}
              refreshingSubs={refreshingSubs}
              onBack={() => setView('main')}
              onSelectServer={(id) => void handleSelectServer(id)}
              onRefreshSubs={() => void handleRefreshSubs()}
              onRunPingTest={() => void handleRunPingTest()}
            />
          ) : view === 'routing' ? (
            <TrayRoutingView
              activeMode={routingMode}
              busy={routingBusy}
              onBack={() => setView('main')}
              onSelectMode={(mode) => void handleSelectRoutingMode(mode)}
            />
          ) : (
            <div className="wdsk-tray-slide-in-left">
              {/* Branded Status Header */}
              <div className="px-3.5 pt-3 pb-2.5 border-b border-white/[0.08]">
                <div className="flex items-center gap-2.5">
                  {/* Round country flag with glowing live status indicator */}
                  <div className="relative shrink-0">
                    <div
                      className={`w-9 h-9 rounded-full overflow-hidden ring-2 transition-all duration-300 bg-slate-900 ${
                        isConnected
                          ? 'ring-[#7c5cff]/80 shadow-[0_0_16px_rgba(124,92,255,0.65)]'
                          : isTransitioning
                            ? 'ring-[#38bdf8]/75 animate-pulse'
                            : 'ring-white/15'
                      }`}
                    >
                      <CountryFlagSvg
                        code={displayFlagCode}
                        className="w-full h-full object-cover scale-[1.35]"
                      />
                    </div>
                    <span
                      className={`absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-[#0b1020] ${
                        isConnected
                          ? 'bg-[#38bdf8] shadow-[0_0_8px_#38bdf8]'
                          : isTransitioning
                            ? 'bg-[#a78bfa] animate-pulse'
                            : 'bg-slate-500'
                      }`}
                    />
                  </div>

                  {/* Brand + Status + Active Server */}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <img src={appIconUrl} alt="" className="w-3.5 h-3.5 rounded-[4px] shrink-0" />
                      <span className="text-[10px] font-bold tracking-wide text-slate-300">
                        wdskClient
                      </span>
                      <span
                        className={`ml-auto px-1.5 py-0.5 rounded-md text-[9px] font-bold uppercase tracking-wider border ${
                          isConnected
                            ? 'bg-[#38bdf8]/15 text-[#7dd3fc] border-[#38bdf8]/40'
                            : isTransitioning
                              ? 'bg-[#7c5cff]/20 text-[#c4b5fd] border-[#7c5cff]/45'
                              : 'bg-white/[0.05] text-slate-400 border-white/[0.08]'
                        }`}
                      >
                        {isConnected ? 'Подключено' : isTransitioning ? 'Подключение' : 'Отключено'}
                      </span>
                    </div>
                    <div className="text-[13px] font-semibold text-white truncate mt-0.5 leading-tight">
                      {activeName}
                    </div>
                  </div>
                </div>

                {/* Live telemetry strip when connected */}
                {isConnected && (
                  <div className="mt-2.5 px-2.5 py-1.5 rounded-xl bg-white/[0.04] border border-[#7c5cff]/25 flex items-center justify-between gap-2 text-[10px]">
                    <div className="flex items-center gap-2 font-mono text-slate-200 min-w-0">
                      <span className="flex items-center gap-0.5 text-[#7dd3fc]">
                        <ArrowDown className="w-2.5 h-2.5 shrink-0" />
                        {formatRate(tick?.downBps ?? 0)}
                      </span>
                      <span className="flex items-center gap-0.5 text-[#c4b5fd]">
                        <ArrowUp className="w-2.5 h-2.5 shrink-0" />
                        {formatRate(tick?.upBps ?? 0)}
                      </span>
                      {tick?.pingMs != null && (
                        <span className="text-emerald-400 font-semibold">{tick.pingMs}ms</span>
                      )}
                    </div>

                    {exitIp?.ip && (
                      <button
                        type="button"
                        onClick={handleCopyIp}
                        title="Нажмите, чтобы скопировать Exit IP"
                        className="flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[#7c5cff]/18 hover:bg-[#7c5cff]/32 border border-[#7c5cff]/35 text-[#e2e8f0] font-mono text-[9.5px] shrink-0 transition cursor-pointer"
                      >
                        {copiedIp ? (
                          <>
                            <Check className="w-2.5 h-2.5 text-emerald-400" />
                            <span className="text-emerald-300">OK</span>
                          </>
                        ) : (
                          <>
                            <span>{exitIp.ip}</span>
                            <Copy className="w-2.5 h-2.5 text-[#a78bfa]" />
                          </>
                        )}
                      </button>
                    )}
                  </div>
                )}

                {/* Primary Connect / Disconnect Button */}
                <button
                  type="button"
                  disabled={isTransitioning}
                  onClick={() => void handleToggleConnect()}
                  className={`mt-2.5 w-full h-9 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 transition-all duration-200 cursor-pointer disabled:opacity-75 ${
                    isConnected
                      ? 'wdsk-tray-disconnect-btn text-rose-100'
                      : 'wdsk-tray-primary-btn text-white hover:brightness-110 active:scale-[0.985]'
                  }`}
                >
                  {isTransitioning ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Power className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {isTransitioning
                      ? connectAction === 'disconnect'
                        ? 'Отключение...'
                        : coreStatus.state === 'reloading'
                          ? 'Переключение...'
                          : 'Подключение...'
                      : isConnected
                        ? 'Отключиться'
                        : 'Подключиться'}
                  </span>
                </button>
              </div>

              {/* Action Rows */}
              <div className="p-2 space-y-0.5">
                {/* Switch Server */}
                <button
                  type="button"
                  onClick={() => setView('servers')}
                  className="wdsk-tray-row w-full px-2.5 py-2 rounded-xl flex items-center gap-2.5 text-left cursor-pointer"
                >
                  <span className="w-6 h-6 rounded-lg bg-[#7c5cff]/18 border border-[#7c5cff]/30 flex items-center justify-center text-[#a78bfa] shrink-0">
                    <Globe className="w-3.5 h-3.5" />
                  </span>
                  <span className="text-xs font-medium text-slate-100 flex-1 truncate">
                    Сменить сервер
                  </span>
                  <span className="text-[10px] text-slate-400 max-w-[96px] truncate">
                    {activeSrv ? activeSrv.countryCode.toUpperCase() : '—'}
                    {activeSrv?.lastLatencyMs != null ? ` · ${activeSrv.lastLatencyMs}ms` : ''}
                  </span>
                  <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                </button>

                {/* Routing Mode (analogue of Transport Mode in Happ) */}
                <button
                  type="button"
                  onClick={() => setView('routing')}
                  className="wdsk-tray-row w-full px-2.5 py-2 rounded-xl flex items-center gap-2.5 text-left cursor-pointer"
                >
                  <span className="w-6 h-6 rounded-lg bg-[#38bdf8]/15 border border-[#38bdf8]/30 flex items-center justify-center text-[#7dd3fc] shrink-0">
                    {routingMode === 'tun' ? (
                      <Shield className="w-3.5 h-3.5" />
                    ) : routingMode === 'system-proxy' ? (
                      <Globe className="w-3.5 h-3.5" />
                    ) : (
                      <Split className="w-3.5 h-3.5" />
                    )}
                  </span>
                  <span className="text-xs font-medium text-slate-100 flex-1 truncate">
                    Режим маршрутизации
                  </span>
                  <span className="px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-[#7c5cff]/20 text-[#c4b5fd] border border-[#7c5cff]/30 shrink-0">
                    {routingShortLabel(routingMode)}
                  </span>
                  <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                </button>

                {/* Zapret Quick Toggle (wdskClient exclusive) */}
                <button
                  type="button"
                  disabled={zapretBusy || !zapretStatus?.installed}
                  onClick={() => void handleToggleZapret()}
                  className="wdsk-tray-row w-full px-2.5 py-2 rounded-xl flex items-center gap-2.5 text-left cursor-pointer disabled:opacity-55"
                >
                  <span className="w-6 h-6 rounded-lg bg-[#5b7cfa]/18 border border-[#5b7cfa]/35 flex items-center justify-center text-[#93c5fd] shrink-0">
                    {zapretBusy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <ShieldCheck className="w-3.5 h-3.5" />
                    )}
                  </span>
                  <span className="text-xs font-medium text-slate-100 flex-1 truncate">
                    Zapret (DPI)
                  </span>
                  {zapretStatus === null ? (
                    <span className="text-[10px] text-slate-500">...</span>
                  ) : !zapretStatus.installed ? (
                    <span className="px-1.5 py-0.5 rounded-md text-[10px] bg-white/[0.06] text-slate-400">
                      Нет службы
                    </span>
                  ) : (
                    <span
                      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold border transition ${
                        zapretStatus.running
                          ? 'bg-emerald-500/18 text-emerald-300 border-emerald-400/40 shadow-[0_0_10px_-2px_rgba(16,185,129,0.5)]'
                          : 'bg-white/[0.06] text-slate-400 border-white/12'
                      }`}
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          zapretStatus.running ? 'bg-emerald-400' : 'bg-slate-500'
                        }`}
                      />
                      {zapretStatus.running ? 'ВКЛ' : 'ВЫКЛ'}
                    </span>
                  )}
                </button>

                <div className="my-1.5 h-px bg-gradient-to-r from-transparent via-white/[0.1] to-transparent" />

                {/* Import from Clipboard */}
                <button
                  type="button"
                  disabled={importBusy}
                  onClick={() => void handleImportClipboard()}
                  className="wdsk-tray-row w-full px-2.5 py-2 rounded-xl flex items-center gap-2.5 text-left cursor-pointer disabled:opacity-60"
                >
                  <span className="w-6 h-6 rounded-lg bg-white/[0.06] border border-white/[0.09] flex items-center justify-center text-[#c4b5fd] shrink-0">
                    {importBusy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <ClipboardPaste className="w-3.5 h-3.5" />
                    )}
                  </span>
                  <span className="text-xs font-medium text-slate-100 flex-1 truncate">
                    Импорт из буфера обмена
                  </span>
                </button>

                {importFeedback && (
                  <div
                    className={`mx-1.5 px-2.5 py-1.5 rounded-lg text-[10.5px] font-medium border flex items-center gap-1.5 ${
                      importFeedback.ok
                        ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-200'
                        : 'bg-amber-500/15 border-amber-400/35 text-amber-200'
                    }`}
                  >
                    <span className="truncate">{importFeedback.message}</span>
                  </div>
                )}

                {/* Open Routing tab in main window */}
                <button
                  type="button"
                  onClick={() => void window.wdsk.tray.openTab('rules')}
                  className="wdsk-tray-row w-full px-2.5 py-2 rounded-xl flex items-center gap-2.5 text-left cursor-pointer"
                >
                  <span className="w-6 h-6 rounded-lg bg-white/[0.06] border border-white/[0.09] flex items-center justify-center text-[#7dd3fc] shrink-0">
                    <Compass className="w-3.5 h-3.5" />
                  </span>
                  <span className="text-xs font-medium text-slate-100 flex-1 truncate">
                    Маршрутизация
                  </span>
                  <span className="text-[10px] text-slate-400">
                    {(config.domainRules ?? []).length} правил
                  </span>
                </button>
              </div>

              {/* Footer: Show Window & Quit */}
              <div className="px-2 pb-2 pt-1.5 border-t border-white/[0.08] grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => void window.wdsk.tray.openTab('dashboard')}
                  className="h-8 px-2.5 rounded-xl bg-white/[0.05] hover:bg-[#7c5cff]/22 border border-white/[0.08] hover:border-[#7c5cff]/45 text-[11px] font-semibold text-slate-100 flex items-center justify-center gap-1.5 transition cursor-pointer"
                >
                  <AppWindow className="w-3.5 h-3.5 text-[#a78bfa]" />
                  <span>Показать окно</span>
                </button>
                <button
                  type="button"
                  onClick={() => window.wdsk.window.quit()}
                  className="h-8 px-2.5 rounded-xl bg-white/[0.04] hover:bg-rose-500/20 border border-white/[0.08] hover:border-rose-400/45 text-[11px] font-semibold text-slate-300 hover:text-rose-200 flex items-center justify-center gap-1.5 transition cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Выйти</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
