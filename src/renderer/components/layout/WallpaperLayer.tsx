import React, { useCallback, useEffect, useRef, useState } from 'react'
import type { WallpaperType } from '../../../shared/types/config'
import { useAppStore } from '../../store/useAppStore'
import { ambilightEngine, applyAccentVars, hexToRgb } from '../../services/ambilightEngine'
import { toMediaUrl } from '../../api/mediaUrl'

export { toMediaUrl }

interface MediaSlot {
  type: WallpaperType
  path: string | null
  src: string
}

const EMPTY_SLOT: MediaSlot = { type: 'none', path: null, src: '' }
const SUSPEND_DELAY_MS = 3000
const INACTIVE_EVICT_DELAY_MS = 820

function releaseVideoElement(vid: HTMLVideoElement | null): void {
  if (!vid) return
  vid.onerror = null
  vid.pause()
  vid.removeAttribute('src')
  vid.load()
}

function captureFreezeFrame(source: HTMLImageElement | HTMLVideoElement | null): string | null {
  if (!source) return null
  if (source instanceof HTMLVideoElement && source.readyState < 2) return null
  if (source instanceof HTMLImageElement && (!source.complete || source.naturalWidth === 0)) return null
  try {
    const canvas = document.createElement('canvas')
    canvas.width = 64
    canvas.height = 36
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(source, 0, 0, 64, 36)
    return canvas.toDataURL('image/jpeg', 0.65)
  } catch {
    return null
  }
}

