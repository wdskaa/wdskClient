import React, { useEffect, useId, useRef, useState } from 'react'
import { Loader2, Power } from 'lucide-react'
import { DEFAULT_ANIMATION_CONFIG } from '../../../shared/animationPresets'
import type { ConnectButtonShape } from '../../../shared/types/config'
import type { ConnectionState } from '../../../shared/types/telemetry'
import { useAppStore } from '../../store/useAppStore'
import { toMediaUrl } from '../../api/mediaUrl'
import { extractImageDominantRgb } from '../../services/imageColorExtractor'

export const BUTTON_SHAPES: Record<Exclude<ConnectButtonShape, 'custom'>, { label: string; path: string }> = {
  circle: {
    label: 'Круг',
    path: 'M 100,16 A 84,84 0 1,1 99.99,16 Z'
  },
  heart: {
    label: 'Сердце',
    path: 'M 100,176 C 95,171 20,124 20,70 C 20,39 44,18 70,18 C 86,18 96,27 100,37 C 104,27 114,18 130,18 C 156,18 180,39 180,70 C 180,124 105,171 100,176 Z'
  },
  star: {
    label: 'Звезда',
    path: 'M 100,14 L 125,67 L 183,73 L 139,113 L 151,172 L 100,142 L 49,172 L 61,113 L 17,73 L 75,67 Z'
  },
  shield: {
    label: 'Щит',
    path: 'M 100,14 L 174,43 L 168,108 C 164,145 135,172 100,186 C 65,172 36,145 32,108 L 26,43 Z'
  },
  crystal: {
    label: 'Кристалл',
    path: 'M 100,12 L 168,100 L 100,188 L 32,100 Z'
  },
  hexagon: {
    label: 'Гексагон',
    path: 'M 100,14 L 174,57 L 174,143 L 100,186 L 26,143 L 26,57 Z'
  }
}

interface Props {
  shape: ConnectButtonShape
  customImagePath?: string | null
  connectedImagePath?: string | null
  dualModeEnabled?: boolean
  customSvgPath?: string | null
  customImagePulseAutoColor?: boolean
  state: ConnectionState
  neonGlow: boolean
  pulseRing: boolean
  onClick: () => void
}

