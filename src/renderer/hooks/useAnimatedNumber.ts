import { useEffect, useRef, useState } from 'react'
import { useAppStore } from '../store/useAppStore'

const MIN_FRAME_INTERVAL_MS = 32 // ~30 FPS cap prevents 400+ React re-renders/sec on 240-425Hz displays

export function useAnimatedNumber(target: number, durationMs = 240): number {
  const animEnabled = useAppStore((s) => s.config.theme.animations?.enabled !== false)
  const [display, setDisplay] = useState(target)
  const currentRef = useRef(target)

  useEffect(() => {
    if (!Number.isFinite(target)) return
    const unfocused = typeof document.hasFocus === 'function' && !document.hasFocus()
    if (
      document.hidden ||
      unfocused ||
      !animEnabled ||
      durationMs <= 0 ||
      Math.abs(target - currentRef.current) < 0.01
    ) {
      currentRef.current = target
      setDisplay(target)
      return
    }

    const from = currentRef.current
    const diff = target - from
    const start = performance.now()
    let lastEmitAt = 0
    let rafId = 0

    const step = (now: number): void => {
      const t = Math.min(1, (now - start) / durationMs)
      if (t >= 1) {
        currentRef.current = target
        setDisplay(target)
        return
      }
      if (now - lastEmitAt >= MIN_FRAME_INTERVAL_MS) {
        lastEmitAt = now
        const eased = 1 - Math.pow(1 - t, 3) // easeOutCubic
        const next = from + diff * eased
        currentRef.current = next
        setDisplay(next)
      }
      rafId = window.requestAnimationFrame(step)
    }

    rafId = window.requestAnimationFrame(step)
    return () => {
      window.cancelAnimationFrame(rafId)
    }
  }, [target, durationMs, animEnabled])

  return display
}
