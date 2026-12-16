import { useEffect, useRef, useState } from 'react'
import { useAppStore } from '../store/useAppStore'

export function useAnimatedNumber(target: number, durationMs = 240): number {
  const animEnabled = useAppStore((s) => s.config.theme.animations?.enabled !== false)
  const [display, setDisplay] = useState(target)
  const currentRef = useRef(target)

  useEffect(() => {
    if (!Number.isFinite(target)) return
    if (document.hidden || !animEnabled || durationMs <= 0 || Math.abs(target - currentRef.current) < 0.01) {
      currentRef.current = target
      setDisplay(target)
      return
    }

    const from = currentRef.current
    const diff = target - from
    const start = performance.now()
    let rafId = 0

    const step = (now: number): void => {
      const t = Math.min(1, (now - start) / durationMs)
      const eased = 1 - Math.pow(1 - t, 3) // easeOutCubic
      const next = from + diff * eased
      currentRef.current = next
      setDisplay(next)
      if (t < 1) {
        rafId = window.requestAnimationFrame(step)
      } else {
        currentRef.current = target
        setDisplay(target)
      }
    }

    rafId = window.requestAnimationFrame(step)
    return () => {
      window.cancelAnimationFrame(rafId)
    }
  }, [target, durationMs, animEnabled])

  return display
}
