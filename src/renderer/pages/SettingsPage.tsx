import React, { useState } from 'react'
import {
  FolderOpen,
  RotateCcw,
  Download,
  Upload,
  LayoutDashboard,
  Trash2,
  Grid3X3,
  Sparkles,
  ChevronDown,
  SlidersHorizontal,
  Keyboard,
  Palette,
  Wand2,
  MousePointer2,
  Orbit,
  CircleDot,
  Waves,
  Share2,
  Heart,
  Star,
  Save,
  Zap,
  RefreshCw,
  Loader2,
  ArrowUpCircle,
  AlertTriangle,
  FileText
} from 'lucide-react'
import { ANIMATION_PRESETS, DEFAULT_ANIMATION_CONFIG } from '../../shared/animationPresets'
import { DEFAULT_CONFIG, DEFAULT_CURSOR_EFFECTS, DEFAULT_HOTKEYS_CONFIG } from '../../shared/constants'
import { isBuiltinProfileModified, mergeThemeMediaHistories } from '../../shared/layoutPresets'
import { formatDisplayVersion } from '../../shared/changelog'
import type {
  AnimationConfig,
  AnimationPresetId,
  ConnectButtonShape,
  CursorColorMode,
  CursorEffectsConfig,
  CursorEffectType,
  CursorLayerMode,
  PulseMode,
  TabTransitionMode,
  WallpaperType
} from '../../shared/types/config'
import { useAppStore } from '../store/useAppStore'
import { GlassCard } from '../components/common/GlassCard'
import { TogglePill } from '../components/common/TogglePill'
import { MediaHistoryStrip } from '../components/common/MediaHistoryStrip'
import { SlidingSegmentedControl } from '../components/common/SlidingSegmentedControl'
import { HotkeysModal } from '../components/settings/HotkeysModal'
import { formatAcceleratorLabel } from '../../shared/hotkeyUtils'
import { BUTTON_SHAPES } from '../components/connect/FloatingConnectButton'
import {
  detectWallpaperType,
  removeFromImageHistory,
  removeFromWallpaperHistory,
  updateImageHistory,
  updateWallpaperHistory
} from '../services/mediaHistory'

const ACCENT_PRESETS = [
  { name: 'wdsk Фиолетово-синий', hex: '#7c5cff' },
  { name: 'Neon Cyan', hex: '#22d3ee' },
  { name: 'Cyber Violet', hex: '#a855f7' },
  { name: 'Emerald', hex: '#10b981' },
  { name: 'Crimson', hex: '#f43f5e' },
  { name: 'Solar Gold', hex: '#f59e0b' },
  { name: 'Arctic Blue', hex: '#3b82f6' }
]

const ANIM_PRESET_CARDS: Array<{ id: Exclude<AnimationPresetId, 'custom'>; label: string; desc: string }> = [
  { id: 'soft', label: 'Мягкий', desc: 'Blur + дыхание' },
  { id: 'dynamic', label: 'Динамичный', desc: 'Slide + волна' },
  { id: 'energetic', label: 'Энергичный', desc: 'Zoom + 2× волна' },
  { id: 'minimal', label: 'Минимал', desc: 'Без орбов и пульса' }
]

const PULSE_MODE_OPTIONS: Array<{ id: PulseMode; label: string }> = [
  { id: 'ripple', label: 'Волна' },
  { id: 'breathe', label: 'Дыхание' },
  { id: 'double-wave', label: '2× Волна' },
  { id: 'heartbeat', label: 'Пульс' },
  { id: 'off', label: 'Выкл' }
]

const TAB_TRANSITION_OPTIONS: Array<{ id: TabTransitionMode; label: string }> = [
  { id: 'slide', label: 'Slide' },
  { id: 'blur-fade', label: 'Blur-Fade' },
  { id: 'zoom', label: 'Zoom' },
  { id: 'fade', label: 'Fade' },
  { id: 'none', label: 'Нет' }
]

const AMBILIGHT_SMOOTH_PRESETS: Array<{ label: string; intervalMs: number; smoothingAlpha: number }> = [
  { label: 'Быстро', intervalMs: 280, smoothingAlpha: 0.28 },
  { label: 'Плавно', intervalMs: 420, smoothingAlpha: 0.18 },
  { label: 'Кино', intervalMs: 650, smoothingAlpha: 0.09 }
]

const CURSOR_EFFECT_CARDS: Array<{
  id: CursorEffectType
  label: string
  desc: string
  icon: React.ReactNode
}> = [
  { id: 'antigravity', label: 'Antigravity', desc: 'Поле штрихов', icon: <Sparkles className="w-3.5 h-3.5" /> },
  { id: 'orb-follow', label: 'Слежка', desc: 'Магнитный орб', icon: <Orbit className="w-3.5 h-3.5" /> },
  { id: 'particles-trail', label: 'Шлейф точек', desc: 'Искры и кружки', icon: <CircleDot className="w-3.5 h-3.5" /> },
  { id: 'ribbon', label: 'Неоновая лента', desc: 'Плавная линия', icon: <Waves className="w-3.5 h-3.5" /> },
  { id: 'constellation', label: 'Созвездие', desc: 'Паутина линий', icon: <Share2 className="w-3.5 h-3.5" /> },
  { id: 'gravity-grid', label: 'Сетка', desc: 'Грави-линза', icon: <Grid3X3 className="w-3.5 h-3.5" /> },
  { id: 'hearts', label: 'Сердечки', desc: 'Парящий шлейф', icon: <Heart className="w-3.5 h-3.5" /> },
  { id: 'sparkles', label: 'Звёздная пыль', desc: 'Мерцание звёзд', icon: <Star className="w-3.5 h-3.5" /> }
]

const CURSOR_COLOR_OPTIONS: Array<{ id: CursorColorMode; label: string }> = [
  { id: 'antigravity', label: 'Antigravity' },
  { id: 'accent', label: 'Акцент / Ambilight' },
  { id: 'rainbow', label: 'Радуга' }
]

const CURSOR_LAYER_OPTIONS: Array<{ id: CursorLayerMode; label: string }> = [
  { id: 'over-ui', label: 'Поверх всего' },
  { id: 'behind-ui', label: 'Под карточками' }
]

