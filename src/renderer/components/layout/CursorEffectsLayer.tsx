import React, { useEffect, useRef } from 'react'
import { DEFAULT_CURSOR_EFFECTS } from '../../../shared/constants'
import { useAppStore } from '../../store/useAppStore'
import { CursorEffectsEngine } from '../../services/cursorEffectsEngine'

export const CursorEffectsLayer: React.FC = () => {
  const cfg = useAppStore((s) => s.config.theme.cursorEffects ?? DEFAULT_CURSOR_EFFECTS)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const engineRef = useRef<CursorEffectsEngine | null>(null)
  const latestCfgRef = useRef(cfg)
  latestCfgRef.current = cfg

  // Mount/unmount Canvas engine strictly when enabled toggles
  useEffect(() => {
    if (!cfg.enabled) return
    const canvas = canvasRef.current
    if (!canvas) return

    const engine = new CursorEffectsEngine(canvas, latestCfgRef.current, document.hidden)
    engineRef.current = engine

    const onPointerMove = (e: PointerEvent): void => {
      engine.onPointerMove(e.clientX, e.clientY)
    }
    const onPointerDown = (e: PointerEvent): void => {
      if (e.button === 0) {
        engine.onPointerDown(e.clientX, e.clientY)
      }
    }
    const onLeave = (): void => engine.onPointerLeave()
    const onDocVis = (): void => engine.setSuspended(document.hidden)

    let resizeTimer: number | null = null
    const onResize = (): void => {
      if (resizeTimer !== null) window.clearTimeout(resizeTimer)
      resizeTimer = window.setTimeout(() => {
        resizeTimer = null
        engine.syncCanvasSize()
      }, 90)
    }

    window.addEventListener('pointermove', onPointerMove, { passive: true })
    window.addEventListener('pointerdown', onPointerDown, { passive: true })
    window.addEventListener('blur', onLeave)
    window.addEventListener('resize', onResize, { passive: true })
    document.addEventListener('mouseleave', onLeave)
    document.addEventListener('visibilitychange', onDocVis)
    const offWinVis = window.wdsk.onEvent('window:visibility', ({ hidden }) => {
      engine.setSuspended(hidden)
    })

    return () => {
      if (resizeTimer !== null) window.clearTimeout(resizeTimer)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('blur', onLeave)
      window.removeEventListener('resize', onResize)
      document.removeEventListener('mouseleave', onLeave)
      document.removeEventListener('visibilitychange', onDocVis)
      offWinVis()
      engine.destroy()
      engineRef.current = null
    }
  }, [cfg.enabled])

  // Imperatively push slider/mode updates without tearing down Canvas or GPU backing store
  useEffect(() => {
    if (!cfg.enabled) return
    engineRef.current?.updateConfig(cfg)
  }, [cfg])

  if (!cfg.enabled) return null

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={`fixed inset-0 w-full h-full pointer-events-none select-none ${
        cfg.layer === 'over-ui' ? 'z-[80]' : 'z-[2]'
      }`}
    />
  )
}
