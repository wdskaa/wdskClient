import React, { useEffect, useState } from 'react'
import { ArrowRight, Gauge, Play, ShieldCheck, Gamepad2, Globe, Loader2, Power } from 'lucide-react'
import type { EditableTabId, WidgetInstance, WidgetType } from '../../shared/types/layout'
import { useAppStore } from '../store/useAppStore'
import { useTelemetryStore } from '../store/useTelemetryStore'
import { useClickOrInspect } from '../hooks/useClickOrInspect'
import { useAnimatedNumber } from '../hooks/useAnimatedNumber'
import { GlassCard } from '../components/common/GlassCard'
import { CountryFlagSvg } from '../components/common/CountryFlagSvg'
import { FloatingConnectButton } from '../components/connect/FloatingConnectButton'
import { RoutingModePillWidget } from '../components/connect/RoutingModePill'
import { CustomMediaWidget } from '../components/layout/CustomMediaWidget'
import { RealtimeTrafficCanvas } from '../components/charts/RealtimeTrafficCanvas'
import { ServersPage } from '../pages/ServersPage'
import { RoutingPage } from '../pages/RoutingPage'
import { SpeedtestPage } from '../pages/SpeedtestPage'
import { ExtrasPage } from '../pages/ExtrasPage'
import {
  PageHeaderWidget,
  ServersActionsWidget,
  SubscriptionInputWidget,
  SubUrlInputWidget,
  SubAddBtnWidget,
  SubJsonBtnWidget,
  SubChipsWidget,
  ServersListWidget,
  ServerGroupBoardWidget,
  RulesAddFormWidget,
  RulesDomainsListWidget,
  RulesAppsListWidget,
  RulesGameServerWidget,
  SpeedControlsWidget,
  SpeedResultsWidget,
  SpeedHistoryWidget,
  ExtrasZapretCardWidget,
  ExtrasGuardCardWidget,
  ExtrasRlCardWidget
} from './atomicPageWidgets'

export type WidgetCatalogCategory = 'atomic' | 'utility' | 'panel'
export type WidgetScaleMode = 'proportional' | 'reflow'

export interface WidgetMeta {
  type: WidgetType
  label: string
  category: WidgetCatalogCategory
  scaleMode: WidgetScaleMode
  defaultW: number
  defaultH: number
  minW: number
  minH: number
  render: (widget: WidgetInstance, tabId: EditableTabId) => React.ReactNode
}

export const EXPLODABLE_WIDGET_TYPES: ReadonlySet<WidgetType> = new Set([
  'quick-server-picker',
  'subscription-input',
  'traffic-chart',
  'connect-button'
])

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`
  return `${(n / 1024 ** 3).toFixed(2)} GB`
}

function formatUptime(startedAt: number | null, now: number): string {
  if (!startedAt) return '00:00:00'
  const sec = Math.max(0, Math.floor((now - startedAt) / 1000))
  const h = String(Math.floor(sec / 3600)).padStart(2, '0')
  const m = String(Math.floor((sec % 3600) / 60)).padStart(2, '0')
  const s = String(sec % 60).padStart(2, '0')
  return `${h}:${m}:${s}`
}

// --- Connect Orb Only (for exploded connect-button) ---
const ConnectOrbOnlyWidget: React.FC<{ widget: WidgetInstance }> = () => {
  const config = useAppStore((s) => s.config)
  const coreStatus = useAppStore((s) => s.coreStatus)
  const connect = useAppStore((s) => s.connect)
  const disconnect = useAppStore((s) => s.disconnect)
  const connected = coreStatus.state === 'connected'
  const btnCfg = config.theme.connectButton

  return (
    <div className="w-full h-full flex items-center justify-center select-none">
      <FloatingConnectButton
        shape={btnCfg.shape}
        customImagePath={btnCfg.customImagePath}
        connectedImagePath={btnCfg.connectedImagePath}
        dualModeEnabled={btnCfg.dualModeEnabled}
        customSvgPath={btnCfg.customSvgPath}
        customImagePulseAutoColor={btnCfg.customImagePulseAutoColor}
        state={coreStatus.state}
        neonGlow={btnCfg.neonGlow}
        pulseRing={btnCfg.pulseRing}
        onClick={() => {
          if (connected) void disconnect()
          else void connect()
        }}
      />
    </div>
  )
}

// --- Connect Status Text Only (for exploded connect-button + PNG badge) ---
const ConnectStatusTextWidget: React.FC<{ widget: WidgetInstance }> = ({ widget }) => {
  const config = useAppStore((s) => s.config)
  const coreStatus = useAppStore((s) => s.coreStatus)
  const [now, setNow] = useState(Date.now())

  useEffect(() => {
    if (coreStatus.state !== 'connected') return
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [coreStatus.state])

  const connected = coreStatus.state === 'connected'
  const busy = coreStatus.state === 'connecting' || coreStatus.state === 'reloading'
  const hasCustomImage = Boolean(
    config.theme.connectButton.customImagePath ||
      (config.theme.connectButton.dualModeEnabled && connected && config.theme.connectButton.connectedImagePath) ||
      (config.theme.connectButton.shape === 'custom' && config.theme.connectButton.customSvgPath)
  )

  const statusText =
    widget.customTitle ||
    (connected
      ? 'Туннель активен'
      : busy
        ? 'Подключение...'
        : coreStatus.state === 'error'
          ? 'Ошибка ядра'
          : 'Отключено')
  const subtitleText =
    widget.customSubtitle ?? `${formatUptime(coreStatus.startedAt, now)} · :${coreStatus.mixedPort}`

  return (
    <div className="w-full h-full flex flex-col items-center justify-center text-center wdsk-readable select-none">
      {hasCustomImage && (
        <div
          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold tracking-wider uppercase mb-1 border ${
            connected
              ? 'border-[rgba(var(--acc-rgb),0.55)] bg-[rgba(var(--acc-rgb),0.15)] accent-text'
              : busy
                ? 'border-amber-400/40 bg-amber-500/15 text-amber-300'
                : 'border-white/15 bg-black/35 text-slate-400'
          }`}
        >
          {busy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Power className="w-3 h-3" />}
          <span>{connected ? 'ON' : busy ? '...' : 'OFF'}</span>
        </div>
      )}
      <div className="text-sm font-bold text-white wdsk-custom-text">{statusText}</div>
      <div className="text-xs font-mono text-slate-400 mt-0.5">{subtitleText}</div>
      {coreStatus.error && (
        <div
          title={coreStatus.error}
          className="text-[11px] text-rose-400 mt-1 max-w-[260px] line-clamp-2 break-words leading-tight"
        >
          {coreStatus.error}
        </div>
      )}
    </div>
  )
}

