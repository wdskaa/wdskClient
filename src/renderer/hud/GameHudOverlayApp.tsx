import React, { useEffect, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { CheckCircle2, Gamepad2, PowerOff, RotateCcw, ShieldCheck } from 'lucide-react'
import type { GameHudPayload } from '../../shared/types/ipc'
import { isTauriRuntime } from '../api/mediaUrl'
import { CountryFlagSvg } from '../components/common/CountryFlagSvg'

type HudPhase = 'hidden' | 'enter' | 'exit'

export const GameHudOverlayApp: React.FC = () => {
  const [{ payload, phase }, setHudState] = useState<{
    payload: GameHudPayload | null
    phase: HudPhase
  }>({ payload: null, phase: 'hidden' })

  useEffect(() => {
    let disposed = false
    const cleanups: Array<() => void> = []

    const onShow = (next: GameHudPayload): void => {
      if (disposed) return
      setHudState((current) => {
        if (current.payload && current.payload.id > next.id) return current
        return { payload: next, phase: 'enter' }
      })
    }

    const onHide = ({ id }: { id: number }): void => {
      if (disposed) return
      setHudState((current) => {
        if (id < 0) return { payload: null, phase: 'hidden' }
        if (current.payload && current.payload.id === id) {
          return { ...current, phase: 'exit' }
        }
        return current
      })
    }

    const init = async (): Promise<void> => {
      if (isTauriRuntime()) {
        // Strictly await Tauri event listener registration BEFORE invoking `hud_ready`
        // so the initial `hud:show` push can never race ahead of `listen()`.
        const [unShow, unHide] = await Promise.all([
          listen<GameHudPayload>('hud:show', (ev) => onShow(ev.payload)),
          listen<{ id: number }>('hud:hide', (ev) => onHide(ev.payload))
        ])
        if (disposed) {
          unShow()
          unHide()
          return
        }
        cleanups.push(unShow, unHide)
      } else {
        cleanups.push(window.wdsk.onEvent('hud:show', onShow))
        cleanups.push(window.wdsk.onEvent('hud:hide', onHide))
      }

      const initialPayload = await window.wdsk.hud.ready()
      if (!disposed && initialPayload) {
        onShow(initialPayload)
      }
    }

    void init().catch(() => undefined)

    return () => {
      disposed = true
      for (const fn of cleanups) {
        fn()
      }
    }
  }, [])

  if (!payload || phase === 'hidden') {
    return null
  }

  const isLeft = payload.corner === 'top-left' || payload.corner === 'bottom-left'
  const animClass =
    phase === 'enter'
      ? isLeft
        ? 'wdsk-hud-enter-left'
        : 'wdsk-hud-enter-right'
      : isLeft
        ? 'wdsk-hud-exit-left'
        : 'wdsk-hud-exit-right'

  const isExit = payload.kind === 'exit'
  const isAlreadyActive = payload.kind === 'already-active'
  const isAutoConnect = payload.kind === 'auto-connect'
  const isUpdateAvailable = payload.kind === 'update-available'
  const isDisconnected = isExit && Boolean(payload.isDisconnected)
  const hasFlag = Boolean(payload.countryCode && payload.countryCode.toUpperCase() !== 'UN')

  const accentHex = payload.accentHex || '#7c5cff'
  const accentRgb = payload.accentRgb || '124, 92, 255'
  const useBrand = payload.useBrandGradient

  const barBackground = useBrand
    ? 'linear-gradient(180deg, #8b5cf6 0%, #6366f1 52%, #38bdf8 100%)'
    : `linear-gradient(180deg, ${accentHex} 0%, rgba(${accentRgb}, 0.72) 100%)`

  const progressBackground = useBrand
    ? 'linear-gradient(90deg, #8b5cf6 0%, #6366f1 55%, #38bdf8 100%)'
    : `linear-gradient(90deg, ${accentHex} 0%, rgba(${accentRgb}, 0.6) 100%)`

  const cardBackground = useBrand
    ? 'radial-gradient(115% 135% at 0% 50%, rgba(124, 92, 255, 0.24) 0%, rgba(56, 189, 248, 0.08) 44%, rgba(10, 14, 28, 0.94) 78%), linear-gradient(135deg, rgba(11, 15, 30, 0.95) 0%, rgba(15, 20, 38, 0.93) 100%)'
    : `radial-gradient(115% 135% at 0% 50%, rgba(${accentRgb}, 0.26) 0%, rgba(${accentRgb}, 0.07) 44%, rgba(10, 14, 28, 0.94) 78%), linear-gradient(135deg, rgba(11, 15, 30, 0.95) 0%, rgba(15, 20, 38, 0.93) 100%)`

  const latencyClass =
    payload.latencyMs == null
      ? ''
      : payload.latencyMs < 90
        ? 'text-emerald-300 bg-emerald-500/15 border-emerald-400/30'
        : payload.latencyMs < 180
          ? 'text-amber-300 bg-amber-500/15 border-amber-400/30'
          : 'text-rose-300 bg-rose-500/15 border-rose-400/30'

  return (
    <div className="w-screen h-screen p-4 flex items-center justify-center pointer-events-none select-none overflow-hidden bg-transparent">
      <div
        key={payload.id}
        className={`relative w-[352px] h-[72px] rounded-2xl overflow-hidden flex items-center gap-3 pl-4 pr-3.5 ${animClass}`}
        style={{
          background: cardBackground,
          border: `1px solid rgba(${accentRgb}, 0.48)`,
          boxShadow: `0 6px 14px -4px rgba(0, 0, 0, 0.72), 0 0 16px -3px rgba(${accentRgb}, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.12)`
        }}
      >
        {/* Signature NVIDIA-style glowing vertical accent bar */}
        <div
          className="absolute left-0 top-2 bottom-2 w-[4px] rounded-r-full"
          style={{
            background: barBackground,
            boxShadow: `0 0 14px rgba(${accentRgb}, 0.95)`
          }}
        />

        {/* Icon medallion */}
        <div
          className="relative w-10 h-10 rounded-xl shrink-0 flex items-center justify-center"
          style={{
            background: useBrand
              ? 'linear-gradient(135deg, rgba(124, 92, 255, 0.28), rgba(56, 189, 248, 0.18))'
              : `rgba(${accentRgb}, 0.18)`,
            border: `1px solid rgba(${accentRgb}, 0.44)`,
            boxShadow: `0 0 16px -4px rgba(${accentRgb}, 0.55)`
          }}
        >
          {isDisconnected ? (
            <PowerOff className="w-5 h-5 text-slate-200" />
          ) : isExit ? (
            <RotateCcw className="w-5 h-5" style={{ color: accentHex }} />
          ) : isAlreadyActive ? (
            <CheckCircle2 className="w-5 h-5" style={{ color: accentHex }} />
          ) : isAutoConnect ? (
            <ShieldCheck className="w-5 h-5" style={{ color: accentHex }} />
          ) : isUpdateAvailable ? (
            <span
              className="text-[11px] font-extrabold tracking-wider leading-none"
              style={{
                color: accentHex,
                textShadow: `0 0 10px rgba(${accentRgb}, 0.75)`
              }}
            >
              NEW
            </span>
          ) : (
            <Gamepad2 className="w-5 h-5" style={{ color: accentHex }} />
          )}
          {!isExit && !isAlreadyActive && (
            <span
              className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full wdsk-hud-dot-pulse"
              style={{
                backgroundColor: accentHex,
                boxShadow: `0 0 8px ${accentHex}`
              }}
            />
          )}
        </div>

        {/* Two-line NVIDIA-style info stack */}
        <div className="min-w-0 flex-1 flex flex-col justify-center">
          <div className="flex items-center gap-1.5 min-w-0">
            {!isUpdateAvailable && (
              <span
                className="w-1.5 h-1.5 rounded-full shrink-0"
                style={{
                  backgroundColor: isDisconnected ? '#94a3b8' : accentHex,
                  boxShadow: isDisconnected ? 'none' : `0 0 8px ${accentHex}`
                }}
              />
            )}
            <span className="text-[11px] font-medium tracking-wide text-slate-300 truncate">
              {payload.titleLine}
            </span>
          </div>

          <div className="mt-1 flex items-center gap-1.5 min-w-0">
            {payload.subtitlePrefix && (
              <span className="text-[12px] font-medium text-slate-300/90 shrink-0">
                {payload.subtitlePrefix}
              </span>
            )}
            {hasFlag && (
              <CountryFlagSvg
                code={payload.countryCode}
                className="w-[18px] h-[13px] rounded-[3px] shrink-0 shadow-sm"
              />
            )}
            <span className="text-[13.5px] font-bold text-white truncate leading-tight">
              {payload.serverName}
            </span>
            {payload.badgeText ? (
              <span
                className="ml-auto text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded-md border shrink-0"
                style={{
                  color: accentHex,
                  backgroundColor: `rgba(${accentRgb}, 0.16)`,
                  borderColor: `rgba(${accentRgb}, 0.44)`
                }}
              >
                {payload.badgeText}
              </span>
            ) : payload.latencyMs != null && Number.isFinite(payload.latencyMs) ? (
              <span
                className={`ml-auto text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded-md border shrink-0 ${latencyClass}`}
              >
                {Math.round(payload.latencyMs)} ms
              </span>
            ) : null}
          </div>
        </div>

        {/* Countdown drain progress bar */}
        <div className="absolute left-0 right-0 bottom-0 h-[2.5px] bg-white/[0.07]">
          <div
            key={`bar-${payload.id}`}
            className="h-full w-full wdsk-hud-countdown"
            style={{
              background: progressBackground,
              animationDuration: `${payload.durationMs}ms`
            }}
          />
        </div>
      </div>
    </div>
  )
}
