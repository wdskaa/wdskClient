import React, { useLayoutEffect, useRef, useState } from 'react'

export interface SegmentedOption<T extends string> {
  id: T
  label: string
}

interface Props<T extends string> {
  options: Array<SegmentedOption<T>>
  value: T
  onChange: (value: T) => void
  className?: string
  buttonClassName?: string
}

export function SlidingSegmentedControl<T extends string>({
  options,
  value,
  onChange,
  className = '',
  buttonClassName = ''
}: Props<T>): React.ReactElement {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const itemRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const [pill, setPill] = useState<{ left: number; top: number; width: number; height: number } | null>(
    null
  )
  const [animated, setAnimated] = useState(false)
  const valueRef = useRef(value)
  valueRef.current = value

  const measure = (): void => {
    const btn = itemRefs.current[valueRef.current]
    if (!btn) return
    const next = {
      left: btn.offsetLeft,
      top: btn.offsetTop,
      width: btn.offsetWidth,
      height: btn.offsetHeight
    }
    setPill((prev) =>
      prev &&
      prev.left === next.left &&
      prev.top === next.top &&
      prev.width === next.width &&
      prev.height === next.height
        ? prev
        : next
    )
  }

  useLayoutEffect(() => {
    measure()
    if (!animated) {
      const raf = window.requestAnimationFrame(() => setAnimated(true))
      return () => window.cancelAnimationFrame(raf)
    }
    return undefined
  }, [value, options.length])

  useLayoutEffect(() => {
    const el = containerRef.current
    if (!el) return
    const ro = new ResizeObserver(() => measure())
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  return (
    <div
      ref={containerRef}
      className={`relative grid gap-1 p-1 rounded-xl bg-black/35 border border-white/10 ${className}`}
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
    >
      {pill && (
        <div
          aria-hidden="true"
          style={{
            transform: `translate3d(${pill.left}px, ${pill.top}px, 0)`,
            width: pill.width,
            height: pill.height
          }}
          className={`pointer-events-none absolute left-0 top-0 rounded-lg bg-[rgba(var(--acc-rgb),0.26)] border border-[rgba(var(--acc-rgb),0.65)] shadow-[0_0_16px_-4px_rgba(var(--acc-rgb),0.55)] ${
            animated ? 'transition-[transform,width,height] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)]' : ''
          }`}
        />
      )}

      {options.map((opt) => {
        const active = opt.id === value
        return (
          <button
            key={opt.id}
            ref={(node) => {
              itemRefs.current[opt.id] = node
            }}
            type="button"
            onClick={() => onChange(opt.id)}
            className={`relative z-10 px-2 py-1.5 rounded-lg text-[11px] font-medium text-center truncate cursor-pointer transition-colors duration-150 ${
              active ? 'text-white font-semibold' : 'text-slate-400 hover:text-slate-100'
            } ${buttonClassName}`}
          >
            {opt.label}
          </button>
        )
      })}
    </div>
  )
}