// --- Connect Button Widget (Orb + Status) ---
const ConnectButtonWidget: React.FC<{ widget: WidgetInstance }> = ({ widget }) => {
  return (
    <div className="w-full h-full flex flex-col items-center justify-center gap-2 select-none">
      <div className="shrink-0">
        <ConnectOrbOnlyWidget widget={widget} />
      </div>
      <div className="w-full">
        <ConnectStatusTextWidget widget={widget} />
      </div>
    </div>
  )
}

// --- Active Server Info ---
const ActiveServerInfoWidget: React.FC<{ widget: WidgetInstance }> = ({ widget }) => {
  const config = useAppStore((s) => s.config)
  const servers = useAppStore((s) => s.servers)
  const coreStatus = useAppStore((s) => s.coreStatus)
  const exitIp = useAppStore((s) => s.exitIp)

  const activeServer =
    servers.find((s) => s.id === config.activeMainServerId) ??
    servers.find((s) => s.id === coreStatus.activeMainServerId) ??
    servers[0] ??
    null

  const custom = activeServer ? config.serverCustomizations?.[activeServer.id] : undefined
  const displayName = widget.customTitle || custom?.customName || activeServer?.name || 'Сервер не выбран'
  const serverFlag =
    activeServer?.countryCode && activeServer.countryCode !== 'UN'
      ? activeServer.countryCode
      : undefined
  const flagCode =
    config.mode === 'happ-bridge'
      ? exitIp?.countryCode ?? 'UN'
      : serverFlag ?? exitIp?.countryCode ?? 'UN'

  return (
    <GlassCard className="w-full h-full p-3.5 flex items-center gap-3 overflow-hidden">
      <CountryFlagSvg code={flagCode} className="w-8 h-6 shrink-0" />
      <div className="min-w-0 flex-1 wdsk-readable">
        <div className="flex items-center gap-2">
          <span className="text-sm font-bold text-white truncate wdsk-custom-text">{displayName}</span>
          {activeServer && (
            <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-white/10 text-slate-300 shrink-0">
              {activeServer.protocol === 'xray-json' ? 'JSON' : activeServer.protocol}
            </span>
          )}
        </div>
        <div className="text-xs font-mono text-slate-400 truncate mt-0.5">
          {exitIp
            ? `${exitIp.countryCode}, ${exitIp.city} · ${exitIp.ip}`
            : activeServer
              ? `${activeServer.address}:${activeServer.port}`
              : 'Добавьте подписку или JSON во вкладке Серверы'}
        </div>
      </div>
    </GlassCard>
  )
}

// --- Action Button: Speedtest ("Замер") ---
const ActionSpeedtestBtnWidget: React.FC<{ widget: WidgetInstance; tabId: EditableTabId }> = ({
  widget,
  tabId
}) => {
  const running = useAppStore((s) => s.speedtestRunning)
  const runSpeedtest = useAppStore((s) => s.runSpeedtest)
  const layoutEditMode = useAppStore((s) => s.layoutEditMode)
  const openInspector = useAppStore((s) => s.openInspector)

  const handlers = useClickOrInspect(
    () => {
      if (!running) void runSpeedtest(false)
    },
    (anchor) => openInspector({ kind: 'widget', tabId, widgetId: widget.id, anchor }),
    { disabled: layoutEditMode }
  )

  return (
    <button
      type="button"
      disabled={running}
      {...handlers}
      title="Клик — быстрый замер · Двойной клик или ПКМ — настроить"
      className="wdsk-card wdsk-radius-target w-full h-full px-3 rounded-xl text-xs font-medium text-white hover:bg-white/12 cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-50 wdsk-readable"
    >
      {running ? (
        <Loader2 className="w-3.5 h-3.5 animate-spin accent-text shrink-0" />
      ) : (
        <Gauge className="w-3.5 h-3.5 accent-text shrink-0" />
      )}
      <span className="truncate wdsk-custom-text">
        {running ? 'Замер...' : widget.customTitle || 'Замер'}
      </span>
    </button>
  )
}

// --- Action Button: Go to Servers ("Серверы →") ---
const ActionServersBtnWidget: React.FC<{ widget: WidgetInstance; tabId: EditableTabId }> = ({
  widget,
  tabId
}) => {
  const setActiveTab = useAppStore((s) => s.setActiveTab)
  const layoutEditMode = useAppStore((s) => s.layoutEditMode)
  const openInspector = useAppStore((s) => s.openInspector)

  const handlers = useClickOrInspect(
    () => setActiveTab('servers'),
    (anchor) => openInspector({ kind: 'widget', tabId, widgetId: widget.id, anchor }),
    { disabled: layoutEditMode }
  )

  return (
    <button
      type="button"
      {...handlers}
      title="Клик — открыть серверы · Двойной клик или ПКМ — настроить"
      className="wdsk-card wdsk-radius-target w-full h-full px-3 rounded-xl text-xs font-medium text-white hover:bg-white/12 cursor-pointer flex items-center justify-center gap-1.5 wdsk-readable"
    >
      <span className="truncate wdsk-custom-text">{widget.customTitle || 'Серверы'}</span>
      <ArrowRight className="w-3.5 h-3.5 shrink-0" />
    </button>
  )
}

