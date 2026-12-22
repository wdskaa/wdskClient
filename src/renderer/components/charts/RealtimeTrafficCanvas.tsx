import React, { useEffect, useRef, useState } from 'react'
import { useTelemetryStore } from '../../store/useTelemetryStore'

interface Props {
  accentKey?: string
}

export const RealtimeTrafficCanvas: React.FC<Props> = ({ accentKey }) => {
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const accentCacheRef = useRef<{ acc: string; accRgb: string }>({
    acc: '#22d3ee',
    accRgb: '34, 211, 238'
  })
  const history = useTelemetryStore((s) => s.history)
  const [size, setSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 })

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const cs = getComputedStyle(canvas)
    const acc = cs.getPropertyValue('--acc').trim()
    const accRgb = cs.getPropertyValue('--acc-rgb').trim()
    if (acc || accRgb) {
      accentCacheRef.current = {
        acc: acc || '#22d3ee',
        accRgb: accRgb || '34, 211, 238'
      }
    }
  }, [accentKey])

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect
      if (!r) return
      const w = Math.floor(r.width)
      const h = Math.floor(r.height)
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }))
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    const { w, h } = size
    if (!canvas || w < 10 || h < 10) return

    const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
    const targetW = Math.max(1, Math.floor(w * dpr))
    const targetH = Math.max(1, Math.floor(h * dpr))
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW
      canvas.height = targetH
    }
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)

    // Adaptive horizontal grid lines for any height
    const gridCount = h < 44 ? 1 : h < 84 ? 2 : 3
    ctx.strokeStyle = 'rgba(255,255,255,0.06)'
    ctx.lineWidth = 1
    for (let i = 1; i <= gridCount; i++) {
      const y = Math.round((h / (gridCount + 1)) * i) + 0.5
      ctx.beginPath()
      ctx.moveTo(0, y)
      ctx.lineTo(w, y)
      ctx.stroke()
    }

    const pts = history.length >= 2 ? history : Array.from({ length: 24 }, () => ({ downBps: 0, upBps: 0 }))
    const maxBps = Math.max(125_000, ...pts.map((p) => Math.max(p.downBps, p.upBps)))

    // Use cached per-widget Inspector color or live root Ambilight var without per-tick getComputedStyle
    const rootStyle = document.documentElement.style
    const acc = accentKey
      ? accentCacheRef.current.acc
      : rootStyle.getPropertyValue('--acc').trim() || accentCacheRef.current.acc
    const accRgb = accentKey
      ? accentCacheRef.current.accRgb
      : rootStyle.getPropertyValue('--acc-rgb').trim() || accentCacheRef.current.accRgb

    const padTop = Math.min(8, Math.max(3, h * 0.1))
    const padBottom = Math.min(6, Math.max(2, h * 0.08))
    const usableH = Math.max(4, h - padTop - padBottom)

    const drawSeries = (values: number[], stroke: string, fillTop: string): void => {
      const stepX = w / Math.max(1, values.length - 1)
      ctx.beginPath()
      values.forEach((v, i) => {
        const x = i * stepX
        const y = h - padBottom - (v / maxBps) * usableH
        if (i === 0) ctx.moveTo(x, y)
        else ctx.lineTo(x, y)
      })
      ctx.strokeStyle = stroke
      ctx.lineWidth = h < 42 ? 1.5 : 2
      ctx.lineJoin = 'round'
      ctx.stroke()

      ctx.lineTo(w, h)
      ctx.lineTo(0, h)
      ctx.closePath()
      const grad = ctx.createLinearGradient(0, padTop, 0, h)
      grad.addColorStop(0, fillTop)
      grad.addColorStop(1, 'rgba(0,0,0,0)')
      ctx.fillStyle = grad
      ctx.fill()
    }

    drawSeries(
      pts.map((p) => p.upBps),
      'rgba(192, 132, 252, 0.85)',
      'rgba(192, 132, 252, 0.16)'
    )
    drawSeries(
      pts.map((p) => p.downBps),
      acc,
      `rgba(${accRgb}, 0.24)`
    )
  }, [history, size, accentKey])

  return (
    <div ref={wrapRef} className="w-full h-full min-h-[24px] relative overflow-hidden">
      <canvas ref={canvasRef} className="absolute inset-0 w-full h-full block rounded-lg" />
    </div>
  )
}
