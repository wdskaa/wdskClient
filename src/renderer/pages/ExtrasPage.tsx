import React, { useEffect, useState } from 'react'
import { Stethoscope, RotateCcw, ShieldCheck, Rocket, Square, Power, Search, FolderOpen, Siren } from 'lucide-react'
import type { GuardMode } from '../../shared/types/config'
import { useAppStore } from '../store/useAppStore'
import { GlassCard } from '../components/common/GlassCard'
import { TogglePill } from '../components/common/TogglePill'

export const ExtrasPage: React.FC = () => {
  const config = useAppStore((s) => s.config)
  const zapretHealth = useAppStore((s) => s.zapretHealth)
  const zapretLogs = useAppStore((s) => s.zapretLogs)
  const zapretDoctorProgress = useAppStore((s) => s.zapretDoctorProgress)
  const patchConfig = useAppStore((s) => s.patchConfig)
  const setZapretHealth = useAppStore((s) => s.setZapretHealth)
  const clearZapretLogs = useAppStore((s) => s.clearZapretLogs)
  const showNotice = useAppStore((s) => s.showNotice)

  const [checkingHealth, setCheckingHealth] = useState(false)
  const [doctorRunning, setDoctorRunning] = useState(false)
  const [togglingService, setTogglingService] = useState(false)
  const [svcState, setSvcState] = useState<{ installed: boolean; running: boolean } | null>(null)
  const [panicBusy, setPanicBusy] = useState(false)
  const [guardMsg, setGuardMsg] = useState<string | null>(null)
  const [aiMsg, setAiMsg] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    void window.wdsk.extras.getZapretServiceStatus().then((st) => {
      if (active) setSvcState({ installed: st.installed, running: st.running })
    })
    return () => {
      active = false
    }
  }, [])

  const handleToggleService = async (): Promise<void> => {
    if (togglingService || doctorRunning) return
    setTogglingService(true)
    try {
      const res = await window.wdsk.extras.toggleZapretService()
      setSvcState({ installed: res.installed, running: res.running })
      if (res.error) showNotice('Ошибка службы Zapret', res.error, 'warning')
      else showNotice(res.running ? 'Zapret включён' : 'Zapret отключён', 'Статус службы Zapret обновлён.', 'info')
    } finally {
      setTogglingService(false)
    }
  }

  const handleZapretDir = async (mode: 'auto' | 'pick'): Promise<void> => {
    const res = await window.wdsk.extras.detectOrPickZapretDir(mode)
    if (res.rootDir && res.userListPath) {
      await patchConfig({ zapret: { rootDir: res.rootDir, userListPath: res.userListPath } })
      showNotice('Папка Zapret обновлена', res.rootDir, 'info')
    } else if (mode === 'auto') {
      showNotice('Папка Zapret не найдена', 'Укажите папку с файлами general*.bat вручную.', 'warning')
    }
  }

  const handleCheckZapret = async (): Promise<void> => {
    setCheckingHealth(true)
    try {
      const h = await window.wdsk.extras.checkZapretHealth()
      setZapretHealth(h)
    } finally {
      setCheckingHealth(false)
    }
  }

  const handleRunDoctor = async (applyBest: boolean): Promise<void> => {
    setDoctorRunning(true)
    clearZapretLogs()
    try {
      await window.wdsk.extras.runZapretDoctor(applyBest)
      const h = await window.wdsk.extras.checkZapretHealth()
      setZapretHealth(h)
    } finally {
      setDoctorRunning(false)
    }
  }

  const handleRollback = async (): Promise<void> => {
    const ok = await window.wdsk.extras.rollbackZapret()
    setGuardMsg(ok ? 'Служба zapret восстановлена из последнего бэкапа.' : 'Бэкап не найден или ошибка отката.')
    setTimeout(() => setGuardMsg(null), 4000)
  }

  const handleEnforceGuard = async (): Promise<void> => {
    const res = await window.wdsk.extras.enforceWinGuardNow()
    setGuardMsg(
      `WinINet: ${res.winInetClean ? 'чист' : 'ошибка'} · Env: ${res.envClean ? 'чист' : 'ошибка'}${res.legacyGuardKilled ? ' · старый proxy-guard.ps1 остановлен' : ''}`
    )
    setTimeout(() => setGuardMsg(null), 4000)
  }

  const handlePanicReset = async (): Promise<void> => {
    if (panicBusy) return
    setPanicBusy(true)
    try {
      const r = await window.wdsk.extras.panicResetNetwork()
      const zapPart =
        r.zapretRestarted === null ? '' : ` · Zapret: ${r.zapretRestarted ? 'перезапущен' : 'ошибка'}`
      const msg = `Прокси чист: ${r.winInetClean && r.envClean ? 'OK' : 'err'} · DNS: ${r.dnsFlushed ? 'сброшен' : 'err'}${r.killedProcesses > 0 ? ` · завершено ядер: ${r.killedProcesses}` : ''}${zapPart}`
      setGuardMsg(msg)
      showNotice('Аварийный сброс сети выполнен', msg, r.errors.length > 0 ? 'warning' : 'info')
      setTimeout(() => setGuardMsg(null), 5000)
    } finally {
      setPanicBusy(false)
    }
  }

  const handleLaunchAi = async (profile: 'antigravity' | 'claude' | 'gemini'): Promise<void> => {
    const res = await window.wdsk.extras.launchAiApp(profile)
    setAiMsg(res.ok ? `Запущено: ${profile} (изолированный прокси)` : `Ошибка ${profile}: ${res.error}`)
    setTimeout(() => setAiMsg(null), 3500)
  }

  return (
    <div className="space-y-4">
      <div className="wdsk-readable">
        <h2 className="text-base font-bold text-white">Дополнительные функции</h2>
        <p className="text-xs text-slate-400">
          Доктор / Автоподбор Zapret, защита Windows от утечек прокси, Rocket League TUN и ИИ-лаунчеры
        </p>
      </div>

      {guardMsg && (
        <GlassCard className="p-3 text-xs text-emerald-300 border-emerald-400/35">{guardMsg}</GlassCard>
      )}

      {/* Zapret Doctor */}
      <GlassCard className="p-4 space-y-3 border-emerald-400/20">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-sm font-semibold text-white flex items-center gap-2">
              <Stethoscope className="w-4 h-4 text-emerald-400" /> Доктор / Автоподбор Zapret
            </div>
            <div className="text-xs text-slate-400 mt-0.5">
              Активная: <span className="font-mono text-emerald-300">{config.zapret.activeStrategyFile ?? 'служба zapret'}</span> ·
              авто-бэкап службы и сохранение Roblox UDP ({config.zapret.preserveGameFilterPorts})
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={togglingService || doctorRunning || (svcState !== null && !svcState.installed)}
              onClick={() => void handleToggleService()}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold border cursor-pointer flex items-center gap-1.5 transition disabled:opacity-40 ${
                svcState?.running
                  ? 'bg-rose-500/18 hover:bg-rose-500/28 border-rose-400/40 text-rose-200'
                  : 'bg-emerald-500/18 hover:bg-emerald-500/28 border-emerald-400/40 text-emerald-200'
              }`}
            >
              <Power className="w-3.5 h-3.5" />
              {togglingService ? '...' : svcState?.running ? 'Отключить Zapret' : 'Включить Zapret'}
            </button>
            <button
              type="button"
              disabled={checkingHealth || doctorRunning}
              onClick={() => void handleCheckZapret()}
              className="px-3 py-1.5 rounded-xl text-xs font-medium bg-white/8 hover:bg-white/14 border border-white/12 text-white cursor-pointer disabled:opacity-40"
            >
              {checkingHealth ? 'Проверяю...' : 'Проверить'}
            </button>

            {doctorRunning ? (
              <button
                type="button"
                onClick={() => void window.wdsk.extras.cancelZapretDoctor()}
                className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-rose-500/25 border border-rose-400/40 text-rose-200 cursor-pointer flex items-center gap-1"
              >
                <Square className="w-3.5 h-3.5" /> Отмена + Откат
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleRunDoctor(true)}
                className="px-3.5 py-1.5 rounded-xl text-xs font-semibold text-slate-950 accent-bg accent-glow cursor-pointer"
              >
                Подобрать лучшую
              </button>
            )}

            <button
              type="button"
              disabled={doctorRunning}
              onClick={() => void handleRollback()}
              title="Откатить службу zapret из последнего бэкапа"
              className="p-1.5 rounded-xl bg-white/8 hover:bg-white/14 border border-white/12 text-slate-300 cursor-pointer disabled:opacity-40"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-black/30 border border-white/8 text-[11px]">
          <div className="min-w-0 flex-1 text-slate-400 truncate font-mono" title={config.zapret.rootDir}>
            Папка: <span className="text-slate-200">{config.zapret.rootDir}</span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void handleZapretDir('auto')}
              className="px-2 py-1 rounded-lg bg-white/8 hover:bg-white/15 border border-white/12 text-slate-200 cursor-pointer flex items-center gap-1"
            >
              <Search className="w-3 h-3 accent-text" /> Автопоиск
            </button>
            <button
              type="button"
              onClick={() => void handleZapretDir('pick')}
              className="px-2 py-1 rounded-lg bg-white/8 hover:bg-white/15 border border-white/12 text-slate-200 cursor-pointer flex items-center gap-1"
            >
              <FolderOpen className="w-3 h-3" /> Папка...
            </button>
          </div>
        </div>

        {zapretHealth && (
          <div className="flex flex-wrap gap-2 text-xs font-mono">
            <span className={`px-2 py-1 rounded-lg border ${zapretHealth.youtubeOk ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-300' : 'bg-rose-500/15 border-rose-400/35 text-rose-300'}`}>
              YouTube: {zapretHealth.youtubeOk ? 'OK' : 'FAIL'}
            </span>
            <span className={`px-2 py-1 rounded-lg border ${zapretHealth.discordVoiceOk ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-300' : 'bg-rose-500/15 border-rose-400/35 text-rose-300'}`}>
              Discord Voice: {zapretHealth.discordVoiceOk ? 'OK' : 'FAIL'}
            </span>
            <span className={`px-2 py-1 rounded-lg border ${zapretHealth.robloxUdpOk ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-300' : 'bg-rose-500/15 border-rose-400/35 text-rose-300'}`}>
              Roblox UDP: {zapretHealth.robloxUdpOk ? 'OK' : 'FAIL'}
            </span>
            <span className={`px-2 py-1 rounded-lg border ${zapretHealth.codeMlAiOk ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-300' : 'bg-rose-500/15 border-rose-400/35 text-rose-300'}`}>
              code.ml.ai: {zapretHealth.codeMlAiOk ? 'OK' : 'FAIL'}
            </span>
          </div>
        )}

        {zapretDoctorProgress !== null && (
          <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
            <div className="h-full accent-bg transition-all" style={{ width: `${zapretDoctorProgress}%` }} />
          </div>
        )}

        {zapretLogs.length > 0 && (
          <div className="rounded-xl bg-black/55 border border-white/10 p-3 font-mono text-[11px] text-slate-300 max-h-36 overflow-y-auto space-y-0.5">
            {zapretLogs.map((line, i) => (
              <div key={i}>{line}</div>
            ))}
          </div>
        )}
      </GlassCard>

      {/* Network Guard & Automations */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <GlassCard className="p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div className="text-xs font-semibold text-white flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 accent-text" /> Встроенный NetworkGuard (замена proxy-guard.ps1)
            </div>
          </div>
          <div className="text-xs text-slate-400">
            Держит <span className="font-mono text-slate-200">ProxyEnable=0</span> и чистит глобальный <span className="font-mono text-slate-200">HTTP_PROXY</span>, чтобы не ломались VALORANT, THE FINALS, Roblox и Discord.
          </div>
          <div className="flex items-center gap-2">
            <select
              value={config.network.guardMode}
              onChange={(e) => void patchConfig({ network: { guardMode: e.target.value as GuardMode } })}
              className="flex-1 bg-black/65 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white"
            >
              <option value="takeover">Полная замена (takeover)</option>
              <option value="coexist">Сосуществование (coexist)</option>
              <option value="disabled">Выключен</option>
            </select>
            <button
              type="button"
              onClick={() => void handleEnforceGuard()}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white/8 hover:bg-white/14 border border-white/12 text-white cursor-pointer"
            >
              Очистить сейчас
            </button>
          </div>
          <div className="flex items-center justify-between text-xs text-slate-300 pt-1">
            <span>Синхронизировать политики Chrome (QuicAllowed=0)</span>
            <TogglePill
              checked={config.network.syncChromePolicies}
              onChange={(v) => void patchConfig({ network: { syncChromePolicies: v } })}
            />
          </div>
          <button
            type="button"
            disabled={panicBusy}
            onClick={() => void handlePanicReset()}
            className="w-full py-2 rounded-xl text-xs font-semibold bg-rose-500/18 hover:bg-rose-500/28 border border-rose-400/40 text-rose-100 cursor-pointer flex items-center justify-center gap-1.5 transition disabled:opacity-50"
          >
            <Siren className="w-3.5 h-3.5 text-rose-300" />
            {panicBusy ? 'Сбрасываю сеть...' : 'Аварийный сброс сети (Panic Fix)'}
          </button>
        </GlassCard>

        <GlassCard className="p-4 space-y-3">
          <div className="text-xs font-semibold text-white flex items-center gap-1.5">
            <Rocket className="w-4 h-4 accent-text" /> Изолированный запуск ИИ-приложений
          </div>
          <div className="text-xs text-slate-400">
            Запускает приложение с прокси <span className="font-mono text-slate-200">127.0.0.1:{config.network.mixedPort}</span> только внутри его процесса (Claude через MSIX Package Identity).
          </div>
          <div className="flex flex-wrap gap-2">
            {(['antigravity', 'claude', 'gemini'] as const).map((id) => (
              <button
                key={id}
                type="button"
                onClick={() => void handleLaunchAi(id)}
                className="px-3 py-1.5 rounded-xl text-xs font-medium bg-white/8 hover:bg-white/14 border border-white/12 text-white capitalize cursor-pointer"
              >
                ▶ {id}
              </button>
            ))}
          </div>
          {aiMsg && <div className="text-xs accent-text">{aiMsg}</div>}
          <div className="flex items-center justify-between text-xs text-slate-300 pt-1">
            <span>Автозапуск Happ в трей в режиме Моста</span>
            <TogglePill
              checked={config.network.happAutoStartMinimized}
              onChange={(v) => void patchConfig({ network: { happAutoStartMinimized: v } })}
            />
          </div>
        </GlassCard>
      </div>
    </div>
  )
}