export const SettingsPage: React.FC = () => {
  const config = useAppStore((s) => s.config)
  const patchConfig = useAppStore((s) => s.patchConfig)
  const enterLayoutEditMode = useAppStore((s) => s.enterLayoutEditMode)
  const openSaveConfigModal = useAppStore((s) => s.openSaveConfigModal)
  const switchLayoutProfile = useAppStore((s) => s.switchLayoutProfile)
  const deleteLayoutProfile = useAppStore((s) => s.deleteLayoutProfile)
  const showNotice = useAppStore((s) => s.showNotice)
  const setOnboardingOpen = useAppStore((s) => s.setOnboardingOpen)
  const updateState = useAppStore((s) => s.updateState)
  const setUpdateModalOpen = useAppStore((s) => s.setUpdateModalOpen)
  const checkForUpdates = useAppStore((s) => s.checkForUpdates)
  const [advancedNetOpen, setAdvancedNetOpen] = useState(false)
  const [hotkeysModalOpen, setHotkeysModalOpen] = useState(false)

  const { theme } = config
  const anim = theme.animations ?? DEFAULT_ANIMATION_CONFIG
  const cursorFx = theme.cursorEffects ?? DEFAULT_CURSOR_EFFECTS
  const hotkeys = config.hotkeys ?? DEFAULT_HOTKEYS_CONFIG
  const uiScale = config.uiScale ?? 1

  const isLowPowerMode =
    !theme.surface.glassBlur &&
    !theme.surface.lightEffects &&
    !anim.ambientOrbs &&
    !cursorFx.enabled

  const toggleLowPowerMode = async (enabled: boolean): Promise<void> => {
    if (enabled) {
      await patchConfig({
        theme: {
          wallpaper: { blurPx: 0 },
          surface: {
            glassBlur: false,
            lightEffects: false,
            animations: false
          },
          animations: {
            ...ANIMATION_PRESETS.minimal,
            enabled: false,
            preset: 'minimal',
            ambientOrbs: false,
            microInteractions: false,
            tabTransition: 'none'
          },
          cursorEffects: {
            enabled: false
          }
        }
      })
      showNotice(
        'Лёгкий режим включён',
        'Отключены размытие стекла, свечение, фоновые орбы и эффекты курсора для максимального FPS.',
        'info'
      )
    } else {
      await patchConfig({
        theme: {
          surface: {
            glassBlur: true,
            lightEffects: true,
            animations: true
          },
          animations: {
            ...DEFAULT_ANIMATION_CONFIG,
            enabled: true
          },
          cursorEffects: {
            enabled: true
          }
        }
      })
      showNotice('Полные эффекты восстановлены', 'Стекло, свечение и плавные анимации снова активны.', 'info')
    }
  }

  const patchCursorEffects = async (patch: Partial<CursorEffectsConfig>): Promise<void> => {
    await patchConfig({
      theme: {
        cursorEffects: patch
      }
    })
  }

  const patchAnimations = async (patch: Partial<AnimationConfig>): Promise<void> => {
    const isPresetSwitch = patch.preset !== undefined
    const nextEnabled = patch.enabled !== undefined ? patch.enabled : anim.enabled
    await patchConfig({
      theme: {
        animations: {
          ...patch,
          ...(isPresetSwitch ? {} : { preset: 'custom' })
        },
        ...(patch.enabled !== undefined ? { surface: { animations: nextEnabled } } : {})
      }
    })
  }

  const applyAnimationPreset = async (presetId: Exclude<AnimationPresetId, 'custom'>): Promise<void> => {
    await patchConfig({
      theme: {
        animations: {
          enabled: true,
          preset: presetId,
          ...ANIMATION_PRESETS[presetId]
        },
        surface: { animations: true }
      }
    })
  }

  const handleResetAppearance = async (): Promise<void> => {
    const curTheme = useAppStore.getState().config.theme
    const resetTheme = mergeThemeMediaHistories(curTheme, structuredClone(DEFAULT_CONFIG.theme))
    await patchConfig({
      uiScale: 1,
      theme: resetTheme
    })
  }

  const handlePickWallpaper = async (slot: 'base' | 'connected'): Promise<void> => {
    const filePath = await window.wdsk.config.pickMediaFile('wallpaper')
    if (!filePath) return
    const type: WallpaperType = detectWallpaperType(filePath)
    const wp = useAppStore.getState().config.theme.wallpaper
    if (slot === 'base') {
      const nextHistory = updateWallpaperHistory(
        wp.history,
        { path: wp.localPath, type: wp.type },
        filePath
      )
      await patchConfig({
        theme: {
          wallpaper: { type, localPath: filePath, history: nextHistory }
        }
      })
    } else {
      const nextHistory = updateWallpaperHistory(
        wp.connectedHistory,
        { path: wp.connectedLocalPath, type: wp.connectedType },
        filePath
      )
      await patchConfig({
        theme: {
          wallpaper: { connectedType: type, connectedLocalPath: filePath, connectedHistory: nextHistory }
        }
      })
    }
  }

  const handleSelectWallpaperFromHistory = async (
    slot: 'base' | 'connected',
    item: { path: string; type: Exclude<WallpaperType, 'none'> }
  ): Promise<void> => {
    const wp = useAppStore.getState().config.theme.wallpaper
    if (slot === 'base') {
      const nextHistory = updateWallpaperHistory(
        wp.history,
        { path: wp.localPath, type: wp.type },
        item.path
      )
      await patchConfig({
        theme: {
          wallpaper: { type: item.type, localPath: item.path, history: nextHistory }
        }
      })
    } else {
      const nextHistory = updateWallpaperHistory(
        wp.connectedHistory,
        { path: wp.connectedLocalPath, type: wp.connectedType },
        item.path
      )
      await patchConfig({
        theme: {
          wallpaper: {
            connectedType: item.type,
            connectedLocalPath: item.path,
            connectedHistory: nextHistory
          }
        }
      })
    }
  }

  const handleRemoveWallpaperHistory = async (slot: 'base' | 'connected', path: string): Promise<void> => {
    const wp = useAppStore.getState().config.theme.wallpaper
    if (slot === 'base') {
      await patchConfig({
        theme: { wallpaper: { history: removeFromWallpaperHistory(wp.history, path) } }
      })
    } else {
      await patchConfig({
        theme: { wallpaper: { connectedHistory: removeFromWallpaperHistory(wp.connectedHistory, path) } }
      })
    }
  }

  const handleResetWallpaper = async (slot: 'base' | 'connected'): Promise<void> => {
    const wp = useAppStore.getState().config.theme.wallpaper
    if (slot === 'base') {
      const nextHistory =
        wp.localPath && wp.type !== 'none'
          ? updateWallpaperHistory(wp.history, { path: wp.localPath, type: wp.type }, '')
          : wp.history
      const noConnected = !wp.dualModeEnabled || wp.connectedType === 'none' || !wp.connectedLocalPath
      await patchConfig({
        theme: {
          wallpaper: { type: 'none', localPath: null, history: nextHistory },
          ...(noConnected ? { ambilight: { enabled: false } } : {})
        }
      })
    } else {
      const nextHistory =
        wp.connectedLocalPath && wp.connectedType !== 'none'
          ? updateWallpaperHistory(
              wp.connectedHistory,
              { path: wp.connectedLocalPath, type: wp.connectedType },
              ''
            )
          : wp.connectedHistory
      const noBase = wp.type === 'none' || !wp.localPath
      await patchConfig({
        theme: {
          wallpaper: { connectedType: 'none', connectedLocalPath: null, connectedHistory: nextHistory },
          ...(noBase ? { ambilight: { enabled: false } } : {})
        }
      })
    }
  }

  const handlePickCustomShape = async (slot: 'base' | 'connected'): Promise<void> => {
    const filePath = await window.wdsk.config.pickMediaFile('svg')
    if (!filePath) return
    const btn = useAppStore.getState().config.theme.connectButton
    if (slot === 'base') {
      const nextHistory = updateImageHistory(btn.history, btn.customImagePath, filePath)
      await patchConfig({
        theme: {
          connectButton: { customImagePath: filePath, customSvgPath: filePath, history: nextHistory }
        }
      })
    } else {
      const nextHistory = updateImageHistory(btn.connectedHistory, btn.connectedImagePath, filePath)
      await patchConfig({
        theme: {
          connectButton: { connectedImagePath: filePath, connectedHistory: nextHistory }
        }
      })
    }
  }

  const handleSelectButtonImageFromHistory = async (
    slot: 'base' | 'connected',
    path: string
  ): Promise<void> => {
    const btn = useAppStore.getState().config.theme.connectButton
    if (slot === 'base') {
      const nextHistory = updateImageHistory(btn.history, btn.customImagePath, path)
      await patchConfig({
        theme: {
          connectButton: { customImagePath: path, customSvgPath: path, history: nextHistory }
        }
      })
    } else {
      const nextHistory = updateImageHistory(btn.connectedHistory, btn.connectedImagePath, path)
      await patchConfig({
        theme: {
          connectButton: { connectedImagePath: path, connectedHistory: nextHistory }
        }
      })
    }
  }

  const handleRemoveButtonHistory = async (slot: 'base' | 'connected', path: string): Promise<void> => {
    const btn = useAppStore.getState().config.theme.connectButton
    if (slot === 'base') {
      await patchConfig({
        theme: { connectButton: { history: removeFromImageHistory(btn.history, path) } }
      })
    } else {
      await patchConfig({
        theme: { connectButton: { connectedHistory: removeFromImageHistory(btn.connectedHistory, path) } }
      })
    }
  }

  const handleClearCustomImage = async (slot: 'base' | 'connected'): Promise<void> => {
    const btn = useAppStore.getState().config.theme.connectButton
    if (slot === 'base') {
      const nextHistory = btn.customImagePath
        ? updateImageHistory(btn.history, btn.customImagePath, '')
        : btn.history
      await patchConfig({
        theme: {
          connectButton: { customImagePath: null, customSvgPath: null, history: nextHistory }
        }
      })
    } else {
      const nextHistory = btn.connectedImagePath
        ? updateImageHistory(btn.connectedHistory, btn.connectedImagePath, '')
        : btn.connectedHistory
      await patchConfig({
        theme: {
          connectButton: { connectedImagePath: null, connectedHistory: nextHistory }
        }
      })
    }
  }

  return (
    <div className="space-y-4">
      <div className="wdsk-readable">
        <h2 className="text-base font-bold text-white">Настройки</h2>
        <p className="text-xs text-slate-400">
          Свои обои (картинка / GIF / MP4), Live Ambilight, форма кнопки, чистый режим без бордов и система
        </p>
      </div>

      {/* 0. Custom Layout Studio & UI Scale */}
      <GlassCard className="p-4 space-y-3.5 border-[rgba(var(--acc-rgb),0.28)]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-semibold text-white flex items-center gap-1.5">
              <LayoutDashboard className="w-4 h-4 accent-text" /> Кастомное расположение (Layout Studio)
            </div>
            <div className="text-xs text-slate-400 mt-0.5">
              Перетаскивай, меняй размер, переименовывай и добавляй виджеты на любые вкладки (кроме Настроек)
            </div>
          </div>
          <button
            type="button"
            onClick={() => enterLayoutEditMode('dashboard')}
            className="px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-950 accent-bg accent-glow cursor-pointer flex items-center gap-1.5"
          >
            <LayoutDashboard className="w-3.5 h-3.5" /> Редактировать интерфейс
          </button>
        </div>

        {/* Saved Layout & Style Profiles Board */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs text-slate-300 font-medium">
                Сохранённые конфиги (раскладка + обои, цвета, эффекты)
              </div>
              <div className="text-[11px] text-slate-400">
                Сохраняйте готовые стили и переключайтесь между ними в 1 клик
              </div>
            </div>
            <button
              type="button"
              onClick={openSaveConfigModal}
              className="px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-white/10 hover:bg-white/18 border border-white/15 hover:border-[rgba(var(--acc-rgb),0.5)] text-white cursor-pointer flex items-center gap-1.5 transition shrink-0"
            >
              <Save className="w-3.5 h-3.5 accent-text" /> Сохранить конфиг
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {config.layout.profiles.map((prof) => {
              const active = prof.id === config.layout.activeProfileId
              const builtinDirty = active && prof.builtin && isBuiltinProfileModified(prof)
              return (
                <div
                  key={prof.id}
                  className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border transition ${
                    active
                      ? 'border-[rgba(var(--acc-rgb),0.6)] bg-[rgba(var(--acc-rgb),0.14)]'
                      : 'border-white/10 bg-black/30 hover:border-white/25'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => void switchLayoutProfile(prof.id)}
                    className="flex-1 text-left min-w-0 cursor-pointer"
                  >
                    <div className="text-xs font-semibold text-white truncate">{prof.name}</div>
                    <div className={`text-[10px] font-mono ${builtinDirty ? 'text-amber-300' : 'text-slate-400'}`}>
                      {active
                        ? builtinDirty
                          ? '● Активен · не сохранён'
                          : prof.themeSnapshot
                            ? '● Активен · Стиль + Раскладка'
                            : prof.builtin
                              ? '● Активен · Встроенный'
                              : '● Активен · Раскладка'
                        : prof.builtin
                          ? 'Встроенный'
                          : prof.themeSnapshot
                            ? 'Стиль + Раскладка'
                            : 'Раскладка'}
                    </div>
                  </button>
                  {!prof.builtin && (
                    <button
                      type="button"
                      onClick={() => void deleteLayoutProfile(prof.id)}
                      title="Удалить конфиг"
                      className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              )
            })}
          </div>

          <div className="flex items-start gap-2.5 px-3 py-2.5 rounded-xl border border-amber-400/35 bg-amber-500/10 text-[11px] leading-relaxed text-amber-100/90">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <div>
              <span className="font-semibold text-amber-300">Важно: сохраняйте свой стиль.</span>{' '}
              Встроенные пресеты (<span className="text-white/95">По умолчанию</span>,{' '}
              <span className="text-white/95">Минимал</span>, <span className="text-white/95">Подробно</span>) всегда
              остаются заводскими — если настроить раскладку на одном из них и переключиться на другой профиль без
              сохранения, изменения пропадут. При смене встроенного пресета сбрасываются только расположение и виджеты —{' '}
              <span className="text-white/95">обои, цвета, эффекты и масштаб сохраняются</span>.
            </div>
          </div>
        </div>

        {/* Snap to Grid + UI Scale */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 border-t border-white/10">
          <div className="flex items-center justify-between gap-2 text-xs text-slate-200">
            <div className="flex items-center gap-2">
              <Grid3X3 className="w-4 h-4 accent-text shrink-0" />
              <div>
                <div className="font-medium text-white">Включить сетку (Snap to Grid)</div>
                <div className="text-[11px] text-slate-400">Прилипание к центру и уровню соседей</div>
              </div>
            </div>
            <TogglePill
              checked={config.layout.snapToGrid}
              onChange={(v) => void patchConfig({ layout: { ...config.layout, snapToGrid: v } })}
            />
          </div>

          <div>
            <div className="flex items-center justify-between text-xs text-slate-400 mb-1">
              <span>Масштаб интерфейса (не трогает кастомные размеры)</span>
              <div className="flex items-center gap-2">
                <span className="font-mono text-white">{Math.round(uiScale * 100)}%</span>
                {uiScale !== 1 && (
                  <button
                    type="button"
                    onClick={() => void patchConfig({ uiScale: 1 })}
                    className="text-[10px] accent-text hover:underline cursor-pointer"
                  >
                    100%
                  </button>
                )}
              </div>
            </div>
            <input
              type="range"
              min={75}
              max={130}
              step={5}
              value={Math.round(uiScale * 100)}
              onChange={(e) => void patchConfig({ uiScale: Number(e.target.value) / 100 })}
              className="w-full cursor-pointer"
            />
          </div>
        </div>
      </GlassCard>

      {/* 1. Wallpapers & Live Ambilight */}
      <GlassCard className="p-4 space-y-3.5">
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold text-white">
                {theme.wallpaper.dualModeEnabled
                  ? '🖼 Обои при отключённом VPN (PNG / GIF / MP4 / WebM)'
                  : '🖼 Свои обои (PNG / JPG / WebP / GIF / MP4 / WebM)'}
              </div>
              <div className="text-xs text-slate-400 truncate max-w-md font-mono mt-0.5">
                {theme.wallpaper.localPath ? theme.wallpaper.localPath : 'Стандартный неоновый градиент'}
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => void handlePickWallpaper('base')}
                className="px-3 py-1.5 rounded-xl text-xs font-semibold text-slate-950 accent-bg accent-glow cursor-pointer flex items-center gap-1.5"
              >
                <FolderOpen className="w-3.5 h-3.5" /> Выбрать файл
              </button>
              <button
                type="button"
                onClick={() => void handleResetWallpaper('base')}
                className="px-2.5 py-1.5 rounded-xl text-xs bg-white/8 hover:bg-white/14 border border-white/12 text-slate-200 cursor-pointer flex items-center gap-1"
              >
                <RotateCcw className="w-3.5 h-3.5" /> Сброс
              </button>
            </div>
          </div>

          <MediaHistoryStrip
            label={theme.wallpaper.dualModeEnabled ? 'История (VPN выключен)' : 'Последние обои'}
            items={theme.wallpaper.history ?? []}
            variant="wallpaper"
            onSelect={(item) => void handleSelectWallpaperFromHistory('base', item)}
            onRemove={(p) => void handleRemoveWallpaperHistory('base', p)}
          />
        </div>

        {/* Dual-State Wallpaper Toggle */}
        <div className="p-3 rounded-xl bg-black/30 border border-white/8 space-y-2">
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-semibold text-white">🔄 Смена обоев по статусу VPN</div>
              <div className="text-xs text-slate-400">
                Плавный переход на другие обои (фото / GIF / видео) при подключении VPN и обратно при отключении
              </div>
            </div>
            <TogglePill
              checked={Boolean(theme.wallpaper.dualModeEnabled)}
              onChange={(v) => void patchConfig({ theme: { wallpaper: { dualModeEnabled: v } } })}
            />
          </div>

          {/* Smooth animated reveal for Connected Wallpaper + its own 10-item history */}
          <div
            className={`grid transition-[grid-template-rows,opacity] duration-300 ease-out ${
              theme.wallpaper.dualModeEnabled
                ? 'grid-rows-[1fr] opacity-100'
                : 'grid-rows-[0fr] opacity-0 pointer-events-none'
            }`}
          >
            <div className="overflow-hidden">
              <div className="pt-2.5 mt-1 border-t border-white/10 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold text-white">⚡ Обои при активном VPN</div>
                    <div className="text-[11px] text-slate-400 truncate max-w-md font-mono mt-0.5">
                      {theme.wallpaper.connectedLocalPath
                        ? theme.wallpaper.connectedLocalPath
                        : 'Не выбрано — останутся основные обои'}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handlePickWallpaper('connected')}
                      className="px-3 py-1.5 rounded-xl text-xs font-medium bg-white/10 hover:bg-white/16 border border-white/15 text-white cursor-pointer flex items-center gap-1.5"
                    >
                      <FolderOpen className="w-3.5 h-3.5 accent-text" /> Выбрать файл
                    </button>
                    {theme.wallpaper.connectedLocalPath && (
                      <button
                        type="button"
                        onClick={() => void handleResetWallpaper('connected')}
                        className="px-2.5 py-1.5 rounded-xl text-xs bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/30 text-rose-200 cursor-pointer flex items-center gap-1"
                      >
                        <RotateCcw className="w-3.5 h-3.5" /> Сброс
                      </button>
                    )}
                  </div>
                </div>

                <MediaHistoryStrip
                  label="История (VPN активен)"
                  items={theme.wallpaper.connectedHistory ?? []}
                  variant="wallpaper"
                  onSelect={(item) => void handleSelectWallpaperFromHistory('connected', item)}
                  onRemove={(p) => void handleRemoveWallpaperHistory('connected', p)}
                />
              </div>
            </div>
          </div>
        </div>

        <div className="p-3 rounded-xl bg-black/30 border border-white/8 space-y-2.5">
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-semibold text-white">🌈 Автосинхрон цвета (Live Ambilight)</div>
              <div className="text-xs text-slate-400">
                Снимает доминирующий цвет с картинки/гифки/видео и плавно перекрашивает кнопку, свечение и график
              </div>
            </div>
            <TogglePill
              checked={theme.ambilight.enabled}
              disabled={
                theme.wallpaper.type === 'none' &&
                (!theme.wallpaper.dualModeEnabled || theme.wallpaper.connectedType === 'none')
              }
              onChange={(v) => void patchConfig({ theme: { ambilight: { enabled: v } } })}
            />
          </div>

          {theme.ambilight.enabled && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/8">
              <span className="text-[11px] text-slate-400">Плавность смены цвета</span>
              <SlidingSegmentedControl
                className="min-w-[210px]"
                options={AMBILIGHT_SMOOTH_PRESETS.map((p) => ({ id: p.label, label: p.label }))}
                value={
                  AMBILIGHT_SMOOTH_PRESETS.find(
                    (p) => Math.abs(theme.ambilight.smoothingAlpha - p.smoothingAlpha) < 0.04
                  )?.label ?? 'Плавно'
                }
                onChange={(label) => {
                  const p = AMBILIGHT_SMOOTH_PRESETS.find((x) => x.label === label)
                  if (!p) return
                  void patchConfig({
                    theme: {
                      ambilight: { intervalMs: p.intervalMs, smoothingAlpha: p.smoothingAlpha }
                    }
                  })
                }}
              />
            </div>
          )}

          <div className="flex items-center justify-between gap-3 pt-2 border-t border-white/8 text-xs text-slate-300">
            <div>
              <div className="font-medium text-white">Пауза видео-обоев в фоне / трее</div>
              <div className="text-[11px] text-slate-400">
                Снимает нагрузку с GPU во время игр, когда окно свёрнуто
              </div>
            </div>
            <TogglePill
              checked={theme.wallpaper.pauseWhenHidden}
              onChange={(v) => void patchConfig({ theme: { wallpaper: { pauseWhenHidden: v } } })}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <div className="flex justify-between text-xs text-slate-400 mb-1">
              <span>Затемнение обоев</span>
              <span className="font-mono text-white">{Math.round(theme.wallpaper.dimOpacity * 100)}%</span>
            </div>
            <input
              type="range"
              min={10}
              max={90}
              value={Math.round(theme.wallpaper.dimOpacity * 100)}
              onChange={(e) =>
                void patchConfig({ theme: { wallpaper: { dimOpacity: Number(e.target.value) / 100 } } })
              }
              className="w-full cursor-pointer"
            />
          </div>
          <div>
            <div className="flex justify-between text-xs text-slate-400 mb-1">
              <span>Размытие обоев</span>
              <span className="font-mono text-white">{theme.wallpaper.blurPx}px</span>
            </div>
            <input
              type="range"
              min={0}
              max={24}
              value={theme.wallpaper.blurPx}
              onChange={(e) =>
                void patchConfig({ theme: { wallpaper: { blurPx: Number(e.target.value) } } })
              }
              className="w-full cursor-pointer"
            />
          </div>
        </div>
      </GlassCard>

      {/* 2. Power Button Shape & Custom PNG Character */}
      <GlassCard className="p-4 space-y-3.5">
        <div>
          <div className="text-xs font-semibold text-white">✨ Форма кнопки подключения</div>
          <div className="text-xs text-slate-400">
            Кнопка парит на Главной без задней рамки; свечение и пульсация повторяют выбранную форму
          </div>
        </div>

        <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
          {(Object.entries(BUTTON_SHAPES) as Array<[Exclude<ConnectButtonShape, 'custom'>, { label: string; path: string }]>).map(
            ([key, sh]) => {
              const active = !theme.connectButton.customImagePath && theme.connectButton.shape === key
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() =>
                    void patchConfig({
                      theme: { connectButton: { shape: key, customImagePath: null, customSvgPath: null } }
                    })
                  }
                  className={`flex flex-col items-center gap-1.5 p-2.5 rounded-xl border transition cursor-pointer ${
                    active
                      ? 'border-[rgba(var(--acc-rgb),0.65)] bg-[rgba(var(--acc-rgb),0.14)] accent-glow'
                      : 'border-white/10 bg-black/30 hover:border-white/30'
                  }`}
                >
                  <svg viewBox="0 0 200 200" className="w-9 h-9">
                    <path
                      d={sh.path}
                      fill="rgba(var(--acc-rgb), 0.16)"
                      stroke="var(--acc)"
                      strokeWidth="8"
                      strokeLinejoin="round"
                    />
                  </svg>
                  <span className="text-xs text-slate-200">{sh.label}</span>
                </button>
              )
            }
          )}
        </div>

        {/* Separate Custom PNG / Character Section */}
        <div className="p-3 rounded-xl bg-black/30 border border-white/10 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold text-white">
                {theme.connectButton.dualModeEnabled
                  ? '🎨 Картинка кнопки при отключённом VPN (PNG / SVG)'
                  : '🎨 Своё PNG / GIF / Персонаж (отдельно от формы)'}
              </div>
              <div className="text-[11px] text-slate-400 truncate font-mono mt-0.5">
                {theme.connectButton.customImagePath
                  ? theme.connectButton.customImagePath
                  : 'Поддерживаются PNG, GIF, WebP и SVG — пульсация обводит силуэт, а статус ON/OFF переносится над текстом'}
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => void handlePickCustomShape('base')}
                className="px-3 py-1.5 rounded-xl text-xs font-medium bg-white/10 hover:bg-white/16 border border-white/15 text-white cursor-pointer"
              >
                Выбрать PNG / GIF
              </button>
              {theme.connectButton.customImagePath && (
                <button
                  type="button"
                  onClick={() => void handleClearCustomImage('base')}
                  className="px-2.5 py-1.5 rounded-xl text-xs bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/30 text-rose-200 cursor-pointer"
                >
                  Сброс
                </button>
              )}
            </div>
          </div>

          <MediaHistoryStrip
            label={theme.connectButton.dualModeEnabled ? 'История (VPN выключен)' : 'Последние картинки кнопки'}
            items={(theme.connectButton.history ?? []).map((p) => ({ path: p, type: 'image' }))}
            variant="avatar"
            onSelect={(item) => void handleSelectButtonImageFromHistory('base', item.path)}
            onRemove={(p) => void handleRemoveButtonHistory('base', p)}
          />

          {/* Dual-State Button PNG Toggle + Smooth Reveal */}
          <div className="pt-2 border-t border-white/8 space-y-2">
            <div className="flex items-center justify-between gap-3 text-xs text-slate-300">
              <div>
                <div className="font-medium text-white">🔄 Смена картинки кнопки по статусу VPN</div>
                <div className="text-[11px] text-slate-400">
                  Плавно меняет PNG / GIF персонажа и цвет пульсации при включении и выключении VPN
                </div>
              </div>
              <TogglePill
                checked={Boolean(theme.connectButton.dualModeEnabled)}
                onChange={(v) =>
                  void patchConfig({ theme: { connectButton: { dualModeEnabled: v } } })
                }
              />
            </div>

            <div
              className={`grid transition-[grid-template-rows,opacity] duration-300 ease-out ${
                theme.connectButton.dualModeEnabled
                  ? 'grid-rows-[1fr] opacity-100'
                  : 'grid-rows-[0fr] opacity-0 pointer-events-none'
              }`}
            >
              <div className="overflow-hidden">
                <div className="pt-2 mt-1 border-t border-white/10 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold text-white">⚡ Картинка кнопки при активном VPN</div>
                      <div className="text-[11px] text-slate-400 truncate font-mono mt-0.5">
                        {theme.connectButton.connectedImagePath
                          ? theme.connectButton.connectedImagePath
                          : 'Не выбрано — останется основная картинка'}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handlePickCustomShape('connected')}
                        className="px-3 py-1.5 rounded-xl text-xs font-medium bg-white/10 hover:bg-white/16 border border-white/15 text-white cursor-pointer"
                      >
                        Выбрать PNG / GIF
                      </button>
                      {theme.connectButton.connectedImagePath && (
                        <button
                          type="button"
                          onClick={() => void handleClearCustomImage('connected')}
                          className="px-2.5 py-1.5 rounded-xl text-xs bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/30 text-rose-200 cursor-pointer"
                        >
                          Сброс
                        </button>
                      )}
                    </div>
                  </div>

                  <MediaHistoryStrip
                    label="История (VPN активен)"
                    items={(theme.connectButton.connectedHistory ?? []).map((p) => ({
                      path: p,
                      type: 'image'
                    }))}
                    variant="avatar"
                    onSelect={(item) => void handleSelectButtonImageFromHistory('connected', item.path)}
                    onRemove={(p) => void handleRemoveButtonHistory('connected', p)}
                  />
                </div>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between text-xs text-slate-300 pt-2 border-t border-white/8">
            <div>
              <div className="font-medium text-white">Автосинхрон цвета пульсации под PNG / GIF</div>
              <div className="text-[11px] text-slate-400">
                Снимает доминирующий цвет прямо с активного PNG / GIF персонажа (если выкл — берёт цвет темы)
              </div>
            </div>
            <TogglePill
              checked={theme.connectButton.customImagePulseAutoColor ?? true}
              onChange={(v) =>
                void patchConfig({ theme: { connectButton: { customImagePulseAutoColor: v } } })
              }
            />
          </div>
        </div>
      </GlassCard>

      {/* 2.5. Dedicated Animations & Pulse Studio Board */}
      <GlassCard className="p-4 space-y-3.5 border-[rgba(var(--acc-rgb),0.24)]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-semibold text-white flex items-center gap-1.5">
              <Sparkles className="w-4 h-4 accent-text" /> Анимации и Пульсация
            </div>
            <div className="text-xs text-slate-400 mt-0.5">
              Плавные переходы между вкладками, стиль пульсации кнопки, скорость и микро-отклик интерфейса
            </div>
          </div>
          <div className="flex items-center gap-2">
            {anim.preset === 'custom' && anim.enabled && (
              <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-white/10 text-slate-300 border border-white/15">
                Свой режим
              </span>
            )}
            <TogglePill
              checked={anim.enabled}
              onChange={(v) => void patchAnimations({ enabled: v, preset: anim.preset })}
            />
          </div>
        </div>

        {/* 4 One-Click Animation Presets */}
        <div className={`grid grid-cols-2 sm:grid-cols-4 gap-2 transition-opacity ${anim.enabled ? '' : 'opacity-45 pointer-events-none'}`}>
          {ANIM_PRESET_CARDS.map((p) => {
            const active = anim.enabled && anim.preset === p.id
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => void applyAnimationPreset(p.id)}
                className={`px-3 py-2 rounded-xl border text-left cursor-pointer transition ${
                  active
                    ? 'border-[rgba(var(--acc-rgb),0.7)] bg-[rgba(var(--acc-rgb),0.16)] accent-glow'
                    : 'border-white/10 bg-black/30 hover:border-white/25'
                }`}
              >
                <div className="text-xs font-semibold text-white">{p.label}</div>
                <div className="text-[10px] text-slate-400 mt-0.5">{p.desc}</div>
              </button>
            )
          })}
        </div>

        {/* Two sub-columns: Button Pulse + Tab Transitions & Micro-interactions */}
        <div className={`grid grid-cols-1 sm:grid-cols-2 gap-3 transition-opacity ${anim.enabled ? '' : 'opacity-45 pointer-events-none'}`}>
          {/* Pulse Settings */}
          <div className="p-3 rounded-xl bg-black/30 border border-white/8 space-y-2.5">
            <div className="text-xs font-semibold text-white">💓 Пульсация кнопки подключения</div>

            <SlidingSegmentedControl
              options={PULSE_MODE_OPTIONS}
              value={anim.pulseMode}
              onChange={(mode) => void patchAnimations({ pulseMode: mode })}
            />

            <div>
              <div className="flex justify-between text-[11px] text-slate-400 mb-1">
                <span>Скорость пульсации</span>
                <span className="font-mono text-white">{anim.pulseSpeedSec.toFixed(1)} с</span>
              </div>
              <input
                type="range"
                min={8}
                max={50}
                step={1}
                disabled={anim.pulseMode === 'off'}
                value={Math.round(anim.pulseSpeedSec * 10)}
                onChange={(e) =>
                  void patchAnimations({ pulseSpeedSec: Number(e.target.value) / 10 })
                }
                className="w-full cursor-pointer disabled:opacity-35"
              />
            </div>

            <div>
              <div className="flex justify-between text-[11px] text-slate-400 mb-1">
                <span>Интенсивность и размах</span>
                <span className="font-mono text-white">{anim.pulseIntensity}%</span>
              </div>
              <input
                type="range"
                min={20}
                max={100}
                step={5}
                disabled={anim.pulseMode === 'off'}
                value={anim.pulseIntensity}
                onChange={(e) => void patchAnimations({ pulseIntensity: Number(e.target.value) })}
                className="w-full cursor-pointer disabled:opacity-35"
              />
            </div>

            <div className="flex items-center justify-between text-xs text-slate-300 pt-1 border-t border-white/8">
              <span>Пульсация в режиме ожидания (OFF)</span>
              <TogglePill
                checked={anim.pulseWhenDisconnected}
                disabled={anim.pulseMode === 'off'}
                onChange={(v) => void patchAnimations({ pulseWhenDisconnected: v })}
              />
            </div>

            <div className="flex items-center justify-between text-xs text-slate-300">
              <span>Неоновое свечение кнопки</span>
              <TogglePill
                checked={theme.connectButton.neonGlow}
                onChange={(v) => void patchConfig({ theme: { connectButton: { neonGlow: v } } })}
              />
            </div>
          </div>

          {/* Tab Transitions & Micro-Interactions */}
          <div className="p-3 rounded-xl bg-black/30 border border-white/8 space-y-2.5">
            <div className="text-xs font-semibold text-white">🎞 Переходы вкладок и отклик</div>

            <SlidingSegmentedControl
              options={TAB_TRANSITION_OPTIONS}
              value={anim.tabTransition}
              onChange={(mode) => void patchAnimations({ tabTransition: mode })}
            />

            <div>
              <div className="flex justify-between text-[11px] text-slate-400 mb-1">
                <span>Длительность перехода</span>
                <span className="font-mono text-white">{anim.tabDurationMs} мс</span>
              </div>
              <input
                type="range"
                min={120}
                max={480}
                step={20}
                disabled={anim.tabTransition === 'none'}
                value={anim.tabDurationMs}
                onChange={(e) => void patchAnimations({ tabDurationMs: Number(e.target.value) })}
                className="w-full cursor-pointer disabled:opacity-35"
              />
            </div>

            <div>
              <div className="flex justify-between text-[11px] text-slate-400 mb-1">
                <span>Темп анимаций (меньше = быстрее)</span>
                <span className="font-mono text-white">{anim.speedMultiplier.toFixed(2)}×</span>
              </div>
              <input
                type="range"
                min={50}
                max={180}
                step={5}
                value={Math.round(anim.speedMultiplier * 100)}
                onChange={(e) =>
                  void patchAnimations({ speedMultiplier: Number(e.target.value) / 100 })
                }
                className="w-full cursor-pointer"
              />
            </div>

            <div className="flex items-center justify-between text-xs text-slate-300 pt-1 border-t border-white/8">
              <span>Микро-отклик кнопок при клике</span>
              <TogglePill
                checked={anim.microInteractions}
                onChange={(v) => void patchAnimations({ microInteractions: v })}
              />
            </div>

            <div className="flex items-center justify-between text-xs text-slate-300">
              <span>Фоновые неоновые сферы</span>
              <TogglePill
                checked={anim.ambientOrbs}
                onChange={(v) => void patchAnimations({ ambientOrbs: v })}
              />
            </div>
          </div>
        </div>
      </GlassCard>

      {/* 2.75. Dedicated Cursor Effects Board */}
      <GlassCard className="p-4 space-y-4 border-[rgba(var(--acc-rgb),0.22)]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-semibold text-white flex items-center gap-1.5">
              <MousePointer2 className="w-4 h-4 accent-text" /> Эффекты курсора
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Интерактивное поле частиц в стиле Antigravity, шлейфы, сетка и созвездия (0% CPU в покое)
            </p>
          </div>
          <div className="flex items-center gap-2 text-xs text-slate-300">
            <span>{cursorFx.enabled ? 'Включено' : 'Выключено'}</span>
            <TogglePill
              checked={cursorFx.enabled}
              onChange={(v) => void patchCursorEffects({ enabled: v })}
            />
          </div>
        </div>

        {/* 8 Cursor Effect Mode Cards */}
        <div
          className={`grid grid-cols-2 sm:grid-cols-4 gap-2 transition-opacity ${
            cursorFx.enabled ? '' : 'opacity-45 pointer-events-none'
          }`}
        >
          {CURSOR_EFFECT_CARDS.map((card) => {
            const active = cursorFx.enabled && cursorFx.effect === card.id
            return (
              <button
                key={card.id}
                type="button"
                onClick={() => void patchCursorEffects({ effect: card.id })}
                className={`px-3 py-2.5 rounded-xl border text-left cursor-pointer transition ${
                  active
                    ? 'border-[rgba(var(--acc-rgb),0.75)] bg-[rgba(var(--acc-rgb),0.18)] accent-glow'
                    : 'border-white/10 bg-black/30 hover:border-white/25'
                }`}
              >
                <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                  <span className={active ? 'accent-text' : 'text-slate-400'}>{card.icon}</span>
                  <span className="truncate">{card.label}</span>
                </div>
                <div className="text-[10px] text-slate-400 mt-0.5 truncate">{card.desc}</div>
              </button>
            )
          })}
        </div>

        {/* Color Mode & Render Layer Controls */}
        <div
          className={`grid grid-cols-1 sm:grid-cols-2 gap-3 transition-opacity ${
            cursorFx.enabled ? '' : 'opacity-45 pointer-events-none'
          }`}
        >
          <div className="p-3 rounded-xl bg-black/30 border border-white/8 space-y-2">
            <div className="text-[11px] font-semibold text-white">🎨 Палитра цвета</div>
            <SlidingSegmentedControl
              options={CURSOR_COLOR_OPTIONS}
              value={cursorFx.colorMode}
              onChange={(mode) => void patchCursorEffects({ colorMode: mode })}
            />
          </div>

          <div className="p-3 rounded-xl bg-black/30 border border-white/8 space-y-2">
            <div className="text-[11px] font-semibold text-white">🧩 Слой отображения</div>
            <SlidingSegmentedControl
              options={CURSOR_LAYER_OPTIONS}
              value={cursorFx.layer}
              onChange={(layer) => void patchCursorEffects({ layer })}
            />
          </div>
        </div>

        {/* 4 Fine-Tuning Sliders + Click Burst Toggle */}
        <div
          className={`p-3 rounded-xl bg-black/30 border border-white/8 space-y-3 transition-opacity ${
            cursorFx.enabled ? '' : 'opacity-45 pointer-events-none'
          }`}
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2.5">
            <div>
              <div className="flex justify-between text-[11px] text-slate-400 mb-1">
                <span>Сила и плотность</span>
                <span className="font-mono text-white">{cursorFx.intensity}%</span>
              </div>
              <input
                type="range"
                min={20}
                max={100}
                step={5}
                value={cursorFx.intensity}
                onChange={(e) => void patchCursorEffects({ intensity: Number(e.target.value) })}
                className="w-full cursor-pointer"
              />
            </div>

            <div>
              <div className="flex justify-between text-[11px] text-slate-400 mb-1">
                <span>Радиус (Ренжа)</span>
                <span className="font-mono text-white">{cursorFx.radius} px</span>
              </div>
              <input
                type="range"
                min={80}
                max={360}
                step={10}
                value={cursorFx.radius}
                onChange={(e) => void patchCursorEffects({ radius: Number(e.target.value) })}
                className="w-full cursor-pointer"
              />
            </div>

            <div>
              <div className="flex justify-between text-[11px] text-slate-400 mb-1">
                <span>Скорость и отклик</span>
                <span className="font-mono text-white">{cursorFx.speed.toFixed(1)}×</span>
              </div>
              <input
                type="range"
                min={3}
                max={25}
                step={1}
                value={Math.round(cursorFx.speed * 10)}
                onChange={(e) => void patchCursorEffects({ speed: Number(e.target.value) / 10 })}
                className="w-full cursor-pointer"
              />
            </div>

            <div>
              <div className="flex justify-between text-[11px] text-slate-400 mb-1">
                <span>Размер элементов</span>
                <span className="font-mono text-white">{cursorFx.size.toFixed(1)}×</span>
              </div>
              <input
                type="range"
                min={5}
                max={20}
                step={1}
                value={Math.round(cursorFx.size * 10)}
                onChange={(e) => void patchCursorEffects({ size: Number(e.target.value) / 10 })}
                className="w-full cursor-pointer"
              />
            </div>
          </div>

          <div className="flex items-center justify-between text-xs text-slate-300 pt-2 border-t border-white/8">
            <span>Импульс / вспышка при клике мыши</span>
            <TogglePill
              checked={cursorFx.clickBurst}
              onChange={(v) => void patchCursorEffects({ clickBurst: v })}
            />
          </div>
        </div>
      </GlassCard>

      {/* 2.8. Dedicated Global Hotkeys Board */}
      <GlassCard className="p-4 space-y-3 border-[rgba(var(--acc-rgb),0.22)]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-semibold text-white flex items-center gap-1.5">
              <Keyboard className="w-4 h-4 accent-text" /> Хоткеи (Горячие клавиши)
            </div>
            <div className="text-xs text-slate-400 mt-0.5">
              Управление VPN, смена серверов, режимов маршрутизации и Zapret прямо поверх игр и браузера
            </div>
          </div>
          <div className="flex items-center gap-2.5">
            <TogglePill
              checked={hotkeys.enabled}
              onChange={(v) => void patchConfig({ hotkeys: { enabled: v } })}
            />
            <button
              type="button"
              onClick={() => setHotkeysModalOpen(true)}
              className="px-3.5 py-1.5 rounded-xl text-xs font-semibold text-slate-950 accent-bg accent-glow cursor-pointer flex items-center gap-1.5"
            >
              <Keyboard className="w-3.5 h-3.5" /> Настроить хоткеи
            </button>
          </div>
        </div>

        <div
          className={`flex flex-wrap gap-1.5 transition-opacity ${
            hotkeys.enabled ? 'opacity-100' : 'opacity-45'
          }`}
        >
          {(
            [
              ['VPN', hotkeys.bindings.toggleConnect],
              ['Сервер →', hotkeys.bindings.nextServer],
              ['Режим', hotkeys.bindings.cycleRoutingMode],
              ['Окно', hotkeys.bindings.toggleWindow],
              ['Zapret', hotkeys.bindings.toggleZapret]
            ] as const
          ).map(([label, accel]) => (
            <button
              key={label}
              type="button"
              onClick={() => setHotkeysModalOpen(true)}
              className="px-2.5 py-1 rounded-lg bg-black/35 hover:bg-white/10 border border-white/10 text-[11px] text-slate-300 flex items-center gap-1.5 cursor-pointer transition"
            >
              <span className="text-slate-400">{label}:</span>
              <span className="font-mono font-semibold text-white">
                {formatAcceleratorLabel(accel)}
              </span>
            </button>
          ))}
        </div>
      </GlassCard>

      {/* 3. Boards, Light Effects & System */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <GlassCard className="p-4 space-y-3">
          <div className="text-xs font-semibold text-white">🎨 Цвета и Борды</div>

          <div className="flex items-center justify-between text-xs text-slate-200">
            <div>
              <div className="font-medium text-white">Скрыть борды (Чистый режим)</div>
              <div className="text-[11px] text-slate-400">Парящий текст и графики прямо поверх обоев</div>
            </div>
            <TogglePill
              checked={theme.surface.cleanMode}
              onChange={(v) => void patchConfig({ theme: { surface: { cleanMode: v } } })}
            />
          </div>

          <div>
            <div className="flex justify-between text-xs text-slate-400 mb-1">
              <span>Прозрачность подложек карточек</span>
              <span className="font-mono text-white">{theme.surface.cardOpacity}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={95}
              disabled={theme.surface.cleanMode}
              value={theme.surface.cardOpacity}
              onChange={(e) =>
                void patchConfig({ theme: { surface: { cardOpacity: Number(e.target.value) } } })
              }
              className="w-full cursor-pointer disabled:opacity-35"
            />
          </div>

          <div className="pt-1">
            <div className="text-xs text-slate-400 mb-2">Ручной цветовой акцент</div>
            <div className="flex flex-wrap items-center gap-2">
              {ACCENT_PRESETS.map((c) => (
                <button
                  key={c.hex}
                  type="button"
                  title={c.name}
                  onClick={() =>
                    void patchConfig({
                      theme: { ambilight: { enabled: false, manualAccentHex: c.hex } }
                    })
                  }
                  className="w-6 h-6 rounded-full cursor-pointer ring-2 ring-white/25 hover:scale-110 transition"
                  style={{ background: c.hex }}
                />
              ))}
              <input
                type="color"
                value={theme.ambilight.manualAccentHex}
                onChange={(e) =>
                  void patchConfig({
                    theme: { ambilight: { enabled: false, manualAccentHex: e.target.value } }
                  })
                }
                className="w-7 h-7 bg-transparent border-0 cursor-pointer"
                title="Свой цвет"
              />
            </div>
          </div>
        </GlassCard>

        <GlassCard className="p-4 space-y-3">
          <div className="text-xs font-semibold text-white">⚡ Эффекты и Производительность</div>

          <div className="flex items-center justify-between gap-3 p-2.5 rounded-xl bg-emerald-500/8 border border-emerald-400/25 text-xs">
            <div className="min-w-0">
              <div className="font-semibold text-white flex items-center gap-1.5">
                <Zap className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span>Лёгкий режим (для слабых ПК)</span>
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5 leading-snug">
                Отключает размытие стекла, свечение, фоновые орбы и эффекты курсора — максимум FPS на слабых GPU
              </div>
            </div>
            <div className="shrink-0">
              <TogglePill checked={isLowPowerMode} onChange={(v) => void toggleLowPowerMode(v)} />
            </div>
          </div>

          <div className="flex items-center justify-between text-xs text-slate-200">
            <span>Лайт-эффекты (Neon Glow)</span>
            <TogglePill
              checked={theme.surface.lightEffects}
              onChange={(v) => void patchConfig({ theme: { surface: { lightEffects: v } } })}
            />
          </div>

          <div>
            <div className="flex justify-between text-xs text-slate-400 mb-1">
              <span>Сила свечения</span>
              <span className="font-mono text-white">{theme.surface.glowStrength}%</span>
            </div>
            <input
              type="range"
              min={10}
              max={100}
              value={theme.surface.glowStrength}
              onChange={(e) =>
                void patchConfig({ theme: { surface: { glowStrength: Number(e.target.value) } } })
              }
              className="w-full cursor-pointer"
            />
          </div>

          <div className="flex items-center justify-between text-xs text-slate-200">
            <span>Стекло (Glass Blur)</span>
            <TogglePill
              checked={theme.surface.glassBlur}
              onChange={(v) => void patchConfig({ theme: { surface: { glassBlur: v } } })}
            />
          </div>

          <div className="flex items-center justify-between text-xs text-slate-200 pt-1 border-t border-white/10">
            <span>Автозапуск с Windows (в трей)</span>
            <TogglePill
              checked={config.autoStartMinimized}
              onChange={(v) =>
                void window.wdsk.config
                  .setAutoStart(v)
                  .then(() => patchConfig({ autoStartMinimized: v }))
              }
            />
          </div>

          <div className="flex items-center justify-between text-xs text-slate-200">
            <span>Автоподключение VPN при старте</span>
            <TogglePill
              checked={Boolean(config.autoConnectOnLaunch)}
              onChange={(v) => void patchConfig({ autoConnectOnLaunch: v })}
            />
          </div>

          <div
            aria-hidden={!config.autoConnectOnLaunch}
            inert={!config.autoConnectOnLaunch ? true : undefined}
            className={`grid transition-[grid-template-rows,opacity] duration-250 ease-out ${
              config.autoConnectOnLaunch
                ? 'grid-rows-[1fr] opacity-100'
                : 'grid-rows-[0fr] opacity-0 pointer-events-none'
            }`}
          >
            <div className="overflow-hidden">
              <div className="flex items-center justify-between gap-2 pl-3 pr-2 py-2 rounded-lg bg-white/[0.03] border border-white/8 text-[11.5px] text-slate-300">
                <div className="min-w-0">
                  <div className="text-white/95 font-medium">HUD-плашка при автоподключении</div>
                  <div className="text-[10.5px] text-slate-400">
                    Показывает уведомление поверх экрана при автоматическом запуске VPN
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {config.gameHud?.showOnAutoConnect !== false && (
                    <button
                      type="button"
                      onClick={() => void window.wdsk.hud.test('auto-connect')}
                      className="px-2 py-0.5 rounded-md text-[10.5px] bg-white/8 hover:bg-white/14 border border-white/12 text-white cursor-pointer transition"
                    >
                      Тест
                    </button>
                  )}
                  <TogglePill
                    checked={config.gameHud?.showOnAutoConnect !== false}
                    onChange={(v) => void patchConfig({ gameHud: { showOnAutoConnect: v } })}
                  />
                </div>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between text-xs text-slate-200">
            <span>Кнопка [×] сворачивает в трей</span>
            <TogglePill
              checked={config.minimizeToTrayOnClose !== false}
              onChange={(v) => void patchConfig({ minimizeToTrayOnClose: v })}
            />
          </div>

          <div className="flex items-center justify-between text-xs text-slate-200">
            <div>
              <div>Авто-восстановление и авто-фэйловер</div>
              <div className="text-[10.5px] text-slate-400">
                Переподнимает VPN после сна и перескакивает на живой сервер при падении
              </div>
            </div>
            <TogglePill
              checked={config.network.autoFailoverEnabled !== false}
              onChange={(v) => void patchConfig({ network: { autoFailoverEnabled: v } })}
            />
          </div>

          <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/10 text-xs text-slate-200">
            <div className="min-w-0">
              <div className="font-medium text-white">Обновления клиента</div>
              <div className="text-[10.5px] text-slate-400 truncate">
                {updateState?.phase === 'checking'
                  ? 'Проверяю GitHub Releases...'
                  : updateState?.latest
                    ? `Доступна новая версия ${updateState.latest.displayVersion}`
                    : updateState?.phase === 'up-to-date'
                      ? `Установлена последняя версия (${updateState.currentVersion})`
                      : updateState?.phase === 'error' && updateState.error
                        ? updateState.error
                        : `Текущая версия: ${updateState?.currentVersion ?? formatDisplayVersion(__APP_VERSION__)}`}
              </div>
            </div>
            {updateState?.latest ? (
              <button
                type="button"
                onClick={() => setUpdateModalOpen(true)}
                className="shrink-0 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-[rgba(var(--acc-rgb),0.22)] hover:bg-[rgba(var(--acc-rgb),0.32)] border border-[rgba(var(--acc-rgb),0.55)] text-white cursor-pointer flex items-center gap-1 transition"
              >
                <ArrowUpCircle className="w-3.5 h-3.5 accent-text" />
                <span>Обновить</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={updateState?.phase === 'checking'}
                onClick={async () => {
                  const st = await checkForUpdates(true)
                  if (st.phase === 'available' && st.latest) {
                    setUpdateModalOpen(true)
                  } else if (st.phase === 'up-to-date') {
                    showNotice(
                      'Обновлений нет',
                      `У вас уже установлена последняя версия ${st.currentVersion}.`,
                      'info'
                    )
                  }
                }}
                className="shrink-0 px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-white/8 hover:bg-white/15 border border-white/12 text-white disabled:opacity-50 cursor-pointer flex items-center gap-1.5 transition"
              >
                {updateState?.phase === 'checking' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5" />
                )}
                <span>Проверить</span>
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2 pt-1">
            <button
              type="button"
              onClick={async () => {
                const file = await window.wdsk.config.exportTheme()
                if (file) {
                  showNotice(
                    'Тема экспортирована (без ключей)',
                    'Файл содержит только цвета, анимации и раскладку — подписок и серверов в нём нет.',
                    'info'
                  )
                }
              }}
              className="py-1.5 rounded-lg text-xs bg-[rgba(var(--acc-rgb),0.16)] hover:bg-[rgba(var(--acc-rgb),0.26)] border border-[rgba(var(--acc-rgb),0.4)] text-white font-medium cursor-pointer flex items-center justify-center gap-1"
            >
              <Palette className="w-3.5 h-3.5 accent-text" /> Экспорт темы
            </button>
            <button
              type="button"
              onClick={async () => {
                try {
                  const imported = await window.wdsk.config.importTheme()
                  if (imported) {
                    showNotice('Тема применена', 'Оформление и раскладка успешно загружены.', 'info')
                  }
                } catch (err) {
                  showNotice(
                    'Ошибка импорта темы',
                    err instanceof Error ? err.message : String(err),
                    'warning'
                  )
                }
              }}
              className="py-1.5 rounded-lg text-xs bg-white/8 hover:bg-white/14 border border-white/12 text-white cursor-pointer flex items-center justify-center gap-1"
            >
              <Upload className="w-3.5 h-3.5" /> Импорт темы
            </button>
            <button
              type="button"
              onClick={() => void window.wdsk.config.exportToFile()}
              className="py-1.5 rounded-lg text-xs bg-white/8 hover:bg-white/14 border border-white/12 text-white cursor-pointer flex items-center justify-center gap-1"
            >
              <Download className="w-3.5 h-3.5" /> Экспорт JSON
            </button>
            <button
              type="button"
              onClick={async () => {
                const imported = await window.wdsk.config.importFromFile()
                if (imported) await patchConfig(imported)
              }}
              className="py-1.5 rounded-lg text-xs bg-white/8 hover:bg-white/14 border border-white/12 text-white cursor-pointer flex items-center justify-center gap-1"
            >
              <Upload className="w-3.5 h-3.5" /> Импорт JSON
            </button>
            <button
              type="button"
              onClick={() => void window.wdsk.config.openDataDir()}
              className="py-1.5 rounded-lg text-xs bg-white/8 hover:bg-white/14 border border-white/12 text-slate-200 cursor-pointer flex items-center justify-center gap-1"
            >
              <FolderOpen className="w-3.5 h-3.5" /> Папка данных
            </button>
            <button
              type="button"
              onClick={() => void window.wdsk.diagnostics.openLogs()}
              title="Откроет папку с app.log и singbox-last.log"
              className="py-1.5 rounded-lg text-xs bg-white/8 hover:bg-white/14 border border-white/12 text-slate-200 cursor-pointer flex items-center justify-center gap-1"
            >
              <FileText className="w-3.5 h-3.5 accent-text" /> Открыть логи
            </button>
            <button
              type="button"
              onClick={() => setOnboardingOpen(true)}
              className="col-span-2 py-1.5 rounded-lg text-xs bg-white/8 hover:bg-white/14 border border-white/12 text-slate-200 cursor-pointer flex items-center justify-center gap-1"
            >
              <Wand2 className="w-3.5 h-3.5 accent-text" /> Мастер настройки
            </button>
            <button
              type="button"
              onClick={() => void handleResetAppearance()}
              title="Сбросит обои, цвета, анимации и масштаб, не трогая подписки и серверы"
              className="col-span-2 py-1.5 rounded-lg text-xs bg-rose-500/12 hover:bg-rose-500/22 border border-rose-400/25 text-rose-200 cursor-pointer flex items-center justify-center gap-1"
            >
              <RotateCcw className="w-3.5 h-3.5" /> Сбросить оформление и анимации
            </button>
          </div>
        </GlassCard>
      </div>

      {/* 4. Collapsible Advanced Network & Core Settings */}
      <GlassCard className="p-4">
        <button
          type="button"
          onClick={() => setAdvancedNetOpen((v) => !v)}
          className="w-full flex items-center justify-between text-xs font-semibold text-white cursor-pointer"
        >
          <span className="flex items-center gap-1.5">
            <SlidersHorizontal className="w-3.5 h-3.5 accent-text" /> Сеть и Ядро (Продвинутые)
          </span>
          <ChevronDown
            className={`w-4 h-4 text-slate-400 transition-transform duration-200 ${
              advancedNetOpen ? 'rotate-180' : ''
            }`}
          />
        </button>

        <div
          className={`grid transition-[grid-template-rows,opacity] duration-300 ease-out ${
            advancedNetOpen
              ? 'grid-rows-[1fr] opacity-100'
              : 'grid-rows-[0fr] opacity-0 pointer-events-none'
          }`}
        >
          <div className="overflow-hidden">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-3 mt-3 border-t border-white/10">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Mixed порт (HTTP/SOCKS)</label>
                <input
                  type="number"
                  min={1024}
                  max={65535}
                  value={config.network.mixedPort}
                  onChange={(e) => {
                    const v = Number(e.target.value)
                    if (v >= 1024 && v <= 65535) {
                      void patchConfig({ network: { mixedPort: v } })
                    }
                  }}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-black/45 border border-white/12 text-xs font-mono text-white focus:outline-none focus:border-[var(--acc)]"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Clash API порт</label>
                <input
                  type="number"
                  min={1024}
                  max={65535}
                  value={config.network.clashApiPort}
                  onChange={(e) => {
                    const v = Number(e.target.value)
                    if (v >= 1024 && v <= 65535) {
                      void patchConfig({ network: { clashApiPort: v } })
                    }
                  }}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-black/45 border border-white/12 text-xs font-mono text-white focus:outline-none focus:border-[var(--acc)]"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">TUN стек (Rocket League)</label>
                <select
                  value={config.network.tunStack}
                  onChange={(e) =>
                    void patchConfig({
                      network: { tunStack: e.target.value as 'mixed' | 'gvisor' | 'system' }
                    })
                  }
                  className="w-full px-2.5 py-1.5 rounded-lg bg-black/70 border border-white/12 text-xs text-white focus:outline-none focus:border-[var(--acc)]"
                >
                  <option value="mixed">mixed</option>
                  <option value="gvisor">gvisor</option>
                  <option value="system">system</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">TUN MTU</label>
                <input
                  type="number"
                  min={1200}
                  max={9000}
                  value={config.network.tunMtu}
                  onChange={(e) => {
                    const v = Number(e.target.value)
                    if (v >= 1200 && v <= 9000) {
                      void patchConfig({ network: { tunMtu: v } })
                    }
                  }}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-black/45 border border-white/12 text-xs font-mono text-white focus:outline-none focus:border-[var(--acc)]"
                />
              </div>
            </div>
          </div>
        </div>
      </GlassCard>

      {hotkeysModalOpen && (
        <HotkeysModal
          hotkeys={hotkeys}
          onClose={() => setHotkeysModalOpen(false)}
          onSave={async (next) => {
            await patchConfig({ hotkeys: next })
          }}
          onResetDefaults={async () => {
            const res = await window.wdsk.hotkeys.resetDefaults()
            return res.config.hotkeys
          }}
        />
      )}
    </div>
  )
}
