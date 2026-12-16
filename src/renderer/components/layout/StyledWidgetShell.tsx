import React from 'react'
import type { EditableTabId, WidgetInstance } from '../../../shared/types/layout'
import { useAppStore } from '../../store/useAppStore'
import { getRectSnapshot, isInspectorBlockedTarget } from '../../hooks/useClickOrInspect'

function hexToRgbString(hex: string): string | null {
  const clean = hex.trim().replace(/^#/, '')
  const normalized =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean
  if (!/^[0-9a-fA-F]{6}$/.test(normalized)) return null
  const n = parseInt(normalized, 16)
  return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`
}

export function buildWidgetInlineStyles(widget: WidgetInstance): React.CSSProperties {
  const s = widget.style
  if (!s) return {}
  const vars: Record<string, string | number> = {}

  if (s.accentColor) {
    const rgb = hexToRgbString(s.accentColor)
    if (rgb) {
      vars['--acc'] = s.accentColor
      vars['--acc-rgb'] = rgb
    }
  }
  if (s.bgColor) {
    const rgb = hexToRgbString(s.bgColor)
    if (rgb) {
      const alpha = typeof s.bgOpacity === 'number' ? Math.max(0, Math.min(100, s.bgOpacity)) / 100 : 0.62
      vars['--w-bg'] = `rgba(${rgb}, ${alpha.toFixed(2)})`
    }
  } else if (typeof s.bgOpacity === 'number') {
    const alpha = Math.max(0, Math.min(100, s.bgOpacity)) / 100
    vars['--w-bg'] = `rgba(12, 16, 28, ${alpha.toFixed(2)})`
  }
  if (typeof s.borderRadius === 'number') {
    vars['--w-radius'] = `${s.borderRadius}px`
  }
  if (s.textColor) {
    vars['--w-text'] = s.textColor
  }

  return vars as React.CSSProperties
}

interface Props {
  tabId: EditableTabId
  widget: WidgetInstance
  className?: string
  enableDoubleClickInspect?: boolean
  applyFlowFontZoom?: boolean
  children: React.ReactNode
}

export const StyledWidgetShell: React.FC<Props> = ({
  tabId,
  widget,
  className = '',
  enableDoubleClickInspect = true,
  applyFlowFontZoom = false,
  children
}) => {
  const openInspector = useAppStore((s) => s.openInspector)
  const styleVars = buildWidgetInlineStyles(widget)
  const isFrameless = Boolean(widget.style?.frameless)
  const hasCustomText = Boolean(widget.style?.textColor)
  const hasCustomBg = Boolean(widget.style?.bgColor || typeof widget.style?.bgOpacity === 'number')
  const hasCustomRadius = typeof widget.style?.borderRadius === 'number'
  const flowFontZoom = applyFlowFontZoom ? (widget.style?.fontScale ?? 1) : 1

  const handleInspect = (e: React.MouseEvent<HTMLDivElement>): void => {
    if (!enableDoubleClickInspect) return
    if (isInspectorBlockedTarget(e.target)) return
    e.stopPropagation()
    openInspector({
      kind: 'widget',
      tabId,
      widgetId: widget.id,
      anchor: getRectSnapshot(e.currentTarget)
    })
  }

  const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>): void => {
    if (!enableDoubleClickInspect) return
    if (isInspectorBlockedTarget(e.target)) return
    e.preventDefault()
    e.stopPropagation()
    openInspector({
      kind: 'widget',
      tabId,
      widgetId: widget.id,
      anchor: getRectSnapshot(e.currentTarget)
    })
  }

  return (
    <div
      style={styleVars}
      data-custom-text={hasCustomText ? 'true' : undefined}
      data-custom-bg={hasCustomBg ? 'true' : undefined}
      data-custom-radius={hasCustomRadius ? 'true' : undefined}
      onDoubleClick={handleInspect}
      onContextMenu={handleContextMenu}
      className={`wdsk-styled-widget ${isFrameless ? 'wdsk-frameless' : ''} ${className}`}
    >
      {flowFontZoom !== 1 ? (
        <div className="w-full h-full" style={{ zoom: flowFontZoom }}>
          {children}
        </div>
      ) : (
        children
      )}
    </div>
  )
}