// --- Legacy Combined Active Server Card ---
const ActiveServerCardWidget: React.FC<{ widget: WidgetInstance }> = ({ widget }) => {
  const setActiveTab = useAppStore((s) => s.setActiveTab)
  const speedtestRunning = useAppStore((s) => s.speedtestRunning)
  const runSpeedtest = useAppStore((s) => s.runSpeedtest)

  return (
    <div className="w-full h-full relative flex items-center gap-2">
      <div className="flex-1 h-full min-w-0">
        <ActiveServerInfoWidget widget={widget} />
      </div>
      <div className="flex items-center gap-1.5 shrink-0" data-no-inspector="true">
        <button
          type="button"
          disabled={speedtestRunning}
          onClick={() => void runSpeedtest(false)}
          className="px-2.5 py-1.5 rounded-xl text-xs font-medium bg-white/8 hover:bg-white/15 border border-white/12 text-white cursor-pointer flex items-center gap-1 disabled:opacity-50"
        >
          <Gauge className="w-3.5 h-3.5 accent-text" />
          {speedtestRunning ? '...' : 'Замер'}
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('servers')}
          className="px-2.5 py-1.5 rounded-xl text-xs font-medium bg-white/8 hover:bg-white/15 border border-white/12 text-white cursor-pointer flex items-center gap-1"
        >
          Серверы <ArrowRight className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  )
}

// --- Metric Download ---
const MetricDlWidget: React.FC<{ widget: WidgetInstance }> = ({ widget }) => {
  const latest = useTelemetryStore((s) => s.latest)
  const speedHistory = useAppStore((s) => s.speedHistory)
  const speedProgress = useAppStore((s) => s.speedProgress)
  const speedtestRunning = useAppStore((s) => s.speedtestRunning)
  const lastSpeed = speedHistory[0] ?? null

  const liveDownMbps = ((latest?.downBps ?? 0) * 8) / 1_000_000
  const rawDownMbps =
    speedtestRunning && speedProgress?.phase === 'dl' && speedProgress.currentMbps !== undefined
      ? speedProgress.currentMbps
      : liveDownMbps > 0.05
        ? liveDownMbps
        : lastSpeed?.downloadMbps ?? 0
  const displayDownMbps = useAnimatedNumber(rawDownMbps, 240)
  const displayDownMBs = displayDownMbps / 8

  return (
    <GlassCard className="w-full h-full p-3.5 wdsk-readable flex flex-col justify-center overflow-hidden">
      <div className="text-[11px] text-slate-400 truncate">
        {widget.customTitle || (liveDownMbps > 0.05 ? 'Загрузка (live)' : 'Загрузка')}
      </div>
      <div className="text-xl font-extrabold font-mono text-white mt-0.5 truncate wdsk-custom-text">
        {displayDownMbps.toFixed(1)} <span className="text-xs font-normal text-slate-400">Мбит</span>
      </div>
      <div className="text-[11px] font-mono accent-text mt-0.5 truncate">
        {displayDownMBs.toFixed(2)} МБ/с · {formatBytes(latest?.sessionDownBytes ?? 0)}
      </div>
    </GlassCard>
  )
}

// --- Metric Upload ---
const MetricUlWidget: React.FC<{ widget: WidgetInstance }> = ({ widget }) => {
  const latest = useTelemetryStore((s) => s.latest)
  const speedHistory = useAppStore((s) => s.speedHistory)
  const speedProgress = useAppStore((s) => s.speedProgress)
  const speedtestRunning = useAppStore((s) => s.speedtestRunning)
  const lastSpeed = speedHistory[0] ?? null

  const liveUpMbps = ((latest?.upBps ?? 0) * 8) / 1_000_000
  const rawUpMbps =
    speedtestRunning && speedProgress?.phase === 'ul' && speedProgress.currentMbps !== undefined
      ? speedProgress.currentMbps
      : liveUpMbps > 0.05
        ? liveUpMbps
        : lastSpeed?.uploadMbps ?? 0
  const displayUpMbps = useAnimatedNumber(rawUpMbps, 240)
  const displayUpMBs = displayUpMbps / 8

  return (
    <GlassCard className="w-full h-full p-3.5 wdsk-readable flex flex-col justify-center overflow-hidden">
      <div className="text-[11px] text-slate-400 truncate">
        {widget.customTitle || (liveUpMbps > 0.05 ? 'Выгрузка (live)' : 'Выгрузка')}
      </div>
      <div className="text-xl font-extrabold font-mono text-white mt-0.5 truncate wdsk-custom-text">
        {displayUpMbps.toFixed(1)} <span className="text-xs font-normal text-slate-400">Мбит</span>
      </div>
      <div className="text-[11px] font-mono text-purple-300 mt-0.5 truncate">
        {displayUpMBs.toFixed(2)} МБ/с · {formatBytes(latest?.sessionUpBytes ?? 0)}
      </div>
    </GlassCard>
  )
}

// --- Metric Ping ---
const MetricPingWidget: React.FC<{ widget: WidgetInstance }> = ({ widget }) => {
  const latest = useTelemetryStore((s) => s.latest)
  const animatedPing = useAnimatedNumber(latest?.pingMs ?? 0, 220)
  return (
    <GlassCard className="w-full h-full p-3.5 wdsk-readable flex flex-col justify-center overflow-hidden">
      <div className="text-[11px] text-slate-400 truncate">{widget.customTitle || 'Пинг / Джиттер'}</div>
      <div className="text-xl font-extrabold font-mono text-white mt-0.5 truncate wdsk-custom-text">
        {latest?.pingMs != null ? `${Math.round(animatedPing)}` : '—'}{' '}
        <span className="text-xs font-normal text-slate-400">мс</span>
      </div>
      <div className="text-[11px] font-mono text-emerald-400 mt-0.5 truncate">
        {latest?.jitterMs != null ? `±${latest.jitterMs} мс` : 'ожидание'}
      </div>
    </GlassCard>
  )
}

