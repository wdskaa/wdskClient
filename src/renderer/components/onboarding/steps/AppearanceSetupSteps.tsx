import React, { useEffect, useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  Film,
  Image as ImageIcon,
  RefreshCw,
  Sparkles,
  Upload
} from 'lucide-react'
import { ANIMATION_PRESETS } from '../../../../shared/animationPresets'
import type {
  BuiltinAnimationPresetId,
  BuiltinLayoutProfileId,
  StagedWallpaper
} from '../../../../shared/onboardingLogic'
import { detectWallpaperType, getFileBasename } from '../../../services/mediaHistory'
import { toMediaUrl } from '../../layout/WallpaperLayer'
import { TogglePill } from '../../common/TogglePill'

/* =========================================================================
 * Screen 5: Layout Preset Selection (3 built-in profiles + mini wireframes)
 * ========================================================================= */

const LAYOUT_OPTIONS: Array<{
  id: BuiltinLayoutProfileId
  title: string
  badge: string
  desc: string
}> = [
  {
    id: 'builtin-default',
    title: 'По умолчанию',
    badge: 'Баланс',
    desc: 'Кнопка подключения, активный сервер, скорость, пинг и график трафика'
  },
  {
    id: 'builtin-minimal',
    title: 'Минимал',
    badge: 'Максимум обоев',
    desc: 'Узкий сайдбар и только кнопка подключения по центру экрана'
  },
  {
    id: 'builtin-detailed',
    title: 'Подробно',
    badge: 'Всё под рукой',
    desc: 'Быстрый выбор серверов, статус Zapret, Per-App TUN и телеметрия'
  }
]

