import { useCallback, useEffect, useRef } from 'react'
import type React from 'react'
import type { RectSnapshot } from '../../shared/types/layout'

export function isInspectorBlockedTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return Boolean(target.closest('input, textarea, select, [contenteditable="true"], [data-no-inspector]'))
}

export function getRectSnapshot(el: HTMLElement): RectSnapshot {
  const r = el.getBoundingClientRect()
  return {
    left: r.left,
    top: r.top,
    right: r.right,
    bottom: r.bottom,
    width: r.width,
    height: r.height
  }
}

export interface ClickOrInspectHandlers {
  onClick: (e: React.MouseEvent<HTMLElement>) => void
  onDoubleClick: (e: React.MouseEvent<HTMLElement>) => void
  onContextMenu: (e: React.MouseEvent<HTMLElement>) => void
}

/**
 * Splits single-click action from double-click (and right-click) Inspector Popover
 * without firing the single-click action when the user double-clicks a button/server.
 */
export function useClickOrInspect(
  onSingleClick: () => void,
  onInspect: (anchor: RectSnapshot) => void,
  options?: { disabled?: boolean; delayMs?: number }
): ClickOrInspectHandlers {
  const timerRef = useRef<number | null>(null)
  const delayMs = options?.delayMs ?? 240
  const disabled = options?.disabled ?? false

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    if (disabled && timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [disabled])

  const onClick = useCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      if (disabled || e.button !== 0) return
      if (isInspectorBlockedTarget(e.target)) return
      if (e.detail > 1) {
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current)
          timerRef.current = null
        }
        return
      }
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
      }
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null
        onSingleClick()
      }, delayMs)
    },
    [disabled, onSingleClick, delayMs]
  )

  const onDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      if (isInspectorBlockedTarget(e.target)) return
      e.preventDefault()
      e.stopPropagation()
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
      onInspect(getRectSnapshot(e.currentTarget))
    },
    [onInspect]
  )

  const onContextMenu = useCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      if (isInspectorBlockedTarget(e.target)) return
      e.preventDefault()
      e.stopPropagation()
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
      onInspect(getRectSnapshot(e.currentTarget))
    },
    [onInspect]
  )

  return { onClick, onDoubleClick, onContextMenu }
}
