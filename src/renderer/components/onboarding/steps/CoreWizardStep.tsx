import React, { useState } from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ClipboardPaste,
  FolderOpen,
  Globe,
  RefreshCw,
  Search,
  Shield,
  Split
} from 'lucide-react'
import type { RoutingMode } from '../../../../shared/types/config'
import type { StartupDiagnosticsReport } from '../../../../shared/types/ipc'
import { useAppStore } from '../../../store/useAppStore'

export type WizardSubStep = 1 | 2 | 3

interface CoreWizardStepProps {
  subStep: WizardSubStep
  onSubStepChange: (next: WizardSubStep, dir: 'forward' | 'back') => void
  diagnostics: StartupDiagnosticsReport | null
  onRefreshDiagnostics: () => Promise<void>
  onBackToOverview: () => void
  onNextToLayout: () => void
}

const SUBSTEP_LABELS: Array<{ id: WizardSubStep; label: string }> = [
  { id: 1, label: '1. Окружение и ядра' },
  { id: 2, label: '2. Zapret' },
  { id: 3, label: '3. Подписка и режим' }
]

export const CoreWizardStep: React.FC<CoreWizardStepProps> = ({
  subStep,
  onSubStepChange,
  diagnostics,
  onRefreshDiagnostics,
  onBackToOverview,
  onNextToLayout
}) => {
  const config = useAppStore((s) => s.config)
  const servers = useAppStore((s) => s.servers)
  const addSubscription = useAppStore((s) => s.addSubscription)
  const setRoutingMode = useAppStore((s) => s.setRoutingMode)
  const patchConfig = useAppStore((s) => s.patchConfig)

  const [checkingEnv, setCheckingEnv] = useState(false)
  const [zapretInfo, setZapretInfo] = useState<string | null>(null)
  const [subUrl, setSubUrl] = useState('')
  const [subMsg, setSubMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const handleRecheck = async (): Promise<void> => {
    setCheckingEnv(true)
    try {
      await onRefreshDiagnostics()
    } finally {
      setCheckingEnv(false)
    }
  }

  const handleZapretDir = async (mode: 'auto' | 'pick'): Promise<void> => {
    try {
      const res = await window.wdsk.extras.detectOrPickZapretDir(mode)
      if (res.rootDir && res.userListPath) {
        await patchConfig({ zapret: { rootDir: res.rootDir, userListPath: res.userListPath } })
        setZapretInfo(`Найдена папка: ${res.rootDir}`)
      } else if (mode === 'auto') {
        setZapretInfo('Zapret не обнаружен — папку можно указать позже во вкладке «Доп. функции»')
      }
    } catch (err) {
      setZapretInfo(err instanceof Error ? err.message : 'Ошибка при выборе папки Zapret')
    }
  }

  const handleAddSub = async (): Promise<void> => {
    if (!subUrl.trim() || busy) return
    setBusy(true)
    setSubMsg(null)
    try {
      await addSubscription(subUrl.trim())
      setSubUrl('')
      setSubMsg({ ok: true, text: 'Подписка успешно добавлена!' })
    } catch (err) {
      setSubMsg({ ok: false, text: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  const handleImportClipboard = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setSubMsg(null)
    try {
      const res = await window.wdsk.tray.importClipboard()
      setSubMsg({ ok: res.ok, text: res.message })
    } catch (err) {
      setSubMsg({ ok: false, text: err instanceof Error ? err.message : 'Ошибка импорта из буфера' })
    } finally {
      setBusy(false)
    }
  }

  const routingMode: RoutingMode = config.network.routingMode ?? 'hybrid'

  return (
    <div className="w-full max-w-2xl mx-auto">
      <div className="wdsk-ob-card rounded-3xl p-6">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <div>
            <span className="text-[11px] font-semibold uppercase tracking-widest text-sky-300/90">
              Мастер настройки
            </span>
            <h2 className="text-lg sm:text-xl font-bold text-white mt-0.5">
              Базовая настройка сети и ядер
            </h2>
          </div>

          <div className="flex items-center gap-1.5 bg-black/30 p-1 rounded-xl border border-white/10">
            {SUBSTEP_LABELS.map((item) => {
              const active = subStep === item.id
              const done = subStep > item.id
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSubStepChange(item.id, item.id >= subStep ? 'forward' : 'back')}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition cursor-pointer ${
                    active
                      ? 'bg-gradient-to-r from-[#7c5cff]/80 to-[#38bdf8]/75 text-white shadow'
                      : done
                        ? 'text-indigo-200 hover:bg-white/8'
                        : 'text-slate-400 hover:text-white hover:bg-white/6'
                  }`}
                >
                  {item.label}
                </button>
              )
            })}
          </div>
        </div>

        <div className="min-h-[245px] py-1">
          {subStep === 1 && (
            <div className="space-y-3">
              <p className="text-xs text-slate-300">
                Проверяем наличие встроенных ядер и отсутствие конфликтов с другими утилитами обхода DPI.
              </p>

              <div className="space-y-2 text-xs">
                <div className="p-3 rounded-xl bg-white/[0.04] border border-white/10 flex items-center justify-between gap-2">
                  <span className="text-slate-200">Встроенные ядра (sing-box, xray, wintun)</span>
                  {!diagnostics ? (
                    <span className="text-slate-400">Проверка...</span>
                  ) : diagnostics.missingBinaries.length === 0 ? (
                    <span className="text-emerald-300 font-semibold flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5" /> Все на месте
                    </span>
                  ) : (
                    <span className="text-amber-300 font-semibold flex items-center gap-1">
                      <AlertTriangle className="w-3.5 h-3.5" /> Нет: {diagnostics.missingBinaries.join(', ')}
                    </span>
                  )}
                </div>

                <div className="p-3 rounded-xl bg-white/[0.04] border border-white/10 flex items-center justify-between gap-2">
                  <span className="text-slate-200">Права администратора (для TUN и Zapret)</span>
                  {diagnostics?.isAdmin ? (
                    <span className="text-emerald-300 font-semibold flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5" /> Есть
                    </span>
                  ) : (
                    <span className="text-slate-300">Обычный режим (Гибрид/Прокси работают)</span>
                  )}
                </div>

                <div className="p-3 rounded-xl bg-white/[0.04] border border-white/10 flex items-center justify-between gap-2">
                  <span className="text-slate-200">Конфликты WinDivert / сторонний DPI</span>
                  {diagnostics && diagnostics.conflictingDpiProcesses.length > 0 ? (
                    <span className="text-amber-300 font-semibold">
                      {diagnostics.conflictingDpiProcesses.map((p) => p.name).join(', ')}
                    </span>
                  ) : (
                    <span className="text-emerald-300 font-semibold flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5" /> Конфликтов нет
                    </span>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={checkingEnv}
                  onClick={() => void handleRecheck()}
                  className="px-3.5 py-1.5 rounded-xl text-xs bg-white/8 hover:bg-white/14 border border-white/12 text-white cursor-pointer flex items-center gap-1.5"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${checkingEnv ? 'animate-spin' : ''}`} /> Перепроверить
                </button>
                {diagnostics && diagnostics.missingBinaries.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void window.wdsk.diagnostics.openBinDir()}
                    className="px-3.5 py-1.5 rounded-xl text-xs bg-amber-500/20 border border-amber-400/40 text-amber-100 cursor-pointer flex items-center gap-1.5"
                  >
                    <FolderOpen className="w-3.5 h-3.5" /> Открыть папку ядер
                  </button>
                )}
              </div>
            </div>
          )}

          {subStep === 2 && (
            <div className="space-y-3.5">
              <p className="text-xs text-slate-300 leading-relaxed">
                Если вы пользуетесь <span className="text-white font-semibold">Zapret</span> для Discord и YouTube,
                укажите его папку — wdskClient автоматически синхронизирует исключения и позволит управлять
                Zapret прямо из трея. Если не используете — просто нажмите «Далее».
              </p>

              <div className="p-3.5 rounded-xl bg-black/40 border border-white/10 text-[11px] font-mono text-slate-300 truncate">
                {config.zapret.rootDir || 'Папка не указана'}
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void handleZapretDir('auto')}
                  className="wdsk-ob-primary-btn px-4 py-2 rounded-xl text-xs font-semibold text-white cursor-pointer flex items-center gap-1.5"
                >
                  <Search className="w-3.5 h-3.5" /> Найти автоматически
                </button>
                <button
                  type="button"
                  onClick={() => void handleZapretDir('pick')}
                  className="px-4 py-2 rounded-xl text-xs bg-white/8 hover:bg-white/14 border border-white/12 text-white cursor-pointer flex items-center gap-1.5"
                >
                  <FolderOpen className="w-3.5 h-3.5" /> Выбрать папку...
                </button>
              </div>

              {zapretInfo && <div className="text-xs text-emerald-300">{zapretInfo}</div>}
            </div>
          )}

          {subStep === 3 && (
            <div className="space-y-3.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-300">Добавьте подписку или выберите режим маршрутизации:</span>
                {(config.subscriptions.length > 0 || servers.length > 0) && (
                  <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-emerald-200">
                    Подписок: {config.subscriptions.length} · Серверов: {servers.length}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap gap-2">
                <input
                  type="text"
                  value={subUrl}
                  onChange={(e) => setSubUrl(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.stopPropagation()
                      void handleAddSub()
                    }
                  }}
                  placeholder="Вставьте ссылку подписки (https://... или happ://add/...)"
                  className="flex-1 min-w-[210px] bg-black/45 border border-white/12 rounded-xl px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-[#7c5cff]"
                />
                <button
                  type="button"
                  disabled={busy || !subUrl.trim()}
                  onClick={() => void handleAddSub()}
                  className="wdsk-ob-primary-btn px-4 py-2 rounded-xl text-xs font-semibold text-white cursor-pointer disabled:opacity-40"
                >
                  Добавить
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleImportClipboard()}
                  className="px-3.5 py-2 rounded-xl text-xs bg-white/8 hover:bg-white/14 border border-white/12 text-white cursor-pointer flex items-center gap-1.5"
                >
                  <ClipboardPaste className="w-3.5 h-3.5 text-sky-300" /> Из буфера
                </button>
              </div>

              {subMsg && (
                <div className={`text-xs ${subMsg.ok ? 'text-emerald-300' : 'text-amber-300'}`}>
                  {subMsg.text}
                </div>
              )}

              <div className="grid grid-cols-3 gap-2.5 pt-1">
                {(
                  [
                    {
                      id: 'hybrid' as RoutingMode,
                      title: 'Гибрид',
                      desc: 'PAC + Zapret без конфликтов',
                      icon: <Split className="w-4 h-4" />
                    },
                    {
                      id: 'system-proxy' as RoutingMode,
                      title: 'Прокси',
                      desc: 'Все браузеры через VPN',
                      icon: <Globe className="w-4 h-4" />
                    },
                    {
                      id: 'tun' as RoutingMode,
                      title: 'Весь ПК (TUN)',
                      desc: 'Полный туннель + игры',
                      icon: <Shield className="w-4 h-4" />
                    }
                  ]
                ).map((m) => {
                  const active = routingMode === m.id
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => void setRoutingMode(m.id)}
                      className={`p-3 rounded-2xl border text-left cursor-pointer transition ${
                        active
                          ? 'bg-gradient-to-br from-[#7c5cff]/25 to-[#38bdf8]/18 border-[#7c5cff]/75 text-white shadow-lg'
                          : 'bg-white/[0.035] hover:bg-white/[0.075] border-white/10 text-slate-300'
                      }`}
                    >
                      <div className={active ? 'text-sky-300 mb-1.5' : 'text-slate-400 mb-1.5'}>
                        {m.icon}
                      </div>
                      <div className="text-xs font-bold text-white">{m.title}</div>
                      <div className="text-[10px] text-slate-400 mt-0.5 leading-snug">{m.desc}</div>
                    </button>
                  )
                })}
              </div>
            </div>
          )}
        </div>

        <div className="mt-5 pt-4 border-t border-white/10 flex items-center justify-between">
          <button
            type="button"
            onClick={() => {
              if (subStep > 1) onSubStepChange((subStep - 1) as WizardSubStep, 'back')
              else onBackToOverview()
            }}
            className="px-4 py-2 rounded-xl text-xs bg-white/[0.06] hover:bg-white/[0.12] border border-white/12 text-slate-200 cursor-pointer inline-flex items-center gap-1.5"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Назад
          </button>

          <button
            type="button"
            onClick={() => {
              if (subStep < 3) onSubStepChange((subStep + 1) as WizardSubStep, 'forward')
              else onNextToLayout()
            }}
            className="wdsk-ob-primary-btn px-5 py-2 rounded-xl text-xs font-bold text-white cursor-pointer inline-flex items-center gap-1.5"
          >
            {subStep < 3 ? 'Далее' : 'К выбору внешнего вида'} <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  )
}