const LayoutWireframe: React.FC<{ id: BuiltinLayoutProfileId; active: boolean }> = ({ id, active }) => {
  const hi = active ? 'bg-[#7c5cff]/55 border-[#7c5cff]/70' : 'bg-white/12 border-white/15'
  const soft = active ? 'bg-sky-400/20 border-sky-400/35' : 'bg-white/[0.06] border-white/10'

  if (id === 'builtin-minimal') {
    return (
      <div className="aspect-[16/10] w-full rounded-xl bg-[#090d1c] border border-white/10 p-2 flex gap-2 overflow-hidden">
        {/* Narrow icon sidebar */}
        <div className="w-3.5 rounded-md bg-white/[0.05] border border-white/10 flex flex-col items-center py-1.5 gap-1">
          <div className={`w-1.5 h-1.5 rounded-full ${active ? 'bg-[#7c5cff]' : 'bg-white/35'}`} />
          <div className="w-1.5 h-1.5 rounded-full bg-white/15" />
          <div className="w-1.5 h-1.5 rounded-full bg-white/15" />
          <div className="w-1.5 h-1.5 rounded-full bg-white/15" />
        </div>
        {/* Centered mode pill + connect orb */}
        <div className="flex-1 flex flex-col items-center justify-center gap-2">
          <div className={`w-16 h-2.5 rounded-full border ${soft}`} />
          <div
            className={`w-12 h-12 rounded-full border-2 flex items-center justify-center ${
              active
                ? 'border-[#7c5cff] bg-gradient-to-br from-[#7c5cff]/40 to-[#38bdf8]/30 shadow-[0_0_18px_rgba(124,92,255,0.55)]'
                : 'border-white/25 bg-white/8'
            }`}
          >
            <div className="w-4 h-4 rounded-full bg-white/75" />
          </div>
          <div className="w-12 h-1.5 rounded-full bg-white/20" />
        </div>
      </div>
    )
  }

  if (id === 'builtin-detailed') {
    return (
      <div className="aspect-[16/10] w-full rounded-xl bg-[#090d1c] border border-white/10 p-2 flex gap-1.5 overflow-hidden">
        {/* Full sidebar */}
        <div className="w-8 rounded-md bg-white/[0.05] border border-white/10 p-1 flex flex-col gap-1">
          <div className={`h-1.5 rounded-sm ${active ? 'bg-[#7c5cff]' : 'bg-white/30'}`} />
          <div className="h-1.5 rounded-sm bg-white/12" />
          <div className="h-1.5 rounded-sm bg-white/12" />
          <div className="h-1.5 rounded-sm bg-white/12" />
        </div>
        {/* Left column: connect + quick servers */}
        <div className="w-12 flex flex-col gap-1">
          <div className="flex-1 rounded-md bg-white/[0.03] border border-white/8 flex flex-col items-center justify-center gap-1">
            <div className={`w-6 h-6 rounded-full border ${hi}`} />
          </div>
          <div className={`h-9 rounded-md border p-1 flex flex-col gap-0.5 ${soft}`}>
            <div className="h-1 rounded bg-white/30 w-4/5" />
            <div className="h-1 rounded bg-white/20 w-3/5" />
            <div className="h-1 rounded bg-white/20 w-4/5" />
          </div>
        </div>
        {/* Right column: server + 3 metrics + chart + 2 mini statuses */}
        <div className="flex-1 flex flex-col gap-1">
          <div className={`h-4 rounded-md border ${soft}`} />
          <div className="grid grid-cols-3 gap-1 h-4">
            <div className="rounded bg-white/[0.06] border border-white/8" />
            <div className="rounded bg-white/[0.06] border border-white/8" />
            <div className="rounded bg-white/[0.06] border border-white/8" />
          </div>
          <div className="flex-1 rounded-md bg-white/[0.04] border border-white/8" />
          <div className="grid grid-cols-2 gap-1 h-5">
            <div className={`rounded border ${soft}`} />
            <div className={`rounded border ${soft}`} />
          </div>
        </div>
      </div>
    )
  }

  // builtin-default
  return (
    <div className="aspect-[16/10] w-full rounded-xl bg-[#090d1c] border border-white/10 p-2 flex gap-1.5 overflow-hidden">
      {/* Sidebar */}
      <div className="w-8 rounded-md bg-white/[0.05] border border-white/10 p-1 flex flex-col gap-1">
        <div className={`h-1.5 rounded-sm ${active ? 'bg-[#7c5cff]' : 'bg-white/30'}`} />
        <div className="h-1.5 rounded-sm bg-white/12" />
        <div className="h-1.5 rounded-sm bg-white/12" />
        <div className="h-1.5 rounded-sm bg-white/12" />
      </div>
      {/* Left: connect button */}
      <div className="w-12 flex flex-col items-center justify-center gap-1.5 rounded-md bg-white/[0.03] border border-white/8">
        <div className="w-8 h-1.5 rounded-full bg-white/15" />
        <div className={`w-7 h-7 rounded-full border ${hi}`} />
        <div className="w-6 h-1 rounded-full bg-white/15" />
      </div>
      {/* Right: header + 3 metrics + chart */}
      <div className="flex-1 flex flex-col gap-1.5">
        <div className={`h-5 rounded-md border ${soft}`} />
        <div className="grid grid-cols-3 gap-1 h-6">
          <div className="rounded bg-white/[0.06] border border-white/8" />
          <div className="rounded bg-white/[0.06] border border-white/8" />
          <div className="rounded bg-white/[0.06] border border-white/8" />
        </div>
        <div className={`flex-1 rounded-md border ${soft}`} />
      </div>
    </div>
  )
}

