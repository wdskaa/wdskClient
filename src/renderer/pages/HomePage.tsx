import React, { useEffect, useState } from 'react'
import { ArrowRight, AlertTriangle, Radio, Gauge, Loader2 } from 'lucide-react'
import { useAppStore } from '../store/useAppStore'
import { getTunModeBadge } from '../../shared/smartAppPresets'
import { useTelemetryStore } from '../store/useTelemetryStore'
import { GlassCard } from '../components/common/GlassCard'
import { CountryFlagSvg } from '../components/common/CountryFlagSvg'
import { FloatingConnectButton } from '../components/connect/FloatingConnectButton'
import { RealtimeTrafficCanvas } from '../components/charts/RealtimeTrafficCanvas'

function formatSpeed(bps: number): { mbps: string; mbs: string } {
  const mbps = (bps * 8) / 1_000_000
  const mbs = bps / 1_000_000
  return {
    mbps: mbps >= 10 ? mbps.toFixed(1) : mbps.toFixed(2),
    mbs: mbs >= 10 ? mbs.toFixed(1) : mbs.toFixed(2)
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function formatDuration(startedAt: number | null, now: number): string {
  if (!startedAt) return '00:00:00'
  const sec = Math.max(0, Math.floor((now - startedAt) / 1000))
  const hh = String(Math.floor(sec / 3600)).padStart(2, '0')
  const mm = String(Math.floor((sec % 3600) / 60)).padStart(2, '0')
  const ss = String(sec % 60).padStart(2, '0')
  return `${hh}:${mm}:${ss}`
}

export const HomePage: React.FC = () => {
  const config = useAppStore((s) => s.config)
  const servers = useAppStore((s) => s.servers)
  const coreStatus = useAppStore((s) => s.coreStatus)
  const exitIp = useAppStore((s) => s.exitIp)
  const activeGameBanner = useAppStore((s) => s.activeGameBanner)
  const connect = useAppStore((s) => s.connect)
  const disconnect = useAppStore((s) => s.disconnect)
  const setActiveTab = useAppStore((s) => s.setActiveTab)
  const speedProgress = useAppStore((s) => s.speedProgress)
  const speedHistory = useAppStore((s) => s.speedHistory)
  const quickTesting = useAppStore((s) => s.speedtestRunning)
  const runSpeedtest = useAppStore((s) => s.runSpeedtest)

  const latest = useTelemetryStore((s) => s.latest)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (coreStatus.state !== 'connected') return
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [coreStatus.state])

  const activeServer = servers.find((s) => s.id === config.activeMainServerId) ?? servers[0] ?? null
  const dl = formatSpeed(latest.downBps)
  const ul = formatSpeed(latest.upBps)

  // Show live channel speedtest numbers during test, or last measured channel speed when idle (0.00)
  const lastBench = speedHistory[0] ?? null
  const liveDlMbps =
    quickTesting && speedProgress?.phase === 'dl' && speedProgress.currentMbps !== undefined
      ? speedProgress.currentMbps.toFixed(1)
      : latest.downBps > 5000
        ? dl.mbps
        : lastBench
          ? lastBench.downloadMbps.toFixed(1)
          : dl.mbps
  const liveDlMbs = (Number(liveDlMbps) / 8).toFixed(2)

  const liveUlMbps =
    quickTesting && speedProgress?.phase === 'ul' && speedProgress.currentMbps !== undefined
      ? speedProgress.currentMbps.toFixed(1)
      : latest.upBps > 5000
        ? ul.mbps
        : lastBench
          ? lastBench.uploadMbps.toFixed(1)
          : ul.mbps
  const liveUlMbs = (Number(liveUlMbps) / 8).toFixed(2)

  const handleQuickChannelTest = (): void => {
    void runSpeedtest(false)
  }

  const handleToggle = (): void => {
    if (coreStatus.state === 'connected') {
      void disconnect()
    } else {
      void connect()
    }
  }

  const statusText =
    coreStatus.state === 'connected'
      ? coreStatus.mode === 'happ-bridge'
        ? 'Мост к Happ активен'
        : 'Туннель sing-box активен'
      : coreStatus.state === 'connecting'
        ? 'Подключение...'
        : coreStatus.state === 'reloading'
          ? 'Переключение сервера...'
          : coreStatus.state === 'error'
            ? 'Ошибка подключения'
            : 'Отключено (только Zapret)'

  return (
    <div className="space-y-4">
      {coreStatus.error && (
        <GlassCard className="p-3.5 border-rose-500/40 bg-rose-500/10 flex items-center gap-3 text-xs text-rose-200">
          <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
          <span className="truncate">{coreStatus.error}</span>
        </GlassCard>
      )}

      {activeGameBanner && (
        <GlassCard className="p-3 border-purple-400/35 bg-purple-500/10 flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 text-purple-200">
            <Radio className="w-4 h-4 text-purple-400 animate-pulse" />
            <span>
              Обнаружена игра <strong className="text-white">{activeGameBanner}</strong> — Per-App TUN{' '}
              {coreStatus.tunActive ? 'активен (игровой VLESS)' : 'готов'}
            </span>
          </div>
        </GlassCard>
      )}

      <div className="grid grid-cols-1 md:grid-cols-[240px_1fr] gap-5 items-center">
        {/* Floating Connect Button — intentionally NO card/board behind it */}
        <div className="flex flex-col items-center justify-center text-center py-3 space-y-3">
          <FloatingConnectButton
            shape={config.theme.connectButton.shape}
            customSvgPath={config.theme.connectButton.customSvgPath}
            state={coreStatus.state}
            neonGlow={config.theme.connectButton.neonGlow && config.theme.surface.lightEffects}
            pulseRing={config.theme.connectButton.pulseRing && config.theme.surface.animations}
            onClick={handleToggle}
          />
          <div className="wdsk-readable">
            <div className="text-sm font-semibold text-white">{statusText}</div>
            <div className="text-xs font-mono text-slate-300/80 mt-0.5">
              {formatDuration(coreStatus.startedAt, now)} · 127.0.0.1:{coreStatus.mixedPort}
            </div>
            {(() => {
              const badge = getTunModeBadge(coreStatus)
              if (!badge) return null
              return (
                <div className="mt-1.5 flex justify-center">
                  <span
                    title={badge.title}
                    className={`text-[10px] px-2 py-0.5 rounded-md border font-mono ${badge.className}`}
                  >
                    {badge.label}
                  </span>
                </div>
              )
            })()}
          </div>
        </div>

        {/* Right Column: Active Server + Live Metrics + Traffic Chart */}
        <div className="space-y-3 min-w-0">
          <GlassCard className="p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <CountryFlagSvg
                code={exitIp?.countryCode ?? activeServer?.countryCode ?? 'UN'}
                className="w-8 h-6 rounded shadow shrink-0"
              />
              <div className="min-w-0 wdsk-readable">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-semibold text-white text-sm truncate">
                    {config.mode === 'happ-bridge'
                      ? 'Happ Bridge (ZiP / локальный порт 10808)'
                      : activeServer?.name ?? 'Сервер не выбран'}
                  </span>
                  <span
                    className="text-[11px] px-2 py-0.5 rounded-md font-mono uppercase"
                    style={{
                      background: 'rgba(var(--acc-rgb), 0.16)',
                      color: 'var(--acc)'
                    }}
                  >
                    {config.mode === 'happ-bridge'
                      ? 'BRIDGE'
                      : activeServer?.protocol ?? 'CORE'}
                  </span>
                </div>
                <div className="text-xs text-slate-300/80 mt-0.5 truncate font-mono">
                  {exitIp
                    ? `${exitIp.countryCode}${exitIp.city ? `, ${exitIp.city}` : ''} · ${exitIp.ip}${exitIp.colo ? ` · CF:${exitIp.colo}` : ''}`
                    : activeServer
                      ? `${activeServer.address}:${activeServer.port}`
                      : 'Выберите сервер во вкладке «Серверы»'}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={quickTesting || coreStatus.state !== 'connected'}
                onClick={() => void handleQuickChannelTest()}
                title="Быстрый онлайн-замер скорости канала (как в test-vpn-speed.bat)"
                className="px-3 py-1.5 rounded-xl text-xs font-medium bg-white/8 hover:bg-white/14 border border-white/12 text-white cursor-pointer flex items-center gap-1.5 disabled:opacity-40 transition"
              >
                {quickTesting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin accent-text" />
                ) : (
                  <Gauge className="w-3.5 h-3.5 accent-text" />
                )}
                {quickTesting
                  ? `${speedProgress?.phase === 'ul' ? '↑' : '↓'} ${speedProgress?.progressPct ?? 0}%`
                  : 'Замер'}
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('servers')}
                className="px-3 py-1.5 rounded-xl text-xs font-medium bg-white/8 hover:bg-white/14 border border-white/12 text-white cursor-pointer flex items-center gap-1.5 transition"
              >
                Серверы <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </GlassCard>

          {/* 3 Live Telemetry Tiles */}
          <div className="grid grid-cols-3 gap-3">
            <GlassCard className="p-3.5 min-w-0 wdsk-readable">
              <div className="text-xs text-slate-400">
                {quickTesting && speedProgress?.phase === 'dl'
                  ? 'Загрузка (тест...)'
                  : latest.downBps > 5000
                    ? 'Загрузка (сейчас)'
                    : lastBench
                      ? 'Загрузка (канал)'
                      : 'Загрузка'}
              </div>
              <div className="text-lg font-bold font-mono text-white mt-0.5 truncate">
                {liveDlMbps} <span className="text-xs font-normal text-slate-400">Мбит</span>
              </div>
              <div className="text-xs accent-text font-mono">
                {liveDlMbs} МБ/с · {formatBytes(latest.sessionDownBytes)}
              </div>
            </GlassCard>

            <GlassCard className="p-3.5 min-w-0 wdsk-readable">
              <div className="text-xs text-slate-400">
                {quickTesting && speedProgress?.phase === 'ul'
                  ? 'Выгрузка (тест...)'
                  : latest.upBps > 5000
                    ? 'Выгрузка (сейчас)'
                    : lastBench
                      ? 'Выгрузка (канал)'
                      : 'Выгрузка'}
              </div>
              <div className="text-lg font-bold font-mono text-white mt-0.5 truncate">
                {liveUlMbps} <span className="text-xs font-normal text-slate-400">Мбит</span>
              </div>
              <div className="text-xs text-purple-300 font-mono">
                {liveUlMbs} МБ/с · {formatBytes(latest.sessionUpBytes)}
              </div>
            </GlassCard>

            <GlassCard className="p-3.5 min-w-0 wdsk-readable">
              <div className="text-xs text-slate-400">Пинг / Джиттер</div>
              <div className="text-lg font-bold font-mono text-white mt-0.5 truncate">
                {latest.pingMs !== null ? `${latest.pingMs} мс` : '—'}
              </div>
              <div className="text-xs text-emerald-400 font-mono">
                {latest.jitterMs !== null ? `±${latest.jitterMs} мс` : 'ожидание'}
              </div>
            </GlassCard>
          </div>

          {/* Live Traffic Sparkline */}
          <GlassCard className="p-4">
            <div className="flex items-center justify-between text-xs mb-2 wdsk-readable">
              <span className="text-slate-200 font-medium">Трафик в реальном времени</span>
              <span className="text-slate-400 font-mono">↓ Скачивание · ↑ Отдача</span>
            </div>
            <RealtimeTrafficCanvas />
          </GlassCard>
        </div>
      </div>
    </div>
  )
}
