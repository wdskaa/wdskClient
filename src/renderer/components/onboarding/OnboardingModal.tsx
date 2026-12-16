import React, { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Minus, Square, X } from 'lucide-react'
import {
  buildOnboardingCommitPatch,
  type OnboardingScreenId,
  type OnboardingStagedChanges
} from '../../../shared/onboardingLogic'
import type { StartupDiagnosticsReport } from '../../../shared/types/ipc'
import { useAppStore } from '../../store/useAppStore'
import appIconUrl from '../../assets/app-icon.png'
import {
  AskSetupStep,
  FarewellStep,
  OverviewStep,
  WelcomeHeroStep
} from './steps/WelcomeAndChoiceSteps'
import { CoreWizardStep, type WizardSubStep } from './steps/CoreWizardStep'
import { AnimationsStep, LayoutStep, WallpaperStep } from './steps/AppearanceSetupSteps'

interface Props {
  diagnostics: StartupDiagnosticsReport | null
  onRefreshDiagnostics: () => Promise<void>
  onComplete: (opts?: { goToDashboard?: boolean }) => Promise<void>
}

const PROGRESS_STAGES: Array<{ id: OnboardingScreenId; label: string }> = [
  { id: 'overview', label: 'Обзор' },
  { id: 'wizard', label: 'Настройка' },
  { id: 'layout', label: 'Раскладка' },
  { id: 'animations', label: 'Анимации' },
  { id: 'wallpaper', label: 'Обои' }
]