export const LayoutStep: React.FC<{
  currentProfileId: string
  selectedProfileId?: BuiltinLayoutProfileId
  onSelect: (id: BuiltinLayoutProfileId) => void
  onBack: () => void
  onNext: () => void
}> = ({ currentProfileId, selectedProfileId, onSelect, onBack, onNext }) => {
  const isCurrentBuiltin =
    currentProfileId === 'builtin-default' ||
    currentProfileId === 'builtin-minimal' ||
    currentProfileId === 'builtin-detailed'

  const effectiveActive = selectedProfileId ?? (isCurrentBuiltin ? currentProfileId : undefined)

  return (
    <div className="w-full max-w-3xl mx-auto">
      <div className="wdsk-ob-card rounded-3xl p-6">
        <div className="text-center mb-5">
          <span className="text-[11px] font-semibold uppercase tracking-widest text-sky-300/90">
            Быстрая настройка · 1 из 3
          </span>
          <h2 className="text-xl sm:text-2xl font-bold text-white mt-1">
            Кастомное расположение интерфейса
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            Выберите стартовую раскладку — позже вы сможете двигать и редактировать любой элемент
          </p>
          {!isCurrentBuiltin && !selectedProfileId && (
            <div className="mt-2 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-indigo-500/15 border border-indigo-400/30 text-[11px] text-indigo-200">
              Сейчас активен ваш сохранённый профиль — выберите новый или нажмите «Далее», чтобы оставить его
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
          {LAYOUT_OPTIONS.map((item) => {
            const active = effectiveActive === item.id
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelect(item.id)}
                className={`p-3.5 rounded-2xl border text-left transition cursor-pointer flex flex-col ${
                  active
                    ? 'bg-gradient-to-b from-[#7c5cff]/22 to-[#38bdf8]/12 border-[#7c5cff]/80 shadow-[0_0_24px_-8px_rgba(124,92,255,0.65)]'
                    : 'bg-white/[0.03] hover:bg-white/[0.07] border-white/10 hover:border-white/22'
                }`}
              >
                <LayoutWireframe id={item.id} active={active} />

                <div className="mt-3 flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-white">{item.title}</span>
                  {active ? (
                    <span className="w-5 h-5 rounded-full bg-gradient-to-br from-[#7c5cff] to-[#38bdf8] flex items-center justify-center shrink-0">
                      <Check className="w-3 h-3 text-white stroke-[3]" />
                    </span>
                  ) : (
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-white/8 text-slate-300 shrink-0">
                      {item.badge}
                    </span>
                  )}
                </div>
                <p className="mt-1 text-[11px] text-slate-400 leading-snug">{item.desc}</p>
              </button>
            )
          })}
        </div>

        <div className="mt-6 pt-4 border-t border-white/10 flex items-center justify-between">
          <button
            type="button"
            onClick={onBack}
            className="px-4 py-2 rounded-xl text-xs bg-white/[0.06] hover:bg-white/[0.12] border border-white/12 text-slate-200 cursor-pointer inline-flex items-center gap-1.5"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Назад
          </button>
          <button
            type="button"
            onClick={onNext}
            className="wdsk-ob-primary-btn px-5 py-2 rounded-xl text-xs font-bold text-white cursor-pointer inline-flex items-center gap-1.5"
          >
            Далее <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  )
}

/* =========================================================================
 * Screen 6: Animation Preset Selection (4 built-in presets + live orbs)
 * ========================================================================= */

const ANIMATION_OPTIONS: Array<{
  id: BuiltinAnimationPresetId
  title: string
  subtitle: string
  desc: string
}> = [
  {
    id: 'soft',
    title: 'Мягкий',
    subtitle: 'Blur-Fade + дыхание',
    desc: 'Плавные кино-переходы и спокойное дыхание подсветки'
  },
  {
    id: 'dynamic',
    title: 'Динамичный',
    subtitle: 'Slide + волна',
    desc: 'Сбалансированные переходы и фирменная волна пульсации'
  },
  {
    id: 'energetic',
    title: 'Энергичный',
    subtitle: 'Zoom + 2× волна',
    desc: 'Быстрый отклик, двойная волна и яркий неон'
  },
  {
    id: 'minimal',
    title: 'Минимал',
    subtitle: 'Лёгкий Fade',
    desc: 'Без фоновых орбов и пульсации — максимум FPS и строгости'
  }
]

const PresetLiveOrb: React.FC<{ presetId: BuiltinAnimationPresetId; active: boolean }> = ({
  presetId,
  active
}) => {
  const cfg = ANIMATION_PRESETS[presetId]
  const k = Math.max(0.2, Math.min(1, cfg.pulseIntensity / 100))
  const styleVars = {
    '--pulse-duration': `${cfg.pulseSpeedSec}s`,
    '--pulse-scale': (1 + k * 0.34).toFixed(3),
    '--pulse-breathe': (1 + k * 0.14).toFixed(3),
    '--pulse-opacity': (0.35 + k * 0.6).toFixed(3)
  } as React.CSSProperties

  const ringBase =
    'pointer-events-none absolute inset-0 rounded-full border-2 border-[#7c5cff]/80'

  return (
    <div style={styleVars} className="relative w-10 h-10 flex items-center justify-center shrink-0">
      {cfg.pulseMode === 'breathe' && (
        <span className={`${ringBase} bg-[#7c5cff]/25 wdsk-pulse-breathe`} />
      )}
      {cfg.pulseMode === 'ripple' && (
        <span className={`${ringBase} wdsk-pulse-ripple`} />
      )}
      {cfg.pulseMode === 'double-wave' && (
        <>
          <span className={`${ringBase} wdsk-pulse-double-wave`} />
          <span className={`${ringBase} border-sky-400/80 wdsk-pulse-double-wave wdsk-pulse-wave-2`} />
        </>
      )}
      <div
        className={`relative w-7 h-7 rounded-full flex items-center justify-center border ${
          active
            ? 'bg-gradient-to-br from-[#7c5cff] to-[#38bdf8] border-white/40 shadow-[0_0_14px_rgba(124,92,255,0.65)]'
            : 'bg-white/10 border-white/20'
        }`}
      >
        <Sparkles className={`w-3.5 h-3.5 ${active ? 'text-white' : 'text-indigo-200'}`} />
      </div>
    </div>
  )
}