// --- Traffic Chart (Full) ---
const TrafficChartWidget: React.FC<{ widget: WidgetInstance }> = ({ widget }) => (
  <GlassCard className="w-full h-full p-3 flex flex-col gap-1.5 overflow-hidden">
    <div className="flex items-center justify-between text-xs wdsk-readable shrink-0">
      <span className="font-semibold text-white truncate wdsk-custom-text">
        {widget.customTitle || 'Трафик в реальном времени'}
      </span>
      <span className="text-[11px] text-slate-400 shrink-0">↓ DL · ↑ UL</span>
    </div>
    <div className="flex-1 min-h-0 w-full">
      <RealtimeTrafficCanvas accentKey={widget.style?.accentColor} />
    </div>
  </GlassCard>
)

// --- Traffic Canvas Only (for exploded traffic-chart) ---
const TrafficCanvasOnlyWidget: React.FC<{ widget: WidgetInstance }> = ({ widget }) => (
  <GlassCard className="w-full h-full p-1.5 overflow-hidden">
    <RealtimeTrafficCanvas accentKey={widget.style?.accentColor} />
  </GlassCard>
)

// --- Single Server Pill Widget (standalone floating server button) ---
const ServerPillWidget: React.FC<{ widget: WidgetInstance; tabId: EditableTabId }> = ({
  widget,
  tabId
}) => {
  const servers = useAppStore((s) => s.servers)
  const config = useAppStore((s) => s.config)
  const selectServer = useAppStore((s) => s.selectServer)
  const layoutEditMode = useAppStore((s) => s.layoutEditMode)
  const openInspector = useAppStore((s) => s.openInspector)

  const server =
    servers.find((s) => s.id === widget.props?.serverId) ?? servers[0] ?? null
  const custom = server ? config.serverCustomizations?.[server.id] : undefined
  const active = Boolean(server && config.activeMainServerId === server.id)

  const handlers = useClickOrInspect(
    () => {
      if (server) void selectServer(server.id, 'main')
    },
    (anchor) => openInspector({ kind: 'widget', tabId, widgetId: widget.id, anchor }),
    { disabled: layoutEditMode }
  )

  if (!server) {
    return (
      <GlassCard className="w-full h-full px-3 flex items-center justify-center text-xs text-slate-400">
        Выберите сервер (двойной клик)
      </GlassCard>
    )
  }

  const label = widget.customTitle || custom?.customName || server.name
  const showPing = widget.props?.showPing ?? true
  const showProtocol = widget.props?.showProtocol ?? false
  const dotColor = custom?.accentColor || (active ? 'var(--acc)' : 'rgba(148,163,184,0.45)')

  return (
    <button
      type="button"
      {...handlers}
      title="Клик — переключить сервер · Двойной клик или ПКМ — настроить плашку"
      style={
        active
          ? {
              borderColor: custom?.accentColor || 'rgba(var(--acc-rgb), 0.88)',
              backgroundColor: custom?.accentColor
                ? `${custom.accentColor}26`
                : 'rgba(var(--acc-rgb), 0.18)',
              boxShadow: custom?.accentColor
                ? `0 0 18px ${custom.accentColor}48, inset 0 0 12px ${custom.accentColor}22`
                : '0 0 18px rgba(var(--acc-rgb), 0.36), inset 0 0 12px rgba(var(--acc-rgb), 0.16)'
            }
          : undefined
      }
      className={`wdsk-card wdsk-radius-target w-full h-full px-3 rounded-xl flex items-center justify-between gap-2 text-left cursor-pointer transition-all duration-200 ${
        active ? 'opacity-100' : 'opacity-75 hover:opacity-100 hover:border-white/30'
      }`}
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <span className="relative flex items-center justify-center w-3 h-3 shrink-0">
          {active && (
            <span
              className="absolute inset-0 rounded-full animate-ping opacity-55"
              style={{ backgroundColor: dotColor }}
            />
          )}
          <span
            className={`relative rounded-full transition-all duration-300 ${
              active ? 'w-2.5 h-2.5' : 'w-2 h-2 opacity-50'
            }`}
            style={{
              backgroundColor: dotColor,
              boxShadow: active ? `0 0 8px ${dotColor}, 0 0 16px ${dotColor}` : 'none'
            }}
          />
        </span>
        <CountryFlagSvg code={server.countryCode} className="w-5 h-3.5 shrink-0" />
        <span
          className={`text-xs truncate wdsk-readable wdsk-custom-text ${
            active ? 'font-bold text-white' : 'font-medium text-slate-200'
          }`}
        >
          {label}
        </span>
        {showProtocol && (
          <span className="text-[10px] font-mono text-slate-400 uppercase shrink-0">
            {server.protocol === 'xray-json' ? 'JSON' : server.protocol}
          </span>
        )}
      </div>
      <div className="shrink-0 font-mono text-[11px] font-semibold">
        {active && !showPing ? (
          <span className="accent-text">ON</span>
        ) : showPing && server.lastLatencyMs != null ? (
          <span className={server.lastLatencyMs < 140 ? 'text-emerald-400' : 'text-amber-300'}>
            {server.lastLatencyMs}ms
          </span>
        ) : active ? (
          <span className="accent-text">ON</span>
        ) : null}
      </div>
    </button>
  )
}

