import React, { useEffect } from 'react'
import { createPortal } from 'react-dom'
import {
  AlertCircle,
  ArrowRight,
  Check,
  Download,
  ExternalLink,
  HardDrive,
  Calendar,
  Loader2,
  ShieldCheck,
  Sparkles,
  X
} from 'lucide-react'
import type { UpdateState } from '../../../shared/types/ipc'
import { formatBytesCompact } from '../../../shared/updaterUtils'

interface UpdateModalProps {
  state: UpdateState
  onClose: () => void
}

function formatReleaseDate(iso: string): string {
  if (!iso) return 'Свежий релиз'
  try {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return 'Свежий релиз'
    return new Intl.DateTimeFormat('ru-RU', {
      day: 'numeric',
      month: 'short',
      year: 'numeric'
    }).format(d)
  } catch {
    return 'Свежий релиз'
  }
}

function formatSpeed(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return ''
  const mbps = bps / (1024 * 1024)
  if (mbps >= 1) return `${mbps.toFixed(1)} МБ/с`
  const kbps = bps / 1024
  return `${Math.round(kbps)} КБ/с`
}

export const UpdateModal: React.FC<UpdateModalProps> = ({ state, onClose }) => {
  useEffect(() => {
    if (state.phase === 'available' || state.phase === 'error') {
      void window.wdsk.updater.check(false).catch(() => undefined)
    }
    // Sync once on modal open so a previously cached release jumps straight to the newest Latest
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const latest = state.latest
  if (!latest) return null

  const isDownloading = state.phase === 'downloading'
  const isVerifying = state.phase === 'verifying'
  const isInstalling = state.phase === 'installing'
  const isBusy = isDownloading || isVerifying || isInstalling
  const isLocked = isVerifying || isInstalling
  const progress = state.progress

  const step1Done = isVerifying || isInstalling
  const step2Done = isInstalling

  const handleClose = (): void => {
    if (isLocked) return
    onClose()
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[9992] flex items-center justify-center p-4 bg-black/65 backdrop-blur-md wdsk-backdrop-fade"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) handleClose()
      }}
      role="dialog"
      aria-modal="true"
      aria-label={`Обновление до ${latest.displayVersion}`}
    >
      <div
        className="relative w-full max-w-[436px] rounded-2xl overflow-hidden wdsk-modal-spring"
        style={{
          background:
            'radial-gradient(95% 65% at 15% 0%, rgba(var(--acc-rgb), 0.24) 0%, transparent 64%), linear-gradient(160deg, rgba(13, 18, 34, 0.96) 0%, rgba(9, 12, 24, 0.98) 100%)',
          border: '1px solid rgba(var(--acc-rgb), 0.46)',
          boxShadow:
            '0 24px 60px -12px rgba(0, 0, 0, 0.85), 0 0 36px -10px rgba(var(--acc-rgb), 0.52), inset 0 1px 0 rgba(255, 255, 255, 0.11)'
        }}
      >
        {/* Top live-accent neon bar */}
        <div
          className="h-[3px] w-full"
          style={{
            background:
              'linear-gradient(90deg, var(--acc) 0%, rgba(var(--acc-rgb), 0.5) 60%, transparent 100%)',
            boxShadow: '0 0 14px rgba(var(--acc-rgb), 0.85)'
          }}
        />

        {/* Header */}
        <div className="px-5 pt-4 pb-3.5 border-b border-white/10 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className="w-10 h-10 rounded-xl shrink-0 flex items-center justify-center"
              style={{
                background: 'rgba(var(--acc-rgb), 0.18)',
                border: '1px solid rgba(var(--acc-rgb), 0.46)',
                boxShadow: '0 0 18px -4px rgba(var(--acc-rgb), 0.65)',
                color: 'var(--acc)'
              }}
            >
              <Sparkles className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-[15px] font-bold text-white tracking-tight">
                Доступно обновление
              </h2>
              <p className="text-[11.5px] text-slate-300/90 mt-0.5">
                {state.isInstalledCopy
                  ? 'Тихая установка и автоперезапуск в 1 клик'
                  : 'Скачает свежий установщик и откроет его'}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={isLocked}
            onClick={handleClose}
            aria-label="Закрыть"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer transition shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="px-5 py-4 space-y-4">
          {/* Version transition hero */}
          <div
            className="rounded-xl p-3.5 flex items-center justify-center gap-4 border"
            style={{
              background: 'rgba(255, 255, 255, 0.03)',
              borderColor: 'rgba(var(--acc-rgb), 0.25)'
            }}
          >
            <div className="flex flex-col items-center">
              <span className="text-[10px] uppercase tracking-wider text-slate-400">Текущая</span>
              <span className="mt-1 px-2.5 py-0.5 rounded-lg text-xs font-mono font-semibold bg-white/[0.06] border border-white/12 text-slate-200">
                {state.currentVersion}
              </span>
            </div>

            <div
              className="w-8 h-8 rounded-full flex items-center justify-center shrink-0"
              style={{
                background: 'rgba(var(--acc-rgb), 0.16)',
                border: '1px solid rgba(var(--acc-rgb), 0.42)',
                color: 'var(--acc)'
              }}
            >
              <ArrowRight className="w-4 h-4" />
            </div>

            <div className="flex flex-col items-center">
              <span className="text-[10px] uppercase tracking-wider text-slate-400">Новая</span>
              <span
                className="mt-1 px-3 py-0.5 rounded-lg text-xs font-mono font-bold text-white border"
                style={{
                  background: 'rgba(var(--acc-rgb), 0.24)',
                  borderColor: 'rgba(var(--acc-rgb), 0.6)',
                  boxShadow: '0 0 14px -4px rgba(var(--acc-rgb), 0.7)'
                }}
              >
                {latest.displayVersion}
              </span>
            </div>
          </div>

          {/* Compact metadata pills (no changelog spoilers!) */}
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-xl bg-white/[0.03] border border-white/8 px-2.5 py-2 flex flex-col items-center text-center gap-1">
              <HardDrive className="w-3.5 h-3.5 text-slate-300" />
              <span className="text-[11px] font-semibold text-white">
                {(() => {
                  const effectiveSize =
                    latest.assetSize > 0 ? latest.assetSize : (progress?.totalBytes ?? 0)
                  return effectiveSize > 0 ? formatBytesCompact(effectiveSize) : '—'
                })()}
              </span>
              <span className="text-[9.5px] text-slate-400">Размер</span>
            </div>
            <div className="rounded-xl bg-white/[0.03] border border-white/8 px-2.5 py-2 flex flex-col items-center text-center gap-1">
              <Calendar className="w-3.5 h-3.5 text-slate-300" />
              <span className="text-[11px] font-semibold text-white truncate max-w-full">
                {formatReleaseDate(latest.publishedAt)}
              </span>
              <span className="text-[9.5px] text-slate-400">Релиз</span>
            </div>
            <div className="rounded-xl bg-emerald-500/[0.08] border border-emerald-400/25 px-2.5 py-2 flex flex-col items-center text-center gap-1">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-300" />
              <span className="text-[11px] font-semibold text-emerald-200">Сохранятся</span>
              <span className="text-[9.5px] text-emerald-300/75">Все настройки</span>
            </div>
          </div>

          {/* 3-step live pipeline (or teaser before start) */}
          {isBusy ? (
            <div className="rounded-xl bg-black/30 border border-white/10 p-3 space-y-2.5">
              {/* Step 1: Download */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <div className="flex items-center gap-2">
                    {step1Done ? (
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" style={{ color: 'var(--acc)' }} />
                    )}
                    <span className={step1Done ? 'text-slate-300' : 'text-white font-medium'}>
                      1. Скачивание установщика
                    </span>
                  </div>
                  <span className="font-mono text-[11px] text-slate-300">
                    {step1Done
                      ? '100%'
                      : `${progress?.percent ?? 0}%${progress?.speedBps ? ` · ${formatSpeed(progress.speedBps)}` : ''}`}
                  </span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                  <div
                    className="h-full rounded-full transition-[width] duration-150 ease-out"
                    style={{
                      width: `${step1Done ? 100 : Math.max(2, progress?.percent ?? 0)}%`,
                      background:
                        'linear-gradient(90deg, var(--acc) 0%, rgba(var(--acc-rgb), 0.72) 100%)',
                      boxShadow: '0 0 10px rgba(var(--acc-rgb), 0.8)'
                    }}
                  />
                </div>
                {!step1Done && progress && progress.totalBytes > 0 && (
                  <div className="text-[10px] font-mono text-slate-400 text-right">
                    {formatBytesCompact(progress.downloadedBytes)} / {formatBytesCompact(progress.totalBytes)}
                  </div>
                )}
              </div>

              {/* Step 2: Verify */}
              <div className="flex items-center gap-2 text-xs">
                {step2Done ? (
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                ) : isVerifying ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" style={{ color: 'var(--acc)' }} />
                ) : (
                  <span className="w-3.5 h-3.5 rounded-full border border-white/20 inline-block" />
                )}
                <span
                  className={
                    isVerifying
                      ? 'text-white font-medium'
                      : step2Done
                        ? 'text-slate-300'
                        : 'text-slate-500'
                  }
                >
                  2. Проверка целостности файла
                </span>
              </div>

              {/* Step 3: Silent install & relaunch */}
              <div className="flex items-center gap-2 text-xs">
                {isInstalling ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" style={{ color: 'var(--acc)' }} />
                ) : (
                  <span className="w-3.5 h-3.5 rounded-full border border-white/20 inline-block" />
                )}
                <span className={isInstalling ? 'text-white font-medium' : 'text-slate-500'}>
                  {state.isInstalledCopy
                    ? '3. Тихая установка и перезапуск'
                    : '3. Запуск мастера установки'}
                </span>
              </div>
            </div>
          ) : (
            <div className="rounded-xl bg-white/[0.025] border border-white/8 px-3 py-2.5 text-[11.5px] text-slate-300 leading-relaxed">
              После обновления клиент сам перезапустится, а список всех новинок красиво откроется в окне{' '}
              <span className="text-white font-medium">«Что нового»</span>.
            </div>
          )}

          {/* Error banner */}
          {state.error && (
            <div className="rounded-xl bg-rose-500/12 border border-rose-400/35 px-3 py-2 flex items-start gap-2 text-[11.5px] text-rose-200">
              <AlertCircle className="w-4 h-4 text-rose-300 shrink-0 mt-0.5" />
              <span className="leading-snug">{state.error}</span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-white/10 bg-black/25 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => void window.wdsk.updater.openReleasePage()}
            className="px-2.5 py-1.5 rounded-xl text-[11.5px] text-slate-300 hover:text-white bg-white/[0.05] hover:bg-white/[0.11] border border-white/10 cursor-pointer flex items-center gap-1.5 transition"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span>GitHub</span>
          </button>

          <div className="flex items-center gap-2">
            {isDownloading ? (
              <button
                type="button"
                onClick={() => void window.wdsk.updater.cancel()}
                className="px-3.5 py-1.5 rounded-xl text-xs font-medium text-rose-200 bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/35 cursor-pointer transition"
              >
                Отмена
              </button>
            ) : isLocked ? (
              <button
                type="button"
                disabled
                className="px-4 py-1.5 rounded-xl text-xs font-semibold text-white/80 bg-white/10 border border-white/15 flex items-center gap-1.5 cursor-not-allowed"
              >
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>{isVerifying ? 'Проверка...' : 'Установка...'}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void window.wdsk.updater.downloadAndInstall()}
                className="px-4 py-1.5 rounded-xl text-xs font-semibold text-white cursor-pointer flex items-center gap-1.5 transition hover:brightness-110 active:scale-[0.98]"
                style={{
                  background:
                    'linear-gradient(135deg, var(--acc) 0%, rgba(var(--acc-rgb), 0.78) 100%)',
                  boxShadow: '0 8px 22px -6px rgba(var(--acc-rgb), 0.78)',
                  textShadow: '0 1px 2px rgba(0, 0, 0, 0.45)'
                }}
              >
                <Download className="w-3.5 h-3.5" />
                <span>{state.error ? 'Повторить' : 'Обновить сейчас'}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}
