import React, { useState } from 'react'
import { Play, Square, Trash2 } from 'lucide-react'
import { useAppStore } from '../store/useAppStore'
import { GlassCard } from '../components/common/GlassCard'
import { TogglePill } from '../components/common/TogglePill'
import { CountryFlagSvg } from '../components/common/CountryFlagSvg'

export const SpeedtestPage: React.FC = () => {
  const speedHistory = useAppStore((s) => s.speedHistory)
  const speedProgress = useAppStore((s) => s.speedProgress)
  const running = useAppStore((s) => s.speedtestRunning)
  const error = useAppStore((s) => s.speedtestError)
  const runSpeedtest = useAppStore((s) => s.runSpeedtest)
  const cancelSpeedtest = useAppStore((s) => s.cancelSpeedtest)
  const setSpeedHistory = useAppStore((s) => s.setSpeedHistory)

  const [includeUdp, setIncludeUdp] = useState(true)

  const latest = speedHistory[0] ?? null

  const handleRun = (): void => {
    void runSpeedtest(includeUdp)
  }

  const handleCancel = (): void => {
    void cancelSpeedtest()
  }

  const phaseLabel: Record<string, string> = {
    ping: 'Измеряю пинг...',
    dl: 'Загрузка (4 потока Cloudflare)...',
    ul: 'Выгрузка (3 потока Cloudflare)...',
    udp: 'UDP-тест (40 пакетов, включая 1150B для RL)...'
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 wdsk-readable">
        <div>
          <h2 className="text-base font-bold text-white">Тест скорости и UDP-пинга</h2>
          <p className="text-xs text-slate-400">
            Cloudflare multi-stream + SOCKS5 UDP тест (проверка дропов крупных пакетов 1150B для Rocket League)
          </p>
        </div>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-slate-300">
            <span>UDP-тест</span>
            <TogglePill checked={includeUdp} onChange={setIncludeUdp} disabled={running} />
          </label>
          {running ? (
            <button
              type="button"
              onClick={() => void handleCancel()}
              className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-rose-500/25 border border-rose-400/40 text-rose-200 cursor-pointer flex items-center gap-1.5"
            >
              <Square className="w-3.5 h-3.5" /> Стоп
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleRun()}
              className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-950 accent-bg accent-glow cursor-pointer flex items-center gap-1.5"
            >
              <Play className="w-3.5 h-3.5" /> Запустить тест
            </button>
          )}
        </div>
      </div>

      {error && <GlassCard className="p-3 text-xs text-rose-300 border-rose-400/35">{error}</GlassCard>}

      {running && speedProgress && (
        <GlassCard className="p-3.5 space-y-2">
          <div className="flex justify-between text-xs">
            <span className="text-white font-medium">{phaseLabel[speedProgress.phase]}</span>
            <span className="font-mono accent-text">
              {speedProgress.currentMbps !== undefined
                ? `${speedProgress.currentMbps} Мбит/с (${(speedProgress.currentMbps / 8).toFixed(1)} МБ/с) · `
                : ''}
              {speedProgress.progressPct}%
            </span>
          </div>
          <div className="w-full h-2 rounded-full bg-white/10 overflow-hidden">
            <div
              className="h-full accent-bg transition-all duration-200"
              style={{ width: `${speedProgress.progressPct}%` }}
            />
          </div>
        </GlassCard>
      )}

      {/* Latest Result Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <GlassCard className="p-4 text-center wdsk-readable">
          <div className="text-xs text-slate-400">Загрузка</div>
          <div className="text-2xl font-extrabold font-mono accent-text mt-1">
            {latest ? latest.downloadMbps.toFixed(1) : '—'}
          </div>
          <div className="text-xs text-slate-400 mt-0.5 font-mono">
            {latest ? `Мбит/с · ${(latest.downloadMbps / 8).toFixed(1)} МБ/с` : 'Мбит/с'}
          </div>
        </GlassCard>

        <GlassCard className="p-4 text-center wdsk-readable">
          <div className="text-xs text-slate-400">Выгрузка</div>
          <div className="text-2xl font-extrabold font-mono text-purple-300 mt-1">
            {latest ? latest.uploadMbps.toFixed(1) : '—'}
          </div>
          <div className="text-xs text-slate-400 mt-0.5 font-mono">
            {latest ? `Мбит/с · ${(latest.uploadMbps / 8).toFixed(1)} МБ/с` : 'Мбит/с'}
          </div>
        </GlassCard>

        <GlassCard className="p-4 text-center wdsk-readable">
          <div className="text-xs text-slate-400">UDP / Пинг</div>
          <div className="text-2xl font-extrabold font-mono text-emerald-400 mt-1">
            {latest?.udp ? `${latest.udp.avgPingMs} мс` : latest ? `${latest.pingMs} мс` : '—'}
          </div>
          <div className="text-xs text-slate-400 mt-0.5 font-mono">
            {latest?.udp
              ? `Потери ${latest.udp.lossPercent}% · RL 1150B: ${latest.udp.largePacketPassed ? 'OK ✓' : 'ДРОП ✗'}`
              : latest
                ? `Джиттер ±${latest.jitterMs} мс`
                : 'нет замеров'}
          </div>
        </GlassCard>
      </div>

      {/* History / Ranked Table */}
      <GlassCard className="p-4 space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-white">История и рейтинг замеров</span>
          {speedHistory.length > 0 && (
            <button
              type="button"
              onClick={async () => {
                await window.wdsk.speedtest.clearHistory()
                setSpeedHistory([])
              }}
              className="text-xs text-slate-400 hover:text-rose-400 cursor-pointer flex items-center gap-1"
            >
              <Trash2 className="w-3.5 h-3.5" /> Очистить
            </button>
          )}
        </div>

        {speedHistory.length === 0 ? (
          <div className="text-xs text-slate-400 py-4 text-center">
            Запустите тест — результаты и рейтинг сохранятся здесь автоматически.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left min-w-[520px]">
              <thead className="text-slate-400 border-b border-white/10">
                <tr>
                  <th className="py-2 pr-2">Сервер</th>
                  <th className="py-2 pr-2">Загрузка</th>
                  <th className="py-2 pr-2">Выгрузка</th>
                  <th className="py-2 pr-2">Пинг</th>
                  <th className="py-2">UDP / RL</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5 font-mono text-slate-200">
                {speedHistory.slice(0, 15).map((r) => (
                  <tr key={r.id}>
                    <td className="py-2 pr-2 font-sans">
                      <div className="flex items-center gap-2">
                        <CountryFlagSvg code={r.countryCode} className="w-5 h-3.5 rounded-xs" />
                        <span className="truncate max-w-[170px]">{r.serverName}</span>
                      </div>
                    </td>
                    <td className="py-2 pr-2 accent-text">
                      {r.downloadMbps.toFixed(1)} ({(r.downloadMbps / 8).toFixed(1)} МБ/с)
                    </td>
                    <td className="py-2 pr-2 text-purple-300">
                      {r.uploadMbps.toFixed(1)} ({(r.uploadMbps / 8).toFixed(1)} МБ/с)
                    </td>
                    <td className="py-2 pr-2">{r.pingMs} мс</td>
                    <td className="py-2">
                      {r.udp ? (
                        <span className={r.udp.largePacketPassed ? 'text-emerald-400' : 'text-rose-400'}>
                          {r.udp.lossPercent}% · {r.udp.largePacketPassed ? 'RL OK' : 'RL DROP'}
                        </span>
                      ) : (
                        <span className="text-slate-500">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </GlassCard>
    </div>
  )
}
