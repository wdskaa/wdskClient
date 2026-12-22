import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  Home,
  Globe,
  Compass,
  Gauge,
  Puzzle,
  Settings,
  Minus,
  Square,
  X,
  Pencil,
  Eye,
  EyeOff,
  Lock,
  Check,
  ArrowUpCircle
} from 'lucide-react'
import { DEFAULT_ANIMATION_CONFIG } from '../shared/animationPresets'
import { CHANGELOG_RELEASES, formatDisplayVersion, shouldShowWhatsNew } from '../shared/changelog'
import type { EditableTabId } from '../shared/types/layout'
import { getActiveProfile, useAppStore, type NavTab } from './store/useAppStore'
import { useTelemetryStore } from './store/useTelemetryStore'
import { WallpaperLayer } from './components/layout/WallpaperLayer'
import { CursorEffectsLayer } from './components/layout/CursorEffectsLayer'
import { LayoutCanvas } from './components/layout/LayoutCanvas'
import { LayoutEditorToolbar } from './components/layout/LayoutEditorToolbar'
import { InspectorPopover } from './components/layout/InspectorPopover'
import { SidebarCustomSection } from './components/layout/SidebarCustomSection'
import { DiagnosticsBanner } from './components/layout/DiagnosticsBanner'
import { OnboardingModal } from './components/onboarding/OnboardingModal'
import { WhatsNewModal } from './components/modals/WhatsNewModal'
import { UpdateModal } from './components/modals/UpdateModal'
import { SaveConfigModal } from './components/modals/SaveConfigModal'
import { ServerSelectedToast } from './components/common/ServerSelectedToast'
import { JsonServerModal } from './components/servers/JsonServerModal'
import { SettingsPage } from './pages/SettingsPage'
import { getRectSnapshot } from './hooks/useClickOrInspect'
import appIconUrl from './assets/app-icon.png'

const NAV_ITEMS: Array<{ id: NavTab; label: string; icon: React.ReactNode }> = [
  { id: 'dashboard', label: 'Главная', icon: <Home className="w-4 h-4" /> },
  { id: 'servers', label: 'Серверы', icon: <Globe className="w-4 h-4" /> },
  { id: 'rules', label: 'Маршрутизация', icon: <Compass className="w-4 h-4" /> },
  { id: 'speed', label: 'Тест скорости', icon: <Gauge className="w-4 h-4" /> },
  { id: 'extras', label: 'Доп. функции', icon: <Puzzle className="w-4 h-4" /> },
  { id: 'settings', label: 'Настройки', icon: <Settings className="w-4 h-4" /> }
]