export const AnimationsStep: React.FC<{
  currentPreset: string
  selectedPreset?: BuiltinAnimationPresetId
  onSelect: (id: BuiltinAnimationPresetId) => void
  onBack: () => void
  onNext: () => void
}> = ({ currentPreset, selectedPreset, onSelect, onBack, onNext }) => {
  const isCurrentBuiltin =
    currentPreset === 'soft' ||
    currentPreset === 'dynamic' ||
    currentPreset === 'energetic' ||
    currentPreset === 'minimal'

  const effectiveActive = selectedPreset ?? (isCurrentBuiltin ? currentPreset : undefined)

  return (
    <div className="w-full max-w-2xl mx-auto">
      <div className="wdsk-ob-card rounded-3xl p-6">
        <div className="text-center mb-5">
          <span className="text-[11px] font-semibold uppercase tracking-widest text-sky-300/90">
            Быстрая настройка · 2 из 3
          </span>
          <h2 className="text-xl sm:text-2xl font-bold text-white mt-1">
            Выберите режим анимаций
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            Определяет плавность вкладок, пульсацию кнопки подключения и фоновые эффекты
          </p>
          {!isCurrentBuiltin && !selectedPreset && (
            <div className="mt-2 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-indigo-500/15 border border-indigo-400/30 text-[11px] text-indigo-200">
              Сейчас используются ваши настройки анимаций — выберите пресет или нажмите «Далее»
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {ANIMATION_OPTIONS.map((item) => {
            const active = effectiveActive === item.id
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelect(item.id)}
                className={`p-4 rounded-2xl border text-left transition cursor-pointer flex items-center gap-3.5 ${
                  active
                    ? 'bg-gradient-to-br from-[#7c5cff]/22 to-[#38bdf8]/12 border-[#7c5cff]/80 shadow-[0_0_24px_-8px_rgba(124,92,255,0.6)]'
                    : 'bg-white/[0.03] hover:bg-white/[0.07] border-white/10 hover:border-white/22'
                }`}
              >
                <PresetLiveOrb presetId={item.id} active={active} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-white">{item.title}</span>
                    {active && (
                      <span className="w-4 h-4 rounded-full bg-gradient-to-br from-[#7c5cff] to-[#38bdf8] flex items-center justify-center shrink-0">
                        <Check className="w-2.5 h-2.5 text-white stroke-[3]" />
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-sky-300/90 font-medium mt-0.5">{item.subtitle}</div>
                  <p className="text-[11px] text-slate-400 mt-0.5 leading-snug">{item.desc}</p>
                </div>
              </button>
            )
          })}
        </div>

        <div className="mt-6 pt-4 border-t border-white/10 flex items-center justify-between">
          <button
            type="button"
            onClick={onBack}
            className="px-4 py-2 rounded-xl text-xs bg-white/[0.06] hover:bg-white/[0.12] border border-white/12 text-slate-200 cursor-pointer inline-flex items-center gap-1.5"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Назад
          </button>
          <button
            type="button"
            onClick={onNext}
            className="wdsk-ob-primary-btn px-5 py-2 rounded-xl text-xs font-bold text-white cursor-pointer inline-flex items-center gap-1.5"
          >
            Далее <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  )
}

/* =========================================================================
 * Screen 7: Custom Wallpaper Choice + Minimalist Preview + Ambilight Toggle
 * ========================================================================= */

const FORMAT_BADGES = ['PNG', 'JPG', 'WebP', 'AVIF', 'BMP', 'GIF', 'MP4', 'WebM', 'MOV']

export const WallpaperStep: React.FC<{
  stagedWallpaper?: StagedWallpaper
  defaultAmbilight: boolean
  onStageWallpaper: (wp: StagedWallpaper | undefined) => void
  onBack: () => void
  onSkipToFarewell: () => void
  onApplyToFarewell: () => void
}> = ({
  stagedWallpaper,
  defaultAmbilight,
  onStageWallpaper,
  onBack,
  onSkipToFarewell,
  onApplyToFarewell
}) => {
  const [wantsWallpaper, setWantsWallpaper] = useState<boolean>(Boolean(stagedWallpaper))
  const [picking, setPicking] = useState(false)
  const [mediaError, setMediaError] = useState(false)
  const videoRef = useRef<HTMLVideoElement | null>(null)

  const wallpaperPath = stagedWallpaper?.path ?? null
  const previewUrl = wallpaperPath ? toMediaUrl(wallpaperPath) : ''

  // Capture the mounted <video> node in effect body so cleanup releases the exact old handle
  // (never touching a newly mounted video or missing a nulled ref on unmount/switch to image)
  useEffect(() => {
    setMediaError(false)
    const v = videoRef.current
    return () => {
      if (v) {
        v.onerror = null
        v.pause()
        v.removeAttribute('src')
        v.load()
      }
    }
  }, [wallpaperPath])

  const handlePickFile = async (): Promise<void> => {
    if (picking) return
    setPicking(true)
    try {
      const filePath = await window.wdsk.config.pickMediaFile('wallpaper')
      if (!filePath) return
      const type = detectWallpaperType(filePath)
      setMediaError(false)
      onStageWallpaper({
        path: filePath,
        type,
        ambilightEnabled: stagedWallpaper ? stagedWallpaper.ambilightEnabled : defaultAmbilight
      })
    } finally {
      setPicking(false)
    }
  }

  const formatLabel =
    stagedWallpaper?.type === 'video'
      ? 'Видео'
      : stagedWallpaper?.type === 'gif'
        ? 'GIF'
        : 'Фото'

  return (
    <div className="w-full max-w-2xl mx-auto">
      <div className="wdsk-ob-card rounded-3xl p-6">
        <div className="text-center mb-5">
          <span className="text-[11px] font-semibold uppercase tracking-widest text-sky-300/90">
            Быстрая настройка · 3 из 3
          </span>
          <h2 className="text-xl sm:text-2xl font-bold text-white mt-1">
            Хотите сразу поставить кастомные обои?
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            Поддерживается любой популярный формат — картинки, анимации и видео
          </p>
          <div className="flex flex-wrap items-center justify-center gap-1.5 mt-3">
            {FORMAT_BADGES.map((ext) => (
              <span
                key={ext}
                className="px-2 py-0.5 rounded-md bg-white/[0.05] border border-white/10 text-[10px] font-mono text-slate-300"
              >
                {ext}
              </span>
            ))}
          </div>
        </div>

        {/* Initial Yes / No choice */}
        {!wantsWallpaper ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-4">
            <button
              type="button"
              onClick={() => setWantsWallpaper(true)}
              className="wdsk-ob-primary-btn p-4 rounded-2xl text-left cursor-pointer group"
            >
              <div className="flex items-center justify-between text-white font-bold text-sm">
                <span className="flex items-center gap-2">
                  <ImageIcon className="w-4 h-4" /> Да, выбрать обои
                </span>
                <ArrowRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" />
              </div>
              <p className="mt-1 text-[11px] text-white/80 leading-snug">
                Выберите файл и при желании включите автосинхронизацию цвета
              </p>
            </button>

            <button
              type="button"
              onClick={onSkipToFarewell}
              className="p-4 rounded-2xl text-left bg-white/[0.04] hover:bg-white/[0.09] border border-white/12 hover:border-white/25 transition cursor-pointer"
            >
              <div className="text-white font-semibold text-sm">Нет, оставить текущий фон</div>
              <p className="mt-1 text-[11px] text-slate-400 leading-snug">
                Сразу перейти в клиент — обои можно добавить в «Настройках» позже
              </p>
            </button>
          </div>
        ) : (
          /* Smoothly revealed "Ваши обои" panel (interface behind stays untouched!) */
          <div className="space-y-4 wdsk-ob-enter-forward">
            <div className="flex items-center justify-between">
              <div className="text-xs font-bold text-white flex items-center gap-1.5">
                <ImageIcon className="w-3.5 h-3.5 text-sky-300" /> Ваши обои
              </div>
              <span className="text-[11px] text-slate-400">
                Интерфейс обновится только после завершения настройки
              </span>
            </div>

            {!stagedWallpaper ? (
              <button
                type="button"
                disabled={picking}
                onClick={() => void handlePickFile()}
                className="w-full h-44 rounded-2xl border border-dashed border-[#7c5cff]/50 hover:border-[#38bdf8]/80 bg-white/[0.025] hover:bg-white/[0.05] transition flex flex-col items-center justify-center gap-2.5 cursor-pointer disabled:opacity-50"
              >
                <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-[#7c5cff]/25 to-[#38bdf8]/25 border border-[#7c5cff]/40 flex items-center justify-center text-indigo-200">
                  <Upload className="w-5 h-5" />
                </div>
                <div className="text-xs font-semibold text-white">
                  {picking ? 'Открытие проводника...' : 'Нажмите, чтобы выбрать файл обоев'}
                </div>
                <div className="text-[11px] text-slate-400">
                  Картинка, GIF или видео с вашего ПК
                </div>
              </button>
            ) : (
              <div className="space-y-3">
                {/* Minimalist wallpaper preview card */}
                <div className="relative h-48 w-full rounded-2xl overflow-hidden border border-white/15 bg-black/60 shadow-inner">
                  {mediaError ? (
                    <div className="w-full h-full flex flex-col items-center justify-center text-center px-6 gap-2 bg-slate-950/80">
                      {stagedWallpaper.type === 'video' ? (
                        <Film className="w-7 h-7 text-amber-300" />
                      ) : (
                        <AlertCircle className="w-7 h-7 text-amber-300" />
                      )}
                      <div className="text-xs font-medium text-slate-200">
                        Не удалось отобразить превью этого файла
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Для видео рекомендуются MP4 (H.264) или WebM
                      </div>
                    </div>
                  ) : stagedWallpaper.type === 'video' ? (
                    <video
                      key={wallpaperPath}
                      ref={videoRef}
                      src={previewUrl}
                      muted
                      loop
                      autoPlay
                      playsInline
                      preload="metadata"
                      onError={() => setMediaError(true)}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <img
                      src={previewUrl}
                      alt={getFileBasename(stagedWallpaper.path)}
                      onError={() => setMediaError(true)}
                      className="w-full h-full object-cover"
                    />
                  )}

                  {/* Minimalist bottom metadata pill */}
                  <div className="absolute inset-x-0 bottom-0 px-3.5 py-2.5 bg-gradient-to-t from-black/85 via-black/45 to-transparent flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="px-2 py-0.5 rounded-md bg-white/15 backdrop-blur-md text-[10px] font-semibold text-white shrink-0">
                        {formatLabel}
                      </span>
                      <span className="text-xs text-white/95 truncate">
                        {getFileBasename(stagedWallpaper.path)}
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={picking}
                      onClick={() => void handlePickFile()}
                      className="px-2.5 py-1 rounded-lg bg-white/15 hover:bg-white/25 backdrop-blur-md text-[11px] font-medium text-white cursor-pointer inline-flex items-center gap-1 shrink-0 transition"
                    >
                      <RefreshCw className="w-3 h-3" /> Заменить
                    </button>
                  </div>
                </div>

                {/* Ambilight auto-sync toggle directly under preview */}
                <div className="p-3.5 rounded-2xl bg-white/[0.04] border border-white/10 flex items-center justify-between gap-4">
                  <div>
                    <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5 text-sky-300" /> Автосинхронизация цвета (Ambilight)
                    </div>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Цвет акцента, подсветки и пульсации автоматически подстроится под ваши обои
                    </p>
                  </div>
                  <TogglePill
                    checked={stagedWallpaper.ambilightEnabled}
                    onChange={(next) =>
                      onStageWallpaper({
                        ...stagedWallpaper,
                        ambilightEnabled: next
                      })
                    }
                  />
                </div>
              </div>
            )}
          </div>
        )}

        <div className="mt-6 pt-4 border-t border-white/10 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              if (wantsWallpaper && !stagedWallpaper) {
                setWantsWallpaper(false)
              } else {
                onBack()
              }
            }}
            className="px-4 py-2 rounded-xl text-xs bg-white/[0.06] hover:bg-white/[0.12] border border-white/12 text-slate-200 cursor-pointer inline-flex items-center gap-1.5"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Назад
          </button>

          {wantsWallpaper && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onSkipToFarewell}
                className="px-3.5 py-2 rounded-xl text-xs bg-white/[0.05] hover:bg-white/[0.11] border border-white/10 text-slate-300 hover:text-white cursor-pointer transition"
              >
                Без обоев
              </button>
              <button
                type="button"
                disabled={!stagedWallpaper || mediaError}
                onClick={onApplyToFarewell}
                className="wdsk-ob-primary-btn px-5 py-2 rounded-xl text-xs font-bold text-white cursor-pointer disabled:opacity-40 inline-flex items-center gap-1.5"
              >
                Применить и продолжить <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
