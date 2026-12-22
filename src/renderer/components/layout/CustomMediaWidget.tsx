import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Film, Image as ImageIcon } from 'lucide-react'
import type { WidgetInstance } from '../../../shared/types/layout'
import { detectWallpaperType, getFileBasename } from '../../services/mediaHistory'
import { toMediaUrl } from '../../api/mediaUrl'
import { GlassCard } from '../common/GlassCard'
import { useWidgetVisibility } from './WidgetVisibilityContext'

type MediaKind = 'image' | 'gif' | 'video'

interface MediaSlot {
  path: string
  type: MediaKind
  src: string
  isConnectedSlot: boolean
}

const EMPTY_SLOT: MediaSlot = {
  path: '',
  type: 'image',
  src: '',
  isConnectedSlot: false
}

const FALLBACK_COMMIT_MS = 900
const INACTIVE_EVICT_MS = 620

function releaseVideoEl(v: HTMLVideoElement | null): void {
  if (!v) return
  v.onerror = null
  v.pause()
  v.removeAttribute('src')
  v.load()
}

export const CustomMediaWidget: React.FC<{ widget: WidgetInstance }> = ({ widget }) => {
  const { isHidden: isWidgetHidden, effectiveVpnOn } = useWidgetVisibility()

  const basePath = widget.props?.mediaPath ?? ''
  const baseType: MediaKind =
    widget.props?.mediaType ?? (basePath ? detectWallpaperType(basePath) : 'image')

  const dualEnabled = Boolean(widget.props?.dualModeEnabled)
  const connectedPath = widget.props?.connectedMediaPath ?? ''
  const connectedType: MediaKind =
    widget.props?.connectedMediaType ??
    (connectedPath ? detectWallpaperType(connectedPath) : 'image')

  const useConnected = dualEnabled && effectiveVpnOn && Boolean(connectedPath)
  const targetPath = useConnected ? connectedPath : basePath
  const targetType: MediaKind = useConnected ? connectedType : baseType
  const targetSrc = targetPath ? toMediaUrl(targetPath) : ''

  const objectFit = widget.props?.objectFit === 'contain' ? 'object-contain' : 'object-cover'
  const frameless = Boolean(widget.style?.frameless)
  const radius = widget.style?.borderRadius ?? 16
  const caption = widget.customTitle?.trim() || ''

  const [slots, setSlots] = useState<[MediaSlot, MediaSlot]>(() => [
    targetSrc
      ? { path: targetPath, type: targetType, src: targetSrc, isConnectedSlot: useConnected }
      : EMPTY_SLOT,
    EMPTY_SLOT
  ])
  const [activeSlot, setActiveSlot] = useState<0 | 1>(0)
  const [failedSlots, setFailedSlots] = useState<[boolean, boolean]>([false, false])
  const [windowHidden, setWindowHidden] = useState<boolean>(() => document.hidden)

  const slotsRef = useRef(slots)
  slotsRef.current = slots
  const activeSlotRef = useRef(activeSlot)
  activeSlotRef.current = activeSlot
  const pendingSlotRef = useRef<0 | 1 | null>(null)
  const pendingTimerRef = useRef<number | null>(null)
  const evictTimerRef = useRef<number | null>(null)
  const videoRefs = useRef<[HTMLVideoElement | null, HTMLVideoElement | null]>([null, null])

  const clearTimer = (ref: React.MutableRefObject<number | null>): void => {
    if (ref.current !== null) {
      window.clearTimeout(ref.current)
      ref.current = null
    }
  }

  const scheduleEvictInactive = useCallback((keepIdx: 0 | 1) => {
    clearTimer(evictTimerRef)
    const inactiveIdx: 0 | 1 = keepIdx === 0 ? 1 : 0
    evictTimerRef.current = window.setTimeout(() => {
      evictTimerRef.current = null
      if (pendingSlotRef.current === inactiveIdx) return
      if (!slotsRef.current[inactiveIdx].src) return
      releaseVideoEl(videoRefs.current[inactiveIdx])
      setSlots((prev) => {
        if (!prev[inactiveIdx].src) return prev
        const next: [MediaSlot, MediaSlot] = [prev[0], prev[1]]
        next[inactiveIdx] = EMPTY_SLOT
        return next
      })
    }, INACTIVE_EVICT_MS)
  }, [])

  const commitSlot = useCallback(
    (slotIdx: 0 | 1) => {
      clearTimer(pendingTimerRef)
      pendingSlotRef.current = null
      setActiveSlot(slotIdx)
      scheduleEvictInactive(slotIdx)
    },
    [scheduleEvictInactive]
  )

  // Track window hidden state to pause video decoding while minimized to tray
  useEffect(() => {
    const onDocVis = (): void => setWindowHidden(document.hidden)
    document.addEventListener('visibilitychange', onDocVis)
    const offWinVis = window.wdsk.onEvent('window:visibility', ({ hidden }) => {
      setWindowHidden(hidden)
    })
    return () => {
      document.removeEventListener('visibilitychange', onDocVis)
      offWinVis()
    }
  }, [])

  // Release both Windows video handles & timers on unmount (StrictMode-safe)
  useEffect(() => {
    return () => {
      clearTimer(pendingTimerRef)
      clearTimer(evictTimerRef)
      releaseVideoEl(videoRefs.current[0])
      releaseVideoEl(videoRefs.current[1])
    }
  }, [])

  // Double-buffer smooth OFF <-> ON and file-replacement crossfade
  useEffect(() => {
    clearTimer(pendingTimerRef)
    const curIdx = activeSlotRef.current
    const curSlot = slotsRef.current[curIdx]

    if (!targetSrc) {
      pendingSlotRef.current = null
      clearTimer(evictTimerRef)
      releaseVideoEl(videoRefs.current[0])
      releaseVideoEl(videoRefs.current[1])
      setSlots([EMPTY_SLOT, EMPTY_SLOT])
      setFailedSlots([false, false])
      return
    }

    if (curSlot.src === targetSrc && curSlot.type === targetType) {
      return
    }

    // If current active slot is empty, populate slot 0 immediately without waiting for crossfade
    if (!curSlot.src) {
      pendingSlotRef.current = null
      setFailedSlots([false, false])
      setSlots([
        { path: targetPath, type: targetType, src: targetSrc, isConnectedSlot: useConnected },
        EMPTY_SLOT
      ])
      setActiveSlot(0)
      return
    }

    const otherIdx: 0 | 1 = curIdx === 0 ? 1 : 0
    clearTimer(evictTimerRef)
    releaseVideoEl(videoRefs.current[otherIdx])
    pendingSlotRef.current = otherIdx
    setFailedSlots((prev) => {
      const next: [boolean, boolean] = [prev[0], prev[1]]
      next[otherIdx] = false
      return next
    })
    setSlots((prev) => {
      const next: [MediaSlot, MediaSlot] = [prev[0], prev[1]]
      next[otherIdx] = {
        path: targetPath,
        type: targetType,
        src: targetSrc,
        isConnectedSlot: useConnected
      }
      return next
    })

    pendingTimerRef.current = window.setTimeout(() => {
      if (pendingSlotRef.current === otherIdx) {
        commitSlot(otherIdx)
      }
    }, FALLBACK_COMMIT_MS)

    return () => {
      clearTimer(pendingTimerRef)
    }
  }, [targetSrc, targetPath, targetType, useConnected, commitSlot])

  // Pause video immediately when window OR widget itself is hidden by VPN visibility
  const paused = windowHidden || isWidgetHidden
  const activeSrc = slots[activeSlot].src
  const activeType = slots[activeSlot].type

  useEffect(() => {
    const activeVid = videoRefs.current[activeSlot]
    const inactiveVid = videoRefs.current[activeSlot === 0 ? 1 : 0]

    if (paused) {
      videoRefs.current[0]?.pause()
      videoRefs.current[1]?.pause()
      return
    }

    if (activeVid && activeType === 'video') {
      void activeVid.play().catch(() => undefined)
    }
    if (inactiveVid && pendingSlotRef.current !== (activeSlot === 0 ? 1 : 0)) {
      inactiveVid.pause()
    }
  }, [paused, activeSlot, activeSrc, activeType])

  const handleSlotReady = (idx: 0 | 1): void => {
    if (pendingSlotRef.current === idx) {
      commitSlot(idx)
    }
  }

  const handleSlotError = (idx: 0 | 1): void => {
    setFailedSlots((prev) => {
      const next: [boolean, boolean] = [prev[0], prev[1]]
      next[idx] = true
      return next
    })
    if (pendingSlotRef.current === idx) {
      commitSlot(idx)
    }
  }

  const activeData = slots[activeSlot]
  const showEmptyPlaceholder = !activeData.src || failedSlots[activeSlot]

  const innerContent = showEmptyPlaceholder ? (
    <div className="w-full h-full flex flex-col items-center justify-center text-center p-3 gap-1.5 bg-black/35 text-slate-300 select-none">
      {targetType === 'video' ? (
        <Film className="w-6 h-6 text-slate-400" />
      ) : (
        <ImageIcon className="w-6 h-6 text-slate-400" />
      )}
      <div className="text-[11px] font-medium text-slate-200 truncate max-w-full">
        {activeData.path ? getFileBasename(activeData.path) : 'Медиа не выбрано'}
      </div>
      <div className="text-[10px] text-slate-400">
        {failedSlots[activeSlot]
          ? activeData.isConnectedSlot
            ? 'Файл ON не найден · 2× клик для замены'
            : 'Файл не найден · 2× клик для замены'
          : '2× клик — выбрать файл'}
      </div>
    </div>
  ) : (
    <div className="relative w-full h-full">
      {([0, 1] as const).map((idx) => {
        const slot = slots[idx]
        if (!slot.src || failedSlots[idx]) return null
        const isActive = activeSlot === idx
        const cls = `absolute inset-0 w-full h-full ${objectFit} block pointer-events-none select-none transition-opacity duration-500 ease-out ${
          isActive ? 'opacity-100 z-[2]' : 'opacity-0 z-[1]'
        }`

        if (slot.type === 'video') {
          return (
            <video
              key={`${idx}-${slot.path}`}
              ref={(el) => {
                videoRefs.current[idx] = el
              }}
              src={slot.src}
              autoPlay={!paused}
              loop
              muted
              playsInline
              preload="metadata"
              onLoadedData={() => handleSlotReady(idx)}
              onError={() => handleSlotError(idx)}
              className={cls}
            />
          )
        }

        return (
          <img
            key={`${idx}-${slot.path}`}
            src={slot.src}
            alt={caption || getFileBasename(slot.path)}
            draggable={false}
            onLoad={() => handleSlotReady(idx)}
            onError={() => handleSlotError(idx)}
            className={cls}
          />
        )
      })}
    </div>
  )

  if (frameless) {
    return (
      <div
        className="wdsk-radius-target relative w-full h-full overflow-hidden"
        style={{ borderRadius: `${radius}px` }}
      >
        {innerContent}
        {caption && (
          <div className="absolute inset-x-0 bottom-0 z-[3] px-2.5 py-1.5 bg-gradient-to-t from-black/75 to-transparent text-[11px] font-semibold text-white truncate pointer-events-none wdsk-readable">
            {caption}
          </div>
        )}
      </div>
    )
  }

  return (
    <GlassCard className="relative w-full h-full p-0 overflow-hidden">
      {innerContent}
      {caption && (
        <div className="absolute inset-x-0 bottom-0 z-[3] px-2.5 py-1.5 bg-gradient-to-t from-black/80 via-black/40 to-transparent text-[11px] font-semibold text-white truncate pointer-events-none">
          {caption}
        </div>
      )}
    </GlassCard>
  )
}