export const FloatingConnectButton: React.FC<Props> = ({
  shape,
  customImagePath,
  connectedImagePath,
  dualModeEnabled = false,
  customSvgPath,
  customImagePulseAutoColor = true,
  state,
  neonGlow,
  pulseRing,
  onClick
}) => {
  const gradientId = useId()
  const anim = useAppStore((s) => s.config.theme.animations) ?? DEFAULT_ANIMATION_CONFIG
  const basePath = customImagePath || (shape === 'custom' ? customSvgPath : null)
  const rawBaseSrc = basePath ? toMediaUrl(basePath) : null
  const rawConnSrc = dualModeEnabled && connectedImagePath ? toMediaUrl(connectedImagePath) : null

  const [baseError, setBaseError] = useState(false)
  const [connError, setConnError] = useState(false)
  const [pngPulseRgb, setPngPulseRgb] = useState<string | null>(null)
  const [burstKey, setBurstKey] = useState(0)
  const prevStateRef = useRef<ConnectionState>(state)

  // One-shot luminous shockwave strictly on transition into 'connected'
  useEffect(() => {
    const prev = prevStateRef.current
    prevStateRef.current = state
    if (prev !== 'connected' && state === 'connected' && anim.enabled) {
      setBurstKey((k) => k + 1)
      const t = window.setTimeout(() => setBurstKey(0), 800)
      return () => window.clearTimeout(t)
    }
    return undefined
  }, [state, anim.enabled])

  useEffect(() => {
    setBaseError(false)
  }, [rawBaseSrc])

  useEffect(() => {
    setConnError(false)
  }, [rawConnSrc])

  const baseSrc = baseError ? null : rawBaseSrc
  const connSrc = connError ? null : rawConnSrc
  const isConnected = state === 'connected'
  const showConnectedImg = Boolean(dualModeEnabled && isConnected && connSrc)
  const activeImageSrc = showConnectedImg ? connSrc : baseSrc

  useEffect(() => {
    let active = true
    if (!activeImageSrc || !customImagePulseAutoColor) {
      setPngPulseRgb(null)
      return
    }
    void extractImageDominantRgb(activeImageSrc).then((rgb) => {
      if (active) setPngPulseRgb(rgb)
    })
    return () => {
      active = false
    }
  }, [activeImageSrc, customImagePulseAutoColor])

  const isBusy = state === 'connecting' || state === 'reloading'
  const preset = shape !== 'custom' ? BUTTON_SHAPES[shape] : BUTTON_SHAPES.circle
  const strokeColor = isConnected
    ? 'var(--acc)'
    : isBusy
      ? 'rgba(var(--acc-rgb), 0.7)'
      : 'rgba(255, 255, 255, 0.24)'

  const pulseRgbExpr = pngPulseRgb ?? 'var(--acc-rgb)'
  const showPulse =
    anim.enabled &&
    pulseRing &&
    anim.pulseMode !== 'off' &&
    (isConnected || anim.pulseWhenDisconnected)
  const pulseClass = `wdsk-pulse-${anim.pulseMode}`
  const isDoubleWave = anim.pulseMode === 'double-wave'
  const idlePulseOpacity = !isConnected && anim.pulseWhenDisconnected ? 0.48 : 1

  return (
    <button
      type="button"
      data-no-press-scale="true"
      onClick={onClick}
      disabled={isBusy}
      title={isConnected ? 'Нажмите, чтобы отключиться' : 'Нажмите, чтобы подключиться'}
      style={
        {
          '--png-pulse-rgb': pulseRgbExpr
        } as React.CSSProperties
      }
      className={`relative w-[196px] h-[196px] flex items-center justify-center cursor-pointer transition-transform duration-200 hover:scale-[1.045] active:scale-[0.96] focus:outline-none ${
        isConnected ? '' : 'power-disconnected'
      }`}
    >
      {/* One-shot shockwave burst ring on transition to Connected */}
      {burstKey > 0 && (
        <div
          key={`burst-${burstKey}`}
          aria-hidden="true"
          className="wdsk-connect-burst absolute inset-0 flex items-center justify-center pointer-events-none"
        >
          {activeImageSrc ? (
            <div
              className="w-[152px] h-[152px] rounded-full border-2"
              style={{
                borderColor: `rgba(${pulseRgbExpr}, 0.92)`,
                boxShadow: `0 0 28px rgba(${pulseRgbExpr}, 0.78), inset 0 0 18px rgba(${pulseRgbExpr}, 0.45)`
              }}
            />
          ) : (
            <svg viewBox="0 0 200 200" className="w-full h-full overflow-visible">
              <path
                d={preset.path}
                fill="none"
                stroke="var(--acc)"
                strokeWidth="3.5"
                strokeLinejoin="round"
                style={{ filter: 'drop-shadow(0 0 14px var(--acc))' }}
              />
            </svg>
          )}
        </div>
      )}

      {/* Pulsing silhouette outline for custom PNG/image (pre-rasterized static filter inside GPU-composited wrapper) */}
      {showPulse && activeImageSrc && (
        <div
          className="absolute inset-0 flex items-center justify-center pointer-events-none"
          style={{ opacity: idlePulseOpacity }}
        >
          <div
            className={`${pulseClass} absolute inset-0 flex items-center justify-center pointer-events-none`}
            style={{ willChange: 'transform, opacity', contain: 'layout style' }}
          >
            <img
              src={activeImageSrc}
              crossOrigin="anonymous"
              alt=""
              aria-hidden="true"
              className="w-[172px] h-[172px] object-contain pointer-events-none select-none"
              style={{
                filter: `brightness(1.22) drop-shadow(0 0 var(--pulse-glow-px) rgba(${pulseRgbExpr}, 0.88))`
              }}
            />
          </div>
          {isDoubleWave && (
            <div
              className={`${pulseClass} wdsk-pulse-wave-2 absolute inset-0 flex items-center justify-center pointer-events-none`}
              style={{ willChange: 'transform, opacity', contain: 'layout style' }}
            >
              <img
                src={activeImageSrc}
                crossOrigin="anonymous"
                alt=""
                aria-hidden="true"
                className="w-[172px] h-[172px] object-contain pointer-events-none select-none"
                style={{
                  filter: `brightness(1.18) drop-shadow(0 0 var(--pulse-glow-px) rgba(${pulseRgbExpr}, 0.65))`
                }}
              />
            </div>
          )}
        </div>
      )}

      {/* Pulsing SVG outline matching the exact preset shape */}
      {showPulse && !activeImageSrc && (
        <div className="absolute inset-0 pointer-events-none" style={{ opacity: idlePulseOpacity }}>
          <div
            className={`${pulseClass} absolute inset-0 pointer-events-none`}
            style={{ willChange: 'transform, opacity', contain: 'layout style' }}
          >
            <svg viewBox="0 0 200 200" className="w-full h-full overflow-visible">
              <path
                d={preset.path}
                fill="none"
                stroke="var(--acc)"
                strokeWidth="2.6"
                strokeLinejoin="round"
                opacity="0.78"
              />
            </svg>
          </div>
          {isDoubleWave && (
            <div
              className={`${pulseClass} wdsk-pulse-wave-2 absolute inset-0 pointer-events-none`}
              style={{ willChange: 'transform, opacity', contain: 'layout style' }}
            >
              <svg viewBox="0 0 200 200" className="w-full h-full overflow-visible">
                <path
                  d={preset.path}
                  fill="none"
                  stroke="var(--acc)"
                  strokeWidth="2.2"
                  strokeLinejoin="round"
                  opacity="0.65"
                />
              </svg>
            </div>
          )}
        </div>
      )}

      {/* Main glowing shape or custom PNG character (with smooth dual-state crossfade) */}
      <div
        className="power-svg-wrap relative w-[184px] h-[184px] flex items-center justify-center"
        style={
          activeImageSrc
            ? {
                filter:
                  isConnected && neonGlow
                    ? `drop-shadow(0 0 16px rgba(${pulseRgbExpr}, var(--glow-opacity)))`
                    : 'drop-shadow(0 6px 14px rgba(0, 0, 0, 0.55))'
              }
            : !neonGlow
              ? { filter: 'none' }
              : undefined
        }
      >
        {activeImageSrc ? (
          <>
            {baseSrc && (
              <img
                src={baseSrc}
                crossOrigin="anonymous"
                alt="Connect"
                onError={() => setBaseError(true)}
                className={`absolute w-[172px] h-[172px] object-contain transition-all duration-500 ease-in-out select-none ${
                  showConnectedImg
                    ? 'opacity-0 scale-95 pointer-events-none'
                    : isConnected
                      ? 'opacity-100 scale-[1.02]'
                      : isBusy
                        ? 'opacity-85 animate-pulse'
                        : 'opacity-75 grayscale-[15%]'
                }`}
              />
            )}
            {connSrc && (
              <img
                src={connSrc}
                crossOrigin="anonymous"
                alt="Connected"
                onError={() => setConnError(true)}
                className={`absolute w-[172px] h-[172px] object-contain transition-all duration-500 ease-in-out select-none ${
                  showConnectedImg
                    ? 'opacity-100 scale-[1.02]'
                    : 'opacity-0 scale-95 pointer-events-none'
                }`}
              />
            )}
          </>
        ) : (
          <>
            <svg viewBox="0 0 200 200" className="w-full h-full overflow-visible">
              <defs>
                <radialGradient id={gradientId} cx="35%" cy="30%" r="75%">
                  <stop offset="0%" style={{ stopColor: 'var(--acc)', stopOpacity: isConnected ? 0.34 : 0.08 }} />
                  <stop offset="100%" style={{ stopColor: '#090d18', stopOpacity: 0.88 }} />
                </radialGradient>
              </defs>
              <path
                d={preset.path}
                fill={`url(#${gradientId})`}
                stroke={strokeColor}
                strokeWidth="4.2"
                strokeLinejoin="round"
              />
            </svg>

            {/* Center icon & status text (only for preset SVG shapes; for custom PNG it moves above status text) */}
            <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none pt-1">
              {isBusy ? (
                <Loader2 className="w-9 h-9 accent-text animate-spin" />
              ) : (
                <Power className={`w-9 h-9 transition-colors ${isConnected ? 'accent-text' : 'text-slate-300'}`} />
              )}
              <span
                className={`text-xs font-bold tracking-widest uppercase mt-1.5 wdsk-readable ${
                  isConnected ? 'accent-text' : isBusy ? 'text-amber-300' : 'text-slate-400'
                }`}
              >
                {isConnected ? 'ON' : isBusy ? '...' : 'OFF'}
              </span>
            </div>
          </>
        )}
      </div>
    </button>
  )
}