export const WallpaperLayer: React.FC = () => {
  const theme = useAppStore((s) => s.config.theme)
  const coreState = useAppStore((s) => s.coreStatus.state)

  const { wallpaper, ambilight, surface } = theme

  const hasBaseMedia = wallpaper.type !== 'none' && Boolean(wallpaper.localPath)
  const hasConnectedMedia =
    Boolean(wallpaper.dualModeEnabled) &&
    wallpaper.connectedType !== 'none' &&
    Boolean(wallpaper.connectedLocalPath)
  const showConnected = hasConnectedMedia && coreState === 'connected'

  const targetType: WallpaperType = showConnected
    ? wallpaper.connectedType
    : hasBaseMedia
      ? wallpaper.type
      : 'none'
  const targetPath: string | null = showConnected
    ? wallpaper.connectedLocalPath
    : hasBaseMedia
      ? wallpaper.localPath
      : null
  const targetSrc = targetType !== 'none' && targetPath ? toMediaUrl(targetPath) : ''

  const startSuspended = document.hidden && wallpaper.pauseWhenHidden !== false

  // Double-buffer slots for seamless OFF <-> ON / history crossfades;
  // inactive slot is evicted 820ms after transition so GPU never holds two heavy GIFs/videos at once.
  const [slots, setSlots] = useState<[MediaSlot, MediaSlot]>(() => [
    !startSuspended && targetSrc ? { type: targetType, path: targetPath, src: targetSrc } : EMPTY_SLOT,
    EMPTY_SLOT
  ])
  const [activeSlot, setActiveSlot] = useState<0 | 1>(0)
  const [visible, setVisible] = useState<boolean>(Boolean(!startSuspended && targetSrc))
  const [suspended, setSuspended] = useState<boolean>(startSuspended)
  const [placeholderUrl, setPlaceholderUrl] = useState<string | null>(null)
  const [windowHidden, setWindowHidden] = useState<boolean>(() => document.hidden)

  const slotsRef = useRef(slots)
  slotsRef.current = slots
  const activeSlotRef = useRef(activeSlot)
  activeSlotRef.current = activeSlot
  const suspendedRef = useRef(suspended)
  suspendedRef.current = suspended
  const pauseWhenHiddenRef = useRef(wallpaper.pauseWhenHidden)
  pauseWhenHiddenRef.current = wallpaper.pauseWhenHidden
  const windowHiddenRef = useRef(windowHidden)
  windowHiddenRef.current = windowHidden

  const pendingSlotRef = useRef<0 | 1 | null>(null)
  const pendingTimerRef = useRef<number | null>(null)
  const evictTimerRef = useRef<number | null>(null)
  const suspendTimerRef = useRef<number | null>(null)
  const placeholderClearTimerRef = useRef<number | null>(null)

  const imgRefs = useRef<[HTMLImageElement | null, HTMLImageElement | null]>([null, null])
  const videoRefs = useRef<[HTMLVideoElement | null, HTMLVideoElement | null]>([null, null])

  const clearTimer = (ref: React.MutableRefObject<number | null>): void => {
    if (ref.current !== null) {
      window.clearTimeout(ref.current)
      ref.current = null
    }
  }

  const scheduleInactiveEvict = useCallback((keepIdx: 0 | 1) => {
    clearTimer(evictTimerRef)
    const inactiveIdx: 0 | 1 = keepIdx === 0 ? 1 : 0
    evictTimerRef.current = window.setTimeout(() => {
      evictTimerRef.current = null
      if (pendingSlotRef.current === inactiveIdx) return
      if (!slotsRef.current[inactiveIdx].src) return
      releaseVideoElement(videoRefs.current[inactiveIdx])
      setSlots((prev) => {
        if (!prev[inactiveIdx].src) return prev
        const next: [MediaSlot, MediaSlot] = [prev[0], prev[1]]
        next[inactiveIdx] = EMPTY_SLOT
        return next
      })
    }, INACTIVE_EVICT_DELAY_MS)
  }, [])

  const commitSlot = useCallback(
    (slotIdx: 0 | 1) => {
      clearTimer(pendingTimerRef)
      pendingSlotRef.current = null
      setActiveSlot(slotIdx)
      setVisible(true)
      scheduleInactiveEvict(slotIdx)
      clearTimer(placeholderClearTimerRef)
      placeholderClearTimerRef.current = window.setTimeout(() => {
        placeholderClearTimerRef.current = null
        if (!suspendedRef.current) {
          setPlaceholderUrl(null)
        }
      }, 760)
    },
    [scheduleInactiveEvict]
  )

  // Track hidden/minimized state from both Main process (hide/minimize to tray) & document visibility
  useEffect(() => {
    const applyVisibility = (hidden: boolean): void => {
      if (hidden && windowHiddenRef.current && (suspendTimerRef.current !== null || suspendedRef.current)) {
        return
      }
      setWindowHidden(hidden)
      windowHiddenRef.current = hidden
      clearTimer(suspendTimerRef)

      if (hidden) {
        if (pauseWhenHiddenRef.current === false) return
        // Immediately pause decoders & Ambilight sampling
        videoRefs.current[0]?.pause()
        videoRefs.current[1]?.pause()
        ambilightEngine.stop()

        // After 3s hidden in tray, snapshot a tiny 64x36 freeze-frame and unmount heavy GIF/video
        // so Chromium & GPU process immediately release ~200-300 MB of decoded frames
        suspendTimerRef.current = window.setTimeout(() => {
          suspendTimerRef.current = null
          if (!windowHiddenRef.current || pauseWhenHiddenRef.current === false) return
          const curIdx = activeSlotRef.current
          const curSlot = slotsRef.current[curIdx]
          if (!curSlot.src || curSlot.type === 'none') return

          const activeEl =
            curSlot.type === 'video' ? videoRefs.current[curIdx] : imgRefs.current[curIdx]
          const snap = captureFreezeFrame(activeEl)
          if (snap) setPlaceholderUrl(snap)

          clearTimer(pendingTimerRef)
          clearTimer(evictTimerRef)
          pendingSlotRef.current = null
          releaseVideoElement(videoRefs.current[0])
          releaseVideoElement(videoRefs.current[1])
          setVisible(false)
          setSlots([EMPTY_SLOT, EMPTY_SLOT])
          setSuspended(true)
        }, SUSPEND_DELAY_MS)
      } else {
        if (suspendedRef.current) {
          setSuspended(false)
        }
      }
    }

    const onDocVis = (): void => applyVisibility(document.hidden)
    document.addEventListener('visibilitychange', onDocVis)
    const offWinVis = window.wdsk.onEvent('window:visibility', ({ hidden }) => {
      applyVisibility(hidden)
    })

    return () => {
      document.removeEventListener('visibilitychange', onDocVis)
      offWinVis()
      clearTimer(suspendTimerRef)
    }
  }, [])

  // Cleanup all timers & detached video handles on real unmount (StrictMode-safe)
  useEffect(() => {
    const vRef = videoRefs
    return () => {
      clearTimer(pendingTimerRef)
      clearTimer(evictTimerRef)
      clearTimer(suspendTimerRef)
      clearTimer(placeholderClearTimerRef)
      if (vRef.current[0] && !vRef.current[0].isConnected) releaseVideoElement(vRef.current[0])
      if (vRef.current[1] && !vRef.current[1].isConnected) releaseVideoElement(vRef.current[1])
    }
  }, [])

  // Load / crossfade target wallpaper (skipped while suspended in tray)
  useEffect(() => {
    clearTimer(pendingTimerRef)
    pendingSlotRef.current = null

    if (suspended) return

    if (!targetSrc || targetType === 'none') {
      clearTimer(evictTimerRef)
      setVisible(false)
      setPlaceholderUrl(null)
      releaseVideoElement(videoRefs.current[0])
      releaseVideoElement(videoRefs.current[1])
      setSlots([EMPTY_SLOT, EMPTY_SLOT])
      return
    }

    const curIdx = activeSlotRef.current
    const curSlots = slotsRef.current
    const cur = curSlots[curIdx]
    if (cur.src === targetSrc && cur.type === targetType) {
      setVisible(true)
      return
    }

    const otherSlot: 0 | 1 = curIdx === 0 ? 1 : 0
    const other = curSlots[otherSlot]

    if (other.src === targetSrc && other.type === targetType) {
      commitSlot(otherSlot)
      return
    }

    clearTimer(evictTimerRef)
    releaseVideoElement(videoRefs.current[otherSlot])
    pendingSlotRef.current = otherSlot
    setSlots((prev) => {
      const next: [MediaSlot, MediaSlot] = [prev[0], prev[1]]
      next[otherSlot] = { type: targetType, path: targetPath, src: targetSrc }
      return next
    })

    pendingTimerRef.current = window.setTimeout(() => {
      if (pendingSlotRef.current === otherSlot) {
        commitSlot(otherSlot)
      }
    }, 1100)

    return () => {
      clearTimer(pendingTimerRef)
    }
  }, [targetSrc, targetType, targetPath, suspended, commitSlot])

  // Sync CSS custom properties imperatively
  useEffect(() => {
    const root = document.documentElement.style
    root.setProperty('--bg-dim', String(wallpaper.dimOpacity))
    root.setProperty('--bg-blur', `${wallpaper.blurPx}px`)
    root.setProperty('--glass-blur', surface.glassBlur ? '18px' : '0px')
    root.setProperty('--card-alpha', String(surface.cardOpacity / 100))
    root.setProperty('--glow-opacity', String(surface.glowStrength / 100))

    if (!ambilight.enabled) {
      const [r, g, b] = hexToRgb(ambilight.manualAccentHex)
      applyAccentVars(r, g, b)
    }
  }, [
    wallpaper.dimOpacity,
    wallpaper.blurPx,
    surface.glassBlur,
    surface.cardOpacity,
    surface.glowStrength,
    ambilight.enabled,
    ambilight.manualAccentHex
  ])

  const activeSlotSrc = slots[activeSlot].src
  const activeSlotType = slots[activeSlot].type

  // Play only active video; pause inactive video after crossfade completes
  useEffect(() => {
    let pauseTimer: number | null = null
    const clearPause = (): void => {
      if (pauseTimer !== null) {
        window.clearTimeout(pauseTimer)
        pauseTimer = null
      }
    }

    const hidden = windowHidden && wallpaper.pauseWhenHidden
    const v0 = videoRefs.current[0]
    const v1 = videoRefs.current[1]

    if (hidden || !visible || suspended) {
      v0?.pause()
      v1?.pause()
      return () => clearPause()
    }

    const activeVid = videoRefs.current[activeSlot]
    const inactiveVid = videoRefs.current[activeSlot === 0 ? 1 : 0]

    if (activeVid) {
      void activeVid.play().catch(() => undefined)
    }
    if (inactiveVid) {
      pauseTimer = window.setTimeout(() => {
        inactiveVid.pause()
        pauseTimer = null
      }, 720)
    }

    return () => clearPause()
  }, [windowHidden, wallpaper.pauseWhenHidden, activeSlot, visible, suspended, activeSlotSrc, activeSlotType])

  // Drive Live Ambilight Engine from whichever double-buffer slot is currently visible
  useEffect(() => {
    if (
      !ambilight.enabled ||
      !visible ||
      suspended ||
      (windowHidden && wallpaper.pauseWhenHidden) ||
      activeSlotType === 'none' ||
      !activeSlotSrc
    ) {
      ambilightEngine.stop()
      if (!ambilight.enabled) {
        const [r, g, b] = hexToRgb(ambilight.manualAccentHex)
        applyAccentVars(r, g, b)
      }
      return
    }

    const isAnimatedMedia =
      activeSlotType === 'video' || /\.gif(\?|$)/i.test(activeSlotSrc)

    ambilightEngine.start(
      () =>
        activeSlotType === 'video' ? videoRefs.current[activeSlot] : imgRefs.current[activeSlot],
      ambilight.intervalMs,
      ambilight.smoothingAlpha,
      isAnimatedMedia
    )
    return () => ambilightEngine.stop()
  }, [
    ambilight.enabled,
    ambilight.intervalMs,
    ambilight.smoothingAlpha,
    ambilight.manualAccentHex,
    activeSlot,
    visible,
    suspended,
    windowHidden,
    wallpaper.pauseWhenHidden,
    activeSlotSrc,
    activeSlotType
  ])

  const handleMediaReady = (slotIdx: 0 | 1): void => {
    if (pendingSlotRef.current === slotIdx) {
      commitSlot(slotIdx)
    }
  }

  const handleMediaError = (slotIdx: 0 | 1): void => {
    if (pendingSlotRef.current === slotIdx) {
      clearTimer(pendingTimerRef)
      pendingSlotRef.current = null
    }
    releaseVideoElement(videoRefs.current[slotIdx])
    const otherIdx: 0 | 1 = slotIdx === 0 ? 1 : 0
    const hasOtherMedia = Boolean(slotsRef.current[otherIdx].src)
    setSlots((prev) => {
      const next: [MediaSlot, MediaSlot] = [prev[0], prev[1]]
      next[slotIdx] = EMPTY_SLOT
      return next
    })
    if (activeSlotRef.current === slotIdx || !hasOtherMedia) {
      setVisible(false)
      setPlaceholderUrl(null)
    }
  }

  return (
    <>
      <div className="fixed inset-0 z-0 pointer-events-none overflow-hidden bg-[#070a12]">
        {/* Default violet-blue thematic gradient fallback */}
        <div
          className={`absolute inset-0 transition-opacity duration-700 ease-in-out ${
            visible || placeholderUrl ? 'opacity-0' : 'opacity-100'
          }`}
          style={{
            background:
              'radial-gradient(circle at 18% 22%, rgba(139, 92, 246, 0.36), transparent 50%), radial-gradient(circle at 82% 24%, rgba(59, 130, 246, 0.32), transparent 48%), linear-gradient(145deg, #070814 0%, #11132e 55%, #070a18 100%)'
          }}
        />

        {/* Ultra-lightweight (~2 KB) blurred freeze-frame placeholder while resuming from tray */}
        {placeholderUrl && (
          <img
            src={placeholderUrl}
            alt=""
            aria-hidden="true"
            className="absolute -inset-6 max-w-none max-h-none w-[calc(100%+48px)] h-[calc(100%+48px)] object-cover"
            style={{ filter: 'blur(18px)', zIndex: 1 }}
          />
        )}

        {/* Double-Buffered Media Layers (0 & 1; inactive slot evicted 820ms after transition) */}
        {([0, 1] as const).map((idx) => {
          const slot = slots[idx]
          if (!slot.src || slot.type === 'none') return null
          const isShown = visible && activeSlot === idx

          return (
            <div
              key={`slot-${idx}`}
              className={`absolute inset-0 transition-opacity duration-700 ease-in-out ${
                isShown ? 'opacity-100' : 'opacity-0'
              }`}
              style={{ zIndex: isShown ? 3 : 2 }}
            >
              {slot.type === 'video' ? (
                <video
                  key={slot.src}
                  ref={(node) => {
                    videoRefs.current[idx] = node
                    if (node && node.readyState >= 2 && pendingSlotRef.current === idx) {
                      queueMicrotask(() => handleMediaReady(idx))
                    }
                  }}
                  crossOrigin="anonymous"
                  src={slot.src}
                  autoPlay
                  loop
                  muted
                  playsInline
                  onLoadedData={() => handleMediaReady(idx)}
                  onCanPlay={() => handleMediaReady(idx)}
                  onError={() => handleMediaError(idx)}
                  className="absolute -inset-4 max-w-none max-h-none w-[calc(100%+32px)] h-[calc(100%+32px)] object-cover"
                  style={wallpaper.blurPx > 0 ? { filter: 'blur(var(--bg-blur))' } : undefined}
                />
              ) : (
                <img
                  key={slot.src}
                  ref={(node) => {
                    imgRefs.current[idx] = node
                    if (node && node.complete && node.naturalWidth > 0 && pendingSlotRef.current === idx) {
                      queueMicrotask(() => handleMediaReady(idx))
                    }
                  }}
                  crossOrigin="anonymous"
                  decoding="async"
                  src={slot.src}
                  alt="Wallpaper"
                  onLoad={() => handleMediaReady(idx)}
                  onError={() => handleMediaError(idx)}
                  className="absolute -inset-4 max-w-none max-h-none w-[calc(100%+32px)] h-[calc(100%+32px)] object-cover"
                  style={wallpaper.blurPx > 0 ? { filter: 'blur(var(--bg-blur))' } : undefined}
                />
              )}
            </div>
          )
        })}

        <div
          className="absolute inset-0 z-10 transition-colors duration-300"
          style={{ background: 'rgba(6, 9, 16, var(--bg-dim))' }}
        />
      </div>

      {/* Ambient floating light orbs */}
      <div className="wdsk-orb wdsk-orb-1" />
      <div className="wdsk-orb wdsk-orb-2" />
    </>
  )
}