// --- Quick Server Picker Widget ---
const QuickServerPickerWidget: React.FC<{ widget: WidgetInstance }> = ({ widget }) => {
  const servers = useAppStore((s) => s.servers)
  const config = useAppStore((s) => s.config)
  const selectServer = useAppStore((s) => s.selectServer)

  const selectedIds = widget.props?.serverIds ?? []
  const list =
    selectedIds.length > 0
      ? selectedIds.map((id) => servers.find((s) => s.id === id)).filter((s): s is NonNullable<typeof s> => Boolean(s))
      : servers.slice(0, 4)

  const frameless = Boolean(widget.style?.frameless)

  return (
    <GlassCard className={`w-full h-full flex flex-col gap-1.5 overflow-hidden ${frameless ? 'p-0.5' : 'p-3'}`}>
      {!frameless && (
        <div className="text-xs font-semibold text-white truncate wdsk-readable wdsk-custom-text">
          {widget.customTitle || 'Быстрый выбор серверов'}
        </div>
      )}
      {list.length === 0 ? (
        <div className="text-[11px] text-slate-400 my-auto text-center">Нет серверов</div>
      ) : (
        <div className="space-y-1.5 overflow-y-auto pr-0.5 flex-1">
          {list.map((srv) => {
            const active = config.activeMainServerId === srv.id
            const custom = config.serverCustomizations?.[srv.id]
            const dotColor = custom?.accentColor || (active ? 'var(--acc)' : 'rgba(148,163,184,0.45)')
            return (
              <button
                key={srv.id}
                type="button"
                onClick={() => void selectServer(srv.id, 'main')}
                style={
                  active
                    ? {
                        borderColor: custom?.accentColor || 'rgba(var(--acc-rgb), 0.85)',
                        backgroundColor: custom?.accentColor
                          ? `${custom.accentColor}26`
                          : 'rgba(var(--acc-rgb), 0.18)',
                        boxShadow: custom?.accentColor
                          ? `0 0 14px ${custom.accentColor}40`
                          : '0 0 14px rgba(var(--acc-rgb), 0.32)'
                      }
                    : undefined
                }
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl border text-left cursor-pointer transition-all duration-200 ${
                  active
                    ? 'text-white font-semibold'
                    : 'border-white/10 bg-black/35 hover:bg-white/10 text-slate-200 opacity-80 hover:opacity-100 backdrop-blur-md'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="relative flex items-center justify-center w-2.5 h-2.5 shrink-0">
                    {active && (
                      <span
                        className="absolute inset-0 rounded-full animate-ping opacity-55"
                        style={{ backgroundColor: dotColor }}
                      />
                    )}
                    <span
                      className={`relative rounded-full ${active ? 'w-2 h-2' : 'w-1.5 h-1.5 opacity-45'}`}
                      style={{
                        backgroundColor: dotColor,
                        boxShadow: active ? `0 0 8px ${dotColor}` : 'none'
                      }}
                    />
                  </span>
                  <CountryFlagSvg code={srv.countryCode} className="w-5 h-3.5 shrink-0" />
                  <span className="text-xs truncate wdsk-readable">{custom?.customName || srv.name}</span>
                </div>
                {active && <span className="text-[10px] font-mono accent-text shrink-0">ON</span>}
              </button>
            )
          })}
        </div>
      )}
    </GlassCard>
  )
}

// --- Quick Speedtest Action Widget ---
const QuickSpeedtestBtnWidget: React.FC<{ widget: WidgetInstance; tabId: EditableTabId }> = ({
  widget,
  tabId
}) => {
  const running = useAppStore((s) => s.speedtestRunning)
  const runSpeedtest = useAppStore((s) => s.runSpeedtest)
  const speedProgress = useAppStore((s) => s.speedProgress)
  const layoutEditMode = useAppStore((s) => s.layoutEditMode)
  const openInspector = useAppStore((s) => s.openInspector)

  const handlers = useClickOrInspect(
    () => {
      if (!running) void runSpeedtest(true)
    },
    (anchor) => openInspector({ kind: 'widget', tabId, widgetId: widget.id, anchor }),
    { disabled: layoutEditMode }
  )

  return (
    <GlassCard className="w-full h-full p-3 flex flex-col justify-center gap-2">
      <div className="text-xs font-semibold text-white truncate wdsk-readable wdsk-custom-text">
        {widget.customTitle || 'Быстрый замер'}
      </div>
      <button
        type="button"
        disabled={running}
        {...handlers}
        className="w-full py-2 rounded-xl text-xs font-semibold text-slate-950 accent-bg cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-50"
      >
        <Play className="w-3.5 h-3.5" />
        {running ? `${speedProgress?.progressPct ?? 10}%...` : 'Тест DL / UL / UDP'}
      </button>
    </GlassCard>
  )
}

// --- Zapret Mini Status ---
const ZapretStatusWidget: React.FC<{ widget: WidgetInstance }> = ({ widget }) => {
  const config = useAppStore((s) => s.config)
  const zapretHealth = useAppStore((s) => s.zapretHealth)
  return (
    <GlassCard className="w-full h-full p-3.5 flex flex-col justify-center gap-1.5 wdsk-readable">
      <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
        <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
        <span className="truncate wdsk-custom-text">{widget.customTitle || 'Zapret DPI'}</span>
      </div>
      <div className="text-[11px] font-mono text-emerald-300 truncate">
        {config.zapret.activeStrategyFile ?? 'служба zapret'}
      </div>
      <div className="text-[11px] text-slate-400 truncate">
        {zapretHealth
          ? `YT:${zapretHealth.youtubeOk ? 'OK' : '✗'} · DC:${zapretHealth.discordVoiceOk ? 'OK' : '✗'} · RB:${zapretHealth.robloxUdpOk ? 'OK' : '✗'}`
          : 'Нажмите «Проверить» в Доп. функциях'}
      </div>
    </GlassCard>
  )
}

// --- RL TUN Mini Status ---
const RlTunStatusWidget: React.FC<{ widget: WidgetInstance }> = ({ widget }) => {
  const coreStatus = useAppStore((s) => s.coreStatus)
  const activeGameBanner = useAppStore((s) => s.activeGameBanner)
  return (
    <GlassCard className="w-full h-full p-3.5 flex flex-col justify-center gap-1.5 wdsk-readable">
      <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
        <Gamepad2 className="w-4 h-4 text-purple-300 shrink-0" />
        <span className="truncate wdsk-custom-text">{widget.customTitle || 'Rocket League TUN'}</span>
      </div>
      <div className="text-xs font-mono text-purple-300">
        {coreStatus.tunActive ? 'TUN АКТИВЕН' : 'АВТО-РЕЖИМ'}
      </div>
      <div className="text-[11px] text-slate-400 truncate">
        {activeGameBanner ? `Игра: ${activeGameBanner}` : 'Ожидание запуска игры'}
      </div>
    </GlassCard>
  )
}

// --- IP / Geo Badge ---
const IpGeoBadgeWidget: React.FC<{ widget: WidgetInstance }> = ({ widget }) => {
  const exitIp = useAppStore((s) => s.exitIp)
  return (
    <GlassCard className="w-full h-full p-3 flex items-center gap-2.5 wdsk-readable">
      {exitIp ? <CountryFlagSvg code={exitIp.countryCode} /> : <Globe className="w-5 h-5 text-slate-400" />}
      <div className="min-w-0">
        <div className="text-xs font-semibold text-white truncate wdsk-custom-text">
          {widget.customTitle || (exitIp ? `${exitIp.countryCode}, ${exitIp.city}` : 'Внешний IP')}
        </div>
        <div className="text-[11px] font-mono text-slate-400 truncate">
          {exitIp ? `${exitIp.ip} · ${exitIp.colo}` : 'Подключите VPN'}
        </div>
      </div>
    </GlassCard>
  )
}

// --- Registry ---
export const WIDGET_REGISTRY: Record<WidgetType, WidgetMeta> = {
  // Atomic Common
  'page-header': {
    type: 'page-header',
    label: 'Заголовок страницы',
    category: 'atomic',
    scaleMode: 'proportional',
    defaultW: 440,
    defaultH: 56,
    minW: 140,
    minH: 28,
    render: (w) => <PageHeaderWidget widget={w} />
  },
  'server-pill': {
    type: 'server-pill',
    label: 'Плашка одного сервера',
    category: 'atomic',
    scaleMode: 'proportional',
    defaultW: 204,
    defaultH: 46,
    minW: 120,
    minH: 32,
    render: (w, tabId) => <ServerPillWidget widget={w} tabId={tabId} />
  },

  // Atomic Dashboard
  'routing-mode-pill': {
    type: 'routing-mode-pill',
    label: 'Режим маршрутизации (Гибрид/Прокси/TUN)',
    category: 'atomic',
    scaleMode: 'proportional',
    defaultW: 216,
    defaultH: 38,
    minW: 150,
    minH: 32,
    render: (w, tabId) => <RoutingModePillWidget widget={w} tabId={tabId} />
  },
  'connect-button': {
    type: 'connect-button',
    label: 'Кнопка подключения',
    category: 'atomic',
    scaleMode: 'proportional',
    defaultW: 236,
    defaultH: 280,
    minW: 140,
    minH: 170,
    render: (w) => <ConnectButtonWidget widget={w} />
  },
  'connect-orb-only': {
    type: 'connect-orb-only',
    label: 'Кнопка подключения (только форма)',
    category: 'atomic',
    scaleMode: 'proportional',
    defaultW: 204,
    defaultH: 204,
    minW: 120,
    minH: 120,
    render: (w) => <ConnectOrbOnlyWidget widget={w} />
  },
  'connect-status-text': {
    type: 'connect-status-text',
    label: 'Статус туннеля и таймер',
    category: 'atomic',
    scaleMode: 'proportional',
    defaultW: 210,
    defaultH: 60,
    minW: 120,
    minH: 38,
    render: (w) => <ConnectStatusTextWidget widget={w} />
  },
  'active-server-info': {
    type: 'active-server-info',
    label: 'Инфо активного сервера',
    category: 'atomic',
    scaleMode: 'proportional',
    defaultW: 376,
    defaultH: 86,
    minW: 200,
    minH: 56,
    render: (w) => <ActiveServerInfoWidget widget={w} />
  },
  'action-speedtest-btn': {
    type: 'action-speedtest-btn',
    label: 'Кнопка «Замер»',
    category: 'atomic',
    scaleMode: 'proportional',
    defaultW: 104,
    defaultH: 48,
    minW: 68,
    minH: 32,
    render: (w, tabId) => <ActionSpeedtestBtnWidget widget={w} tabId={tabId} />
  },
  'action-servers-btn': {
    type: 'action-servers-btn',
    label: 'Кнопка «Серверы →»',
    category: 'atomic',
    scaleMode: 'proportional',
    defaultW: 112,
    defaultH: 48,
    minW: 72,
    minH: 32,
    render: (w, tabId) => <ActionServersBtnWidget widget={w} tabId={tabId} />
  },
  'metric-dl': {
    type: 'metric-dl',
    label: 'Загрузка (Мбит/МБ)',
    category: 'atomic',
    scaleMode: 'proportional',
    defaultW: 190,
    defaultH: 92,
    minW: 120,
    minH: 64,
    render: (w) => <MetricDlWidget widget={w} />
  },
  'metric-ul': {
    type: 'metric-ul',
    label: 'Выгрузка (Мбит/МБ)',
    category: 'atomic',
    scaleMode: 'proportional',
    defaultW: 190,
    defaultH: 92,
    minW: 120,
    minH: 64,
    render: (w) => <MetricUlWidget widget={w} />
  },
  'metric-ping': {
    type: 'metric-ping',
    label: 'Пинг / Джиттер',
    category: 'atomic',
    scaleMode: 'proportional',
    defaultW: 190,
    defaultH: 92,
    minW: 120,
    minH: 64,
    render: (w) => <MetricPingWidget widget={w} />
  },
  'traffic-chart': {
    type: 'traffic-chart',
    label: 'График трафика',
    category: 'atomic',
    scaleMode: 'reflow',
    defaultW: 604,
    defaultH: 152,
    minW: 180,
    minH: 68,
    render: (w) => <TrafficChartWidget widget={w} />
  },
  'traffic-canvas-only': {
    type: 'traffic-canvas-only',
    label: 'Только линии графика трафика',
    category: 'atomic',
    scaleMode: 'reflow',
    defaultW: 560,
    defaultH: 110,
    minW: 140,
    minH: 44,
    render: (w) => <TrafficCanvasOnlyWidget widget={w} />
  },

  // Utilities
  'quick-server-picker': {
    type: 'quick-server-picker',
    label: 'Быстрый выбор серверов',
    category: 'utility',
    scaleMode: 'reflow',
    defaultW: 236,
    defaultH: 210,
    minW: 160,
    minH: 96,
    render: (w) => <QuickServerPickerWidget widget={w} />
  },
  'quick-speedtest-btn': {
    type: 'quick-speedtest-btn',
    label: 'Кнопка полного замера',
    category: 'utility',
    scaleMode: 'proportional',
    defaultW: 200,
    defaultH: 96,
    minW: 140,
    minH: 72,
    render: (w, tabId) => <QuickSpeedtestBtnWidget widget={w} tabId={tabId} />
  },
  'zapret-status': {
    type: 'zapret-status',
    label: 'Статус Zapret',
    category: 'utility',
    scaleMode: 'proportional',
    defaultW: 260,
    defaultH: 112,
    minW: 170,
    minH: 80,
    render: (w) => <ZapretStatusWidget widget={w} />
  },
  'rl-tun-status': {
    type: 'rl-tun-status',
    label: 'Статус RL TUN',
    category: 'utility',
    scaleMode: 'proportional',
    defaultW: 260,
    defaultH: 112,
    minW: 170,
    minH: 80,
    render: (w) => <RlTunStatusWidget widget={w} />
  },
  'ip-geo-badge': {
    type: 'ip-geo-badge',
    label: 'Внешний IP и флаг',
    category: 'utility',
    scaleMode: 'proportional',
    defaultW: 240,
    defaultH: 74,
    minW: 160,
    minH: 56,
    render: (w) => <IpGeoBadgeWidget widget={w} />
  },
  'custom-media': {
    type: 'custom-media',
    label: 'Своё медиа (фото / GIF / видео)',
    category: 'utility',
    scaleMode: 'reflow',
    defaultW: 260,
    defaultH: 180,
    minW: 80,
    minH: 80,
    render: (w) => <CustomMediaWidget widget={w} />
  },

  // Atomic Servers
  'servers-actions': {
    type: 'servers-actions',
    label: 'Кнопки серверов (+Группа/Тест)',
    category: 'atomic',
    scaleMode: 'reflow',
    defaultW: 408,
    defaultH: 44,
    minW: 200,
    minH: 36,
    render: (w) => <ServersActionsWidget widget={w} />
  },
  'subscription-input': {
    type: 'subscription-input',
    label: 'Строка ввода подписки + JSON',
    category: 'atomic',
    scaleMode: 'reflow',
    defaultW: 864,
    defaultH: 106,
    minW: 320,
    minH: 64,
    render: (w) => <SubscriptionInputWidget widget={w} />
  },
  'sub-url-input': {
    type: 'sub-url-input',
    label: 'Поле ссылки подписки',
    category: 'atomic',
    scaleMode: 'reflow',
    defaultW: 460,
    defaultH: 40,
    minW: 160,
    minH: 32,
    render: (w) => <SubUrlInputWidget widget={w} />
  },
  'sub-add-btn': {
    type: 'sub-add-btn',
    label: 'Кнопка «+ Добавить» подписку',
    category: 'atomic',
    scaleMode: 'proportional',
    defaultW: 104,
    defaultH: 40,
    minW: 72,
    minH: 30,
    render: (w) => <SubAddBtnWidget widget={w} />
  },
  'sub-json-btn': {
    type: 'sub-json-btn',
    label: 'Кнопка «JSON»',
    category: 'atomic',
    scaleMode: 'proportional',
    defaultW: 80,
    defaultH: 40,
    minW: 60,
    minH: 30,
    render: (w) => <SubJsonBtnWidget widget={w} />
  },
  'sub-chips': {
    type: 'sub-chips',
    label: 'Чипы подписок',
    category: 'atomic',
    scaleMode: 'reflow',
    defaultW: 400,
    defaultH: 34,
    minW: 120,
    minH: 28,
    render: (w) => <SubChipsWidget widget={w} />
  },
  'servers-list': {
    type: 'servers-list',
    label: 'Все серверы (основной список)',
    category: 'atomic',
    scaleMode: 'reflow',
    defaultW: 864,
    defaultH: 440,
    minW: 280,
    minH: 160,
    render: (w) => <ServersListWidget widget={w} />
  },
  'server-group': {
    type: 'server-group',
    label: 'Группа серверов',
    category: 'atomic',
    scaleMode: 'reflow',
    defaultW: 864,
    defaultH: 190,
    minW: 260,
    minH: 100,
    render: (w) => <ServerGroupBoardWidget widget={w} />
  },

  // Atomic Rules
  'rules-add-form': {
    type: 'rules-add-form',
    label: 'Форма добавления домена',
    category: 'atomic',
    scaleMode: 'reflow',
    defaultW: 864,
    defaultH: 112,
    minW: 320,
    minH: 84,
    render: (w) => <RulesAddFormWidget widget={w} />
  },
  'rules-domains-list': {
    type: 'rules-domains-list',
    label: 'Список доменов (VPN / Zapret)',
    category: 'atomic',
    scaleMode: 'reflow',
    defaultW: 864,
    defaultH: 256,
    minW: 280,
    minH: 140,
    render: (w) => <RulesDomainsListWidget widget={w} />
  },
  'rules-apps-list': {
    type: 'rules-apps-list',
    label: 'Приложения (основной VPN / Zapret)',
    category: 'atomic',
    scaleMode: 'reflow',
    defaultW: 864,
    defaultH: 220,
    minW: 280,
    minH: 140,
    render: (w) => <RulesAppsListWidget widget={w} />
  },
  'rules-game-server': {
    type: 'rules-game-server',
    label: 'Игровой сервер и список игр',
    category: 'atomic',
    scaleMode: 'reflow',
    defaultW: 864,
    defaultH: 280,
    minW: 280,
    minH: 160,
    render: (w) => <RulesGameServerWidget widget={w} />
  },

  // Atomic Speedtest
  'speed-controls': {
    type: 'speed-controls',
    label: 'Кнопка запуска Speedtest',
    category: 'atomic',
    scaleMode: 'reflow',
    defaultW: 336,
    defaultH: 48,
    minW: 200,
    minH: 40,
    render: (w) => <SpeedControlsWidget widget={w} />
  },
  'speed-results': {
    type: 'speed-results',
    label: 'Карточки замера DL/UL/UDP',
    category: 'atomic',
    scaleMode: 'reflow',
    defaultW: 864,
    defaultH: 148,
    minW: 300,
    minH: 96,
    render: (w) => <SpeedResultsWidget widget={w} />
  },
  'speed-history': {
    type: 'speed-history',
    label: 'История и рейтинг замеров',
    category: 'atomic',
    scaleMode: 'reflow',
    defaultW: 864,
    defaultH: 320,
    minW: 320,
    minH: 140,
    render: (w) => <SpeedHistoryWidget widget={w} />
  },

  // Atomic Extras
  'extras-zapret-card': {
    type: 'extras-zapret-card',
    label: 'Доктор / Автоподбор Zapret',
    category: 'atomic',
    scaleMode: 'reflow',
    defaultW: 864,
    defaultH: 204,
    minW: 320,
    minH: 120,
    render: (w) => <ExtrasZapretCardWidget widget={w} />
  },
  'extras-guard-card': {
    type: 'extras-guard-card',
    label: 'NetworkGuard + Chrome',
    category: 'atomic',
    scaleMode: 'reflow',
    defaultW: 424,
    defaultH: 196,
    minW: 260,
    minH: 140,
    render: (w) => <ExtrasGuardCardWidget widget={w} />
  },
  'extras-rl-card': {
    type: 'extras-rl-card',
    label: 'ИИ-лаунчеры + Happ',
    category: 'atomic',
    scaleMode: 'reflow',
    defaultW: 424,
    defaultH: 160,
    minW: 260,
    minH: 120,
    render: (w) => <ExtrasRlCardWidget widget={w} />
  },

  // Ready-made Panels
  'active-server-card': {
    type: 'active-server-card',
    label: 'Панель активного сервера (с кнопками)',
    category: 'panel',
    scaleMode: 'reflow',
    defaultW: 596,
    defaultH: 86,
    minW: 320,
    minH: 72,
    render: (w) => <ActiveServerCardWidget widget={w} />
  },
  'servers-page-block': {
    type: 'servers-page-block',
    label: 'Готовая панель «Серверы»',
    category: 'panel',
    scaleMode: 'reflow',
    defaultW: 864,
    defaultH: 620,
    minW: 420,
    minH: 300,
    render: () => <div className="w-full h-full overflow-y-auto pr-1"><ServersPage /></div>
  },
  'rules-page-block': {
    type: 'rules-page-block',
    label: 'Готовая панель «Маршрутизация»',
    category: 'panel',
    scaleMode: 'reflow',
    defaultW: 864,
    defaultH: 620,
    minW: 420,
    minH: 300,
    render: () => <div className="w-full h-full overflow-y-auto pr-1"><RoutingPage /></div>
  },
  'speed-page-block': {
    type: 'speed-page-block',
    label: 'Готовая панель «Тест скорости»',
    category: 'panel',
    scaleMode: 'reflow',
    defaultW: 864,
    defaultH: 620,
    minW: 420,
    minH: 300,
    render: () => <div className="w-full h-full overflow-y-auto pr-1"><SpeedtestPage /></div>
  },
  'extras-page-block': {
    type: 'extras-page-block',
    label: 'Готовая панель «Доп. функции»',
    category: 'panel',
    scaleMode: 'reflow',
    defaultW: 864,
    defaultH: 620,
    minW: 420,
    minH: 300,
    render: () => <div className="w-full h-full overflow-y-auto pr-1"><ExtrasPage /></div>
  }
}

export const CATALOG_WIDGET_TYPES: WidgetType[] = [
  // Atomic
  'routing-mode-pill',
  'server-pill',
  'page-header',
  'connect-button',
  'connect-orb-only',
  'connect-status-text',
  'active-server-info',
  'action-speedtest-btn',
  'action-servers-btn',
  'metric-dl',
  'metric-ul',
  'metric-ping',
  'traffic-chart',
  'traffic-canvas-only',
  'servers-actions',
  'subscription-input',
  'sub-url-input',
  'sub-add-btn',
  'sub-json-btn',
  'sub-chips',
  'servers-list',
  'rules-add-form',
  'rules-domains-list',
  'rules-apps-list',
  'rules-game-server',
  'speed-controls',
  'speed-results',
  'speed-history',
  'extras-zapret-card',
  'extras-guard-card',
  'extras-rl-card',
  // Utilities
  'quick-server-picker',
  'quick-speedtest-btn',
  'zapret-status',
  'rl-tun-status',
  'ip-geo-badge',
  // Ready-made Panels
  'active-server-card',
  'servers-page-block',
  'rules-page-block',
  'speed-page-block',
  'extras-page-block'
]