export const App: React.FC = () => {
  const ready = useAppStore((s) => s.ready)
  const init = useAppStore((s) => s.init)
  const activeTab = useAppStore((s) => s.activeTab)
  const setActiveTab = useAppStore((s) => s.setActiveTab)
  const config = useAppStore((s) => s.config)
  const coreStatus = useAppStore((s) => s.coreStatus)
  const layoutEditMode = useAppStore((s) => s.layoutEditMode)
  const exitLayoutEditMode = useAppStore((s) => s.exitLayoutEditMode)
  const cancelLayoutEditMode = useAppStore((s) => s.cancelLayoutEditMode)
  const inspectorTarget = useAppStore((s) => s.inspectorTarget)
  const openInspector = useAppStore((s) => s.openInspector)
  const closeInspector = useAppStore((s) => s.closeInspector)
  const updateSidebarLayout = useAppStore((s) => s.updateSidebarLayout)
  const globalJsonModalOpen = useAppStore((s) => s.globalJsonModalOpen)
  const closeGlobalJsonModal = useAppStore((s) => s.closeGlobalJsonModal)
  const saveConfigModalOpen = useAppStore((s) => s.saveConfigModalOpen)
  const closeSaveConfigModal = useAppStore((s) => s.closeSaveConfigModal)
  const upsertJsonServer = useAppStore((s) => s.upsertJsonServer)
  const diagnostics = useAppStore((s) => s.diagnostics)
  const refreshDiagnostics = useAppStore((s) => s.refreshDiagnostics)
  const onboardingOpen = useAppStore((s) => s.onboardingOpen)
  const setOnboardingOpen = useAppStore((s) => s.setOnboardingOpen)
  const updateState = useAppStore((s) => s.updateState)
  const updateModalOpen = useAppStore((s) => s.updateModalOpen)
  const setUpdateModalOpen = useAppStore((s) => s.setUpdateModalOpen)
  const showNotice = useAppStore((s) => s.showNotice)
  const patchConfig = useAppStore((s) => s.patchConfig)
  const pushTick = useTelemetryStore((s) => s.pushTick)
  const resetTelemetry = useTelemetryStore((s) => s.reset)

  const [renamingTab, setRenamingTab] = useState<EditableTabId | null>(null)
  const [tabLabelDraft, setTabLabelDraft] = useState('')
  const [dragSidebarWidth, setDragSidebarWidth] = useState<number | null>(null)
  const [windowHidden, setWindowHidden] = useState<boolean>(
    () => document.hidden || new URLSearchParams(window.location.search).get('minimized') === '1'
  )
  const [windowFocused, setWindowFocused] = useState<boolean>(() => !document.hidden && document.hasFocus())
  const [whatsNewOpen, setWhatsNewOpen] = useState(false)
  const whatsNewAutoShownRef = useRef(false)
  const notifiedUpdateToastRef = useRef<string | null>(null)

  const displayVersion = formatDisplayVersion(
    typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.7.0'
  )
  const hasChangelogForCurrent = CHANGELOG_RELEASES.some((r) => r.version === displayVersion)
  const hasUnreadChangelog =
    ready &&
    hasChangelogForCurrent &&
    Boolean(config.onboardingCompleted) &&
    (config.lastSeenChangelogVersion
      ? formatDisplayVersion(config.lastSeenChangelogVersion) !== displayVersion
      : true)

  const showUpdatePill = Boolean(
    updateState?.latest &&
      (updateState.phase === 'available' ||
        updateState.phase === 'downloading' ||
        updateState.phase === 'verifying' ||
        updateState.phase === 'installing' ||
        updateState.phase === 'error')
  )

  // Sliding Pill Indicator state for sidebar navigation
  const navRef = useRef<HTMLElement | null>(null)
  const navItemRefs = useRef<Record<string, HTMLDivElement | null>>({})
  const [navPill, setNavPill] = useState<{ top: number; height: number } | null>(null)
  const [navPillReady, setNavPillReady] = useState(false)

  useEffect(() => {
    void init()
    const offTick = window.wdsk.onEvent('telemetry:tick', (t) => pushTick(t))
    const offVisibility = window.wdsk.onEvent('window:visibility', ({ hidden }) => {
      setWindowHidden(hidden)
    })
    const onVisChange = (): void => {
      setWindowHidden(document.hidden)
      setWindowFocused(!document.hidden && document.hasFocus())
    }
    const onFocus = (): void => setWindowFocused(true)
    const onBlur = (): void => setWindowFocused(false)
    document.addEventListener('visibilitychange', onVisChange)
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)
    return () => {
      offTick()
      offVisibility()
      document.removeEventListener('visibilitychange', onVisChange)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onBlur)
    }
  }, [init, pushTick])

  useEffect(() => {
    if (whatsNewAutoShownRef.current) return
    if (
      shouldShowWhatsNew({
        currentVersion: displayVersion,
        lastSeenVersion: config.lastSeenChangelogVersion,
        onboardingCompleted: config.onboardingCompleted,
        onboardingOpen,
        windowHidden,
        ready,
        hasChangelogForCurrent
      })
    ) {
      whatsNewAutoShownRef.current = true
      setWhatsNewOpen(true)
    }
  }, [
    displayVersion,
    config.lastSeenChangelogVersion,
    config.onboardingCompleted,
    onboardingOpen,
    windowHidden,
    ready,
    hasChangelogForCurrent
  ])

  const handleCloseWhatsNew = useCallback((): void => {
    setWhatsNewOpen(false)
    const rawSeen = useAppStore.getState().config.lastSeenChangelogVersion
    const seen = rawSeen ? formatDisplayVersion(rawSeen) : null
    if (seen !== displayVersion) {
      void patchConfig({ lastSeenChangelogVersion: displayVersion })
    }
  }, [displayVersion, patchConfig])

  useEffect(() => {
    if (coreStatus.state === 'disconnected') {
      resetTelemetry()
    }
  }, [coreStatus.state, resetTelemetry])

  // Show sleek in-app update toast once per discovered version when window is visible
  useEffect(() => {
    const latestVer = updateState?.latest?.displayVersion ?? null
    if (!latestVer) return
    if (updateModalOpen) {
      notifiedUpdateToastRef.current = latestVer
      return
    }
    if (!ready || windowHidden || onboardingOpen || whatsNewOpen) return
    if (updateState?.phase !== 'available') return
    if (notifiedUpdateToastRef.current === latestVer) return

    notifiedUpdateToastRef.current = latestVer
    showNotice(
      `Доступно обновление ${latestVer}`,
      'Готово к тихой установке в 1 клик — все настройки сохранятся.',
      'update',
      {
        actionLabel: 'Обновить',
        onActionKind: 'open-update-modal',
        durationMs: 7500
      }
    )
  }, [
    ready,
    windowHidden,
    onboardingOpen,
    whatsNewOpen,
    updateModalOpen,
    updateState?.phase,
    updateState?.latest?.displayVersion,
    showNotice
  ])

  // Global Escape handler: 1) UpdateModal, 2) SaveConfigModal, 3) WhatsNew, 4) Inspector, 5) Layout Editor
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (updateModalOpen) {
        if (updateState?.phase !== 'verifying' && updateState?.phase !== 'installing') {
          e.preventDefault()
          setUpdateModalOpen(false)
        }
        return
      }
      if (saveConfigModalOpen) {
        e.preventDefault()
        closeSaveConfigModal()
        return
      }
      if (whatsNewOpen) {
        e.preventDefault()
        handleCloseWhatsNew()
        return
      }
      if (inspectorTarget) {
        e.preventDefault()
        closeInspector()
        return
      }
      if (layoutEditMode) {
        e.preventDefault()
        void cancelLayoutEditMode()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    updateModalOpen,
    updateState?.phase,
    setUpdateModalOpen,
    saveConfigModalOpen,
    closeSaveConfigModal,
    whatsNewOpen,
    handleCloseWhatsNew,
    inspectorTarget,
    closeInspector,
    layoutEditMode,
    cancelLayoutEditMode
  ])

  const profile = getActiveProfile(config)
  const sidebar = profile.sidebar
  const uiScale = config.uiScale ?? 1
  const effectiveSidebarWidth =
    dragSidebarWidth ??
    (sidebar.hasCustomWidth ? sidebar.width : Math.round(sidebar.width * uiScale))
  const isIconOnly = effectiveSidebarWidth <= 84

  const { surface } = config.theme
  const anim = config.theme.animations ?? DEFAULT_ANIMATION_CONFIG

  // Keep sidebar sliding pill aligned with active tab across tab switches, width drag & layoutEditMode
  useLayoutEffect(() => {
    const syncPill = (): void => {
      const el = navItemRefs.current[activeTab]
      if (!el) return
      setNavPill({ top: el.offsetTop, height: el.offsetHeight })
    }
    syncPill()
    const raf = window.requestAnimationFrame(() => setNavPillReady(true))
    const navEl = navRef.current
    if (!navEl) return () => window.cancelAnimationFrame(raf)
    const ro = new ResizeObserver(() => syncPill())
    ro.observe(navEl)
    return () => {
      window.cancelAnimationFrame(raf)
      ro.disconnect()
    }
  }, [activeTab, effectiveSidebarWidth, sidebar.hiddenTabs.length, layoutEditMode, renamingTab])

  // Sync animation & pulse CSS custom properties
  useEffect(() => {
    const root = document.documentElement.style
    const k = Math.max(0.2, Math.min(1, anim.pulseIntensity / 100))
    root.setProperty('--anim-speed', String(anim.speedMultiplier))
    root.setProperty('--tab-duration', `${anim.tabDurationMs}ms`)
    root.setProperty('--pulse-duration', `${anim.pulseSpeedSec}s`)
    root.setProperty('--pulse-scale', (1 + k * 0.28).toFixed(3))
    root.setProperty('--pulse-breathe', (1 + k * 0.1).toFixed(3))
    root.setProperty('--pulse-opacity', (0.28 + k * 0.68).toFixed(3))
    root.setProperty('--pulse-glow-px', `${Math.round(8 + k * 24)}px`)
  }, [anim])

  const shellClasses = [
    'relative w-full h-screen flex flex-col overflow-hidden',
    surface.lightEffects ? 'glow-on' : 'no-glow',
    anim.enabled ? '' : 'no-anim',
    anim.enabled && anim.microInteractions ? 'micro-anim-on' : '',
    anim.enabled && anim.ambientOrbs ? '' : 'orbs-off',
    surface.cleanMode ? 'clean-mode' : '',
    surface.glassBlur ? 'glass-blur-on' : 'glass-blur-off',
    windowHidden || !windowFocused ? 'window-unfocused' : ''
  ].join(' ')

  const handleSidebarResizeStart = (e: React.PointerEvent): void => {
    e.preventDefault()
    const startX = e.clientX
    const startW = effectiveSidebarWidth
    let latestW = startW

    const onMove = (ev: PointerEvent): void => {
      latestW = Math.max(64, Math.min(280, Math.round(startW + (ev.clientX - startX))))
      setDragSidebarWidth(latestW)
    }
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      setDragSidebarWidth(null)
      void updateSidebarLayout({
        width: latestW,
        hasCustomWidth: true,
        iconOnly: latestW <= 84
      })
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const toggleTabHidden = (id: EditableTabId): void => {
    const cur = sidebar.hiddenTabs ?? []
    const hidden = cur.includes(id)
    const next = hidden ? cur.filter((t) => t !== id) : [...cur, id]
    void updateSidebarLayout({ hiddenTabs: next })
  }

  const commitTabRename = (id: EditableTabId): void => {
    const trimmed = tabLabelDraft.trim()
    const nextLabels = { ...sidebar.tabLabels }
    if (trimmed) nextLabels[id] = trimmed
    else delete nextLabels[id]
    void updateSidebarLayout({ tabLabels: nextLabels })
    setRenamingTab(null)
  }

  return (
    <div className={shellClasses}>
      <WallpaperLayer />
      <CursorEffectsLayer />

      {/* Frameless Custom Titlebar */}
      <header
        data-tauri-drag-region
        className="wdsk-shell-chrome relative z-20 drag-region flex items-center justify-between gap-3 px-4 py-2.5 border-b border-white/10 bg-black/35 backdrop-blur-md shrink-0"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <img
            src={appIconUrl}
            alt="wdskClient"
            className="w-7 h-7 rounded-lg accent-glow shrink-0 select-none"
          />
          <span className="font-bold tracking-wide text-sm text-white">wdskClient</span>
          <button
            type="button"
            onClick={() => setWhatsNewOpen(true)}
            title={`Что нового в ${displayVersion}`}
            className="no-drag relative inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-white/90 border border-white/15 hover:border-[rgba(var(--acc-rgb),0.55)] cursor-pointer transition"
          >
            <span>{displayVersion}</span>
            {hasUnreadChangelog && (
              <span
                className="w-1.5 h-1.5 rounded-full"
                style={{
                  backgroundColor: 'var(--acc)',
                  boxShadow: '0 0 8px rgba(var(--acc-rgb), 0.9)'
                }}
              />
            )}
          </button>
          {showUpdatePill && updateState?.latest && (
            <button
              type="button"
              onClick={() => setUpdateModalOpen(true)}
              title={`Доступно обновление ${updateState.latest.displayVersion}`}
              className="no-drag wdsk-update-pill-pulse inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-0.5 rounded-full text-white border cursor-pointer transition hover:brightness-110 active:scale-[0.97]"
              style={{
                background:
                  'linear-gradient(135deg, rgba(var(--acc-rgb), 0.32) 0%, rgba(var(--acc-rgb), 0.16) 100%)',
                borderColor: 'rgba(var(--acc-rgb), 0.65)'
              }}
            >
              <ArrowUpCircle className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--acc)' }} />
              <span>
                {updateState.phase === 'downloading' && updateState.progress
                  ? `${updateState.progress.percent}%`
                  : updateState.phase === 'verifying' || updateState.phase === 'installing'
                    ? 'Установка...'
                    : 'Update'}
              </span>
            </button>
          )}
        </div>

        {/* Window Controls */}
        <div className="no-drag flex items-center gap-1">
          <button
            type="button"
            onClick={() => window.wdsk.window.minimize()}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
            title="Свернуть"
          >
            <Minus className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => window.wdsk.window.toggleMaximize()}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
            title="Развернуть"
          >
            <Square className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => window.wdsk.window.closeToTray()}
            className="p-1.5 rounded-lg text-slate-400 hover:text-rose-300 hover:bg-rose-500/20 cursor-pointer"
            title={config.minimizeToTrayOnClose === false ? 'Закрыть приложение' : 'Свернуть в трей'}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Startup Diagnostics Warning Banner (missing binaries / Defender / foreign WinDivert) */}
      <DiagnosticsBanner report={diagnostics} onRecheck={refreshDiagnostics} />

      {/* Main App Body */}
      <div className="relative z-10 flex-1 flex min-h-0 overflow-hidden">
        {/* Customizable Sidebar */}
        <aside
          style={{ width: effectiveSidebarWidth }}
          className="wdsk-shell-chrome relative shrink-0 p-2.5 border-r border-white/10 bg-black/25 backdrop-blur-md flex flex-col justify-between transition-[width] duration-75"
        >
          <nav ref={navRef} className="relative space-y-1">
            {/* Sliding Active Pill Indicator */}
            {navPill && (
              <div
                aria-hidden="true"
                style={{
                  transform: `translate3d(0, ${navPill.top}px, 0)`,
                  height: navPill.height
                }}
                className={`pointer-events-none absolute left-0 right-0 top-0 rounded-xl border border-[rgba(var(--acc-rgb),0.55)] bg-[rgba(var(--acc-rgb),0.18)] accent-glow ${
                  navPillReady && anim.enabled
                    ? 'transition-[transform,height] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)]'
                    : ''
                }`}
              />
            )}

            {NAV_ITEMS.map((item) => {
              const isSettings = item.id === 'settings'
              const isHidden =
                !isSettings && sidebar.hiddenTabs.includes(item.id as EditableTabId)
              if (isHidden && !layoutEditMode) return null

              const active = activeTab === item.id
              const displayLabel = !isSettings
                ? sidebar.tabLabels[item.id as EditableTabId] || item.label
                : item.label

              return (
                <div
                  key={item.id}
                  ref={(node) => {
                    navItemRefs.current[item.id] = node
                  }}
                  className={`relative z-10 flex items-center gap-1 rounded-xl border transition-colors duration-150 ${
                    isHidden ? 'opacity-45' : ''
                  } ${
                    active
                      ? 'text-white border-transparent'
                      : 'text-slate-400 hover:text-white hover:bg-white/6 border-transparent'
                  }`}
                >
                  {renamingTab === item.id && !isSettings ? (
                    <div className="flex items-center gap-1 px-2 py-2 w-full">
                      <input
                        autoFocus
                        value={tabLabelDraft}
                        onChange={(e) => setTabLabelDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') commitTabRename(item.id as EditableTabId)
                          if (e.key === 'Escape') setRenamingTab(null)
                        }}
                        className="w-full bg-black/60 border border-white/20 rounded px-1.5 py-0.5 text-xs text-white focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => commitTabRename(item.id as EditableTabId)}
                        className="text-emerald-400 cursor-pointer"
                      >
                        <Check className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      title={isSettings ? displayLabel : `${displayLabel} (двойной клик или ПКМ — настроить)`}
                      onClick={() => {
                        if (isSettings && layoutEditMode) {
                          exitLayoutEditMode()
                        }
                        setActiveTab(item.id)
                      }}
                      onDoubleClick={(e) => {
                        if (isSettings) return
                        e.stopPropagation()
                        openInspector({
                          kind: 'sidebar-tab',
                          tabId: item.id as EditableTabId,
                          anchor: getRectSnapshot(e.currentTarget)
                        })
                      }}
                      onContextMenu={(e) => {
                        if (isSettings) return
                        e.preventDefault()
                        e.stopPropagation()
                        openInspector({
                          kind: 'sidebar-tab',
                          tabId: item.id as EditableTabId,
                          anchor: getRectSnapshot(e.currentTarget)
                        })
                      }}
                      className={`flex-1 flex items-center ${
                        isIconOnly ? 'justify-center px-2' : 'gap-2.5 px-3'
                      } py-2.5 text-xs font-medium cursor-pointer min-w-0`}
                    >
                      <span className={active ? 'accent-text shrink-0' : 'shrink-0'}>{item.icon}</span>
                      {!isIconOnly && <span className="truncate">{displayLabel}</span>}
                    </button>
                  )}

                  {layoutEditMode && !isIconOnly && renamingTab !== item.id && (
                    <div className="flex items-center gap-0.5 pr-1.5 shrink-0">
                      {isSettings ? (
                        <span title="Настройки нельзя скрыть" className="p-1 text-slate-500">
                          <Lock className="w-3 h-3" />
                        </span>
                      ) : (
                        <>
                          <button
                            type="button"
                            title="Переименовать вкладку"
                            onClick={() => {
                              setTabLabelDraft(displayLabel)
                              setRenamingTab(item.id as EditableTabId)
                            }}
                            className="p-1 rounded text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
                          >
                            <Pencil className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            title={isHidden ? 'Показать вкладку' : 'Скрыть вкладку'}
                            onClick={() => toggleTabHidden(item.id as EditableTabId)}
                            className="p-1 rounded text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
                          >
                            {isHidden ? <EyeOff className="w-3 h-3 text-rose-400" /> : <Eye className="w-3 h-3" />}
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </nav>

          {/* User Custom Quick Buttons in Sidebar */}
          <SidebarCustomSection isIconOnly={isIconOnly} />

          {/* Bottom Dock: GitHub button (glides to bottom & shrinks to icon-only when sidebar collapses) + Status Card */}
          <div className="mt-2 shrink-0 flex flex-col">
            <button
              type="button"
              title="GitHub · wdskaa/wdskClient"
              onClick={() => void window.wdsk.updater.openRepoPage()}
              className={`w-full flex items-center rounded-xl bg-black/35 border border-white/12 backdrop-blur-md shadow-sm text-slate-200 hover:text-white hover:bg-black/50 hover:border-[rgba(var(--acc-rgb),0.45)] py-2.5 text-xs font-medium cursor-pointer transition-all duration-300 ease-out ${
                isIconOnly ? 'justify-center px-2' : 'justify-start px-3'
              }`}
            >
              <svg
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-hidden="true"
                className="w-4 h-4 shrink-0"
              >
                <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
              </svg>
              <span
                className={`truncate whitespace-nowrap overflow-hidden transition-all duration-300 ease-out ${
                  isIconOnly ? 'max-w-0 opacity-0 ml-0' : 'max-w-[120px] opacity-100 ml-2.5'
                }`}
              >
                GitHub
              </span>
            </button>

            <div
              aria-hidden={isIconOnly}
              className={`overflow-hidden transition-all duration-300 ease-out ${
                isIconOnly
                  ? 'max-h-0 opacity-0 mt-0 pointer-events-none'
                  : 'max-h-36 opacity-100 mt-2'
              }`}
            >
              <div className="p-3 rounded-xl bg-black/35 border border-white/10 space-y-1.5 text-[11px]">
                <div className="flex justify-between text-slate-400">
                  <span>Статус</span>
                  <span
                    className={
                      coreStatus.state === 'connected'
                        ? 'accent-text font-mono'
                        : coreStatus.state === 'error'
                          ? 'text-rose-400 font-mono'
                          : coreStatus.state === 'connecting' || coreStatus.state === 'reloading'
                            ? 'text-amber-300 font-mono'
                            : 'text-slate-400 font-mono'
                    }
                  >
                    {coreStatus.state === 'connected'
                      ? 'ONLINE'
                      : coreStatus.state === 'error'
                        ? 'ERROR'
                        : coreStatus.state === 'connecting' || coreStatus.state === 'reloading'
                          ? 'SYNC...'
                          : 'IDLE'}
                  </span>
                </div>
                <div className="flex justify-between text-slate-400">
                  <span>Guard</span>
                  <span className="text-emerald-400 font-mono">{config.network.guardMode}</span>
                </div>
                <div className="flex justify-between text-slate-400">
                  <span>RL TUN</span>
                  <span className={coreStatus.tunActive ? 'text-purple-300 font-mono' : 'text-slate-400 font-mono'}>
                    {coreStatus.tunActive ? 'ACTIVE' : 'AUTO'}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Sidebar Drag-Resize Handle in Edit Mode */}
          {layoutEditMode && (
            <div
              onPointerDown={handleSidebarResizeStart}
              title="Потяните, чтобы изменить ширину панели вкладок"
              className="absolute top-0 bottom-0 -right-1 w-2 cursor-ew-resize z-30 hover:bg-[rgba(var(--acc-rgb),0.55)] transition"
            />
          )}
        </aside>

        {/* Active Page Viewport */}
        <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
          {layoutEditMode && activeTab !== 'settings' && <LayoutEditorToolbar />}

          <main
            className={`flex-1 overflow-y-auto p-5 min-w-0 ${
              activeTab === 'settings' ? 'wdsk-scroll-mask' : ''
            }`}
          >
            <div
              key={activeTab}
              className={
                anim.enabled && anim.tabTransition !== 'none'
                  ? `wdsk-tab-enter-${anim.tabTransition}`
                  : undefined
              }
            >
              {activeTab === 'settings' ? (
                <div
                  className="max-w-4xl mx-auto"
                  style={uiScale !== 1 ? { zoom: uiScale } : undefined}
                >
                  <SettingsPage />
                </div>
              ) : (
                <LayoutCanvas tabId={activeTab} />
              )}
            </div>
          </main>
        </div>
      </div>

      {/* Floating Inspector Popover (double-click / right-click on any widget, server, or tab) */}
      <InspectorPopover />

      {/* Top Floating Server-Selected Notification Pill */}
      <ServerSelectedToast />

      {/* Global JSON Server Modal (triggered by exploded sub-json-btn) */}
      {globalJsonModalOpen && (
        <JsonServerModal
          editingServer={null}
          onClose={closeGlobalJsonModal}
          onSave={upsertJsonServer}
        />
      )}

      {/* Full-Window First-Run Welcome & Quick Setup Flow */}
      {onboardingOpen && (
        <OnboardingModal
          diagnostics={diagnostics}
          onRefreshDiagnostics={refreshDiagnostics}
          onComplete={async (opts) => {
            setOnboardingOpen(false)
            if (opts?.goToDashboard) {
              setActiveTab('dashboard')
            }
            if (!useAppStore.getState().config.onboardingCompleted) {
              await patchConfig({
                onboardingCompleted: true,
                lastSeenChangelogVersion: displayVersion
              })
            }
          }}
        />
      )}

      {/* Post-Update What's New Changelog Modal */}
      {whatsNewOpen && (
        <WhatsNewModal currentVersion={displayVersion} onClose={handleCloseWhatsNew} />
      )}

      {/* Built-in GitHub Releases Auto-Update Modal */}
      {updateModalOpen && updateState?.latest && (
        <UpdateModal state={updateState} onClose={() => setUpdateModalOpen(false)} />
      )}

      {/* Save Layout & Style Config Modal (opened from Settings or Layout Editor) */}
      {saveConfigModalOpen && <SaveConfigModal onClose={closeSaveConfigModal} />}
    </div>
  )
}