export const OnboardingModal: React.FC<Props> = ({
  diagnostics,
  onRefreshDiagnostics,
  onComplete
}) => {
  const config = useAppStore((s) => s.config)
  const patchConfig = useAppStore((s) => s.patchConfig)

  const [screen, setScreen] = useState<OnboardingScreenId>('welcome')
  const [dir, setDir] = useState<'forward' | 'back'>('forward')
  const [wizardSubStep, setWizardSubStep] = useState<WizardSubStep>(1)
  const [staged, setStaged] = useState<OnboardingStagedChanges>({})
  const [configuredPath, setConfiguredPath] = useState(false)
  const [exiting, setExiting] = useState(false)

  const overlayRef = useRef<HTMLDivElement | null>(null)
  const commitPromiseRef = useRef<Promise<void> | null>(null)
  const farewellEnteredRef = useRef(false)
  const finishTriggeredRef = useRef(false)
  const exitTimerRef = useRef<number | null>(null)

  useEffect(() => {
    overlayRef.current?.focus()
  }, [])

  const goTo = useCallback((next: OnboardingScreenId, nextDir: 'forward' | 'back' = 'forward') => {
    setDir(nextDir)
    setScreen(next)
  }, [])

  const finishAndClose = useCallback(
    (goToDashboard: boolean) => {
      if (finishTriggeredRef.current) return
      finishTriggeredRef.current = true
      setExiting(true)
      exitTimerRef.current = window.setTimeout(() => {
        void (async () => {
          try {
            if (commitPromiseRef.current) {
              await commitPromiseRef.current
            }
          } catch {
            // ensure overlay still closes cleanly even if a transient IPC error occurred
          }
          await onComplete({ goToDashboard })
        })()
      }, 300)
    },
    [onComplete]
  )

  useEffect(() => {
    return () => {
      if (exitTimerRef.current !== null) {
        window.clearTimeout(exitTimerRef.current)
      }
    }
  }, [])

  const enterFarewell = useCallback(
    (commitChanges: OnboardingStagedChanges | null, wasConfigured: boolean) => {
      if (farewellEnteredRef.current || finishTriggeredRef.current) return
      farewellEnteredRef.current = true
      setConfiguredPath(wasConfigured)
      goTo('farewell', 'forward')

      const latestCfg = useAppStore.getState().config
      const patch = commitChanges
        ? buildOnboardingCommitPatch(latestCfg, commitChanges)
        : latestCfg.onboardingCompleted
          ? null
          : { onboardingCompleted: true }

      if (patch) {
        commitPromiseRef.current = patchConfig(patch).catch(() => undefined)
      }
    },
    [goTo, patchConfig]
  )

  const handleDismissWithoutSaving = useCallback(() => {
    if (finishTriggeredRef.current) return
    if (screen === 'farewell') {
      finishAndClose(true)
      return
    }
    const latestCfg = useAppStore.getState().config
    if (!latestCfg.onboardingCompleted) {
      commitPromiseRef.current = patchConfig({ onboardingCompleted: true }).catch(() => undefined)
    }
    finishAndClose(false)
  }, [screen, finishAndClose, patchConfig])

  // Keyboard shortcuts (capture phase; ignore when typing in inputs or while exiting)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (finishTriggeredRef.current) return
      const target = e.target as HTMLElement | null
      const tag = target?.tagName
      const isEditing =
        tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable

      const isInteractiveTarget =
        isEditing || Boolean(target?.closest('button, a, [role="button"]'))

      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopImmediatePropagation()
        handleDismissWithoutSaving()
        return
      }

      if (e.key === 'Enter' && !isInteractiveTarget) {
        if (screen === 'welcome') {
          e.preventDefault()
          goTo('ask-setup', 'forward')
        } else if (screen === 'overview') {
          e.preventDefault()
          setWizardSubStep(1)
          goTo('wizard', 'forward')
        } else if (screen === 'layout') {
          e.preventDefault()
          goTo('animations', 'forward')
        } else if (screen === 'animations') {
          e.preventDefault()
          goTo('wallpaper', 'forward')
        } else if (screen === 'farewell') {
          e.preventDefault()
          finishAndClose(true)
        }
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [screen, goTo, handleDismissWithoutSaving, finishAndClose])

  const activeProgressIdx = PROGRESS_STAGES.findIndex((s) => s.id === screen)
  const animKey = `${screen}-${screen === 'wizard' ? wizardSubStep : 0}`
  const animClass = dir === 'forward' ? 'wdsk-ob-enter-forward' : 'wdsk-ob-enter-back'

  // Lock onboarding overlay to signature violet-blue brand palette regardless of active app theme behind
  const scopedBrandVars = {
    '--acc': '#7c5cff',
    '--acc-rgb': '124, 92, 255',
    '--glow-opacity': '0.68'
  } as React.CSSProperties

  return createPortal(
    <div
      ref={overlayRef}
      role="dialog"
      aria-modal="true"
      tabIndex={-1}
      style={scopedBrandVars}
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      className={`wdsk-ob-shell fixed inset-0 z-[9992] flex flex-col text-white select-none outline-none transition-[opacity,transform] duration-300 ease-out ${
        exiting ? 'opacity-0 scale-[1.015] pointer-events-none' : 'opacity-100 scale-100'
      }`}
    >
      {/* Frameless Draggable Titlebar with Progress Indicator & Native Window Controls */}
      <header className="drag-region h-11 px-4 flex items-center justify-between gap-3 border-b border-white/[0.06] bg-black/20 backdrop-blur-md shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          {screen !== 'welcome' && (
            <>
              <img
                src={appIconUrl}
                alt="wdskClient"
                className="w-6 h-6 rounded-lg shadow-[0_0_12px_rgba(124,92,255,0.5)]"
              />
              <span className="text-xs font-bold tracking-wide text-white/95">wdskClient</span>
            </>
          )}
        </div>

        {/* Stage Progress Pills (shown on configured path steps) */}
        {activeProgressIdx >= 0 && (
          <div className="no-drag hidden sm:flex items-center gap-1.5">
            {PROGRESS_STAGES.map((stage, idx) => {
              const isCurrent = idx === activeProgressIdx
              const isDone = idx < activeProgressIdx
              return (
                <div key={stage.id} className="flex items-center gap-1.5">
                  <div
                    className={`flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-medium transition-all duration-250 ${
                      isCurrent
                        ? 'bg-gradient-to-r from-[#7c5cff]/35 to-[#38bdf8]/25 border border-[#7c5cff]/65 text-white'
                        : isDone
                          ? 'text-indigo-200/90'
                          : 'text-slate-500'
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        isCurrent
                          ? 'bg-sky-300 shadow-[0_0_8px_#38bdf8]'
                          : isDone
                            ? 'bg-[#7c5cff]'
                            : 'bg-white/20'
                      }`}
                    />
                    <span>{stage.label}</span>
                  </div>
                </div>
              )
            })}
          </div>
        )}

        {/* Right Controls: Skip + Window Controls */}
        <div className="no-drag flex items-center gap-1.5">
          {screen !== 'welcome' && screen !== 'farewell' && (
            <button
              type="button"
              onClick={handleDismissWithoutSaving}
              className="px-2.5 py-1 rounded-lg text-[11px] text-slate-400 hover:text-white hover:bg-white/8 transition cursor-pointer mr-1"
            >
              Пропустить
            </button>
          )}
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

      {/* Main Centered Stage (my-auto prevents top clipping on 780x580 overflow) */}
      <div className="flex-1 overflow-y-auto px-5 py-6 flex flex-col">
        <div key={animKey} className={`w-full my-auto ${animClass}`}>
          {screen === 'welcome' && (
            <WelcomeHeroStep onStart={() => goTo('ask-setup', 'forward')} />
          )}

          {screen === 'ask-setup' && (
            <AskSetupStep
              onBack={() => goTo('welcome', 'back')}
              onChooseYes={() => goTo('overview', 'forward')}
              onChooseNo={() => enterFarewell(null, false)}
            />
          )}

          {screen === 'overview' && (
            <OverviewStep
              onBack={() => goTo('ask-setup', 'back')}
              onNext={() => {
                setWizardSubStep(1)
                goTo('wizard', 'forward')
              }}
            />
          )}

          {screen === 'wizard' && (
            <CoreWizardStep
              subStep={wizardSubStep}
              onSubStepChange={(next, nextDir) => {
                setDir(nextDir)
                setWizardSubStep(next)
              }}
              diagnostics={diagnostics}
              onRefreshDiagnostics={onRefreshDiagnostics}
              onBackToOverview={() => goTo('overview', 'back')}
              onNextToLayout={() => goTo('layout', 'forward')}
            />
          )}

          {screen === 'layout' && (
            <LayoutStep
              currentProfileId={config.layout.activeProfileId}
              selectedProfileId={staged.layoutProfileId}
              onSelect={(layoutProfileId) => setStaged((prev) => ({ ...prev, layoutProfileId }))}
              onBack={() => {
                setWizardSubStep(3)
                goTo('wizard', 'back')
              }}
              onNext={() => goTo('animations', 'forward')}
            />
          )}

          {screen === 'animations' && (
            <AnimationsStep
              currentPreset={config.theme.animations?.preset ?? 'dynamic'}
              selectedPreset={staged.animationPreset}
              onSelect={(animationPreset) => setStaged((prev) => ({ ...prev, animationPreset }))}
              onBack={() => goTo('layout', 'back')}
              onNext={() => goTo('wallpaper', 'forward')}
            />
          )}

          {screen === 'wallpaper' && (
            <WallpaperStep
              stagedWallpaper={staged.wallpaper}
              defaultAmbilight={true}
              onStageWallpaper={(wallpaper) => setStaged((prev) => ({ ...prev, wallpaper }))}
              onBack={() => goTo('animations', 'back')}
              onSkipToFarewell={() => {
                const { wallpaper: _discarded, ...rest } = staged
                enterFarewell(rest, true)
              }}
              onApplyToFarewell={() => enterFarewell(staged, true)}
            />
          )}

          {screen === 'farewell' && (
            <FarewellStep
              configured={configuredPath}
              onFinish={() => finishAndClose(true)}
            />
          )}
        </div>
      </div>
    </div>,
    document.body
  )
}
