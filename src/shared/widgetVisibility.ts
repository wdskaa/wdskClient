import type { WidgetVpnVisibility } from './types/layout'
import type { ConnectionState } from './types/telemetry'

export type WidgetVisibilityRenderMode = 'visible' | 'ghost' | 'hidden'

export interface WidgetVpnVisibilityResult {
  mode: WidgetVisibilityRenderMode
  effectiveVpnOn: boolean
  badgeLabel: 'Только ON' | 'Только OFF' | null
}

/**
 * Resolves stable VPN active boolean for widget visibility & dual media transitions:
 * - connected / reloading -> true (prevents flicker during hot-swap or TUN reload)
 * - disconnected / error  -> false
 * - connecting            -> holds previousVpnOn (default false)
 */
export function resolveEffectiveVpnOn(
  state: ConnectionState,
  previousVpnOn = false
): boolean {
  if (state === 'connected' || state === 'reloading') return true
  if (state === 'connecting') return previousVpnOn
  return false
}

/**
 * Toggles showWhenDisconnected / showWhenConnected while enforcing the invariant that
 * at least one state stays enabled (turning off the last active flag enables the opposite one).
 */
export function toggleVpnVisibilityFlag(
  current: WidgetVpnVisibility | undefined,
  field: 'showWhenDisconnected' | 'showWhenConnected',
  nextValue: boolean
): WidgetVpnVisibility {
  const base: WidgetVpnVisibility = current ?? {
    enabled: true,
    showWhenDisconnected: true,
    showWhenConnected: true
  }
  const updated: WidgetVpnVisibility = { ...base, enabled: true, [field]: nextValue }
  if (!updated.showWhenDisconnected && !updated.showWhenConnected) {
    const other = field === 'showWhenDisconnected' ? 'showWhenConnected' : 'showWhenDisconnected'
    updated[other] = true
  }
  return updated
}

/**
 * Resolves how a widget should be rendered for the current VPN connection state.
 */
export function resolveWidgetVpnVisibility(params: {
  rule: WidgetVpnVisibility | undefined
  coreState: ConnectionState
  previousVpnOn?: boolean
  editMode: boolean
  isBeingInspected: boolean
}): WidgetVpnVisibilityResult {
  const effectiveVpnOn = resolveEffectiveVpnOn(params.coreState, params.previousVpnOn)
  const rule = params.rule

  if (!rule?.enabled) {
    return { mode: 'visible', effectiveVpnOn, badgeLabel: null }
  }

  const badgeLabel: 'Только ON' | 'Только OFF' | null =
    rule.showWhenConnected && !rule.showWhenDisconnected
      ? 'Только ON'
      : !rule.showWhenConnected && rule.showWhenDisconnected
        ? 'Только OFF'
        : null

  const shouldShow = effectiveVpnOn ? rule.showWhenConnected : rule.showWhenDisconnected
  if (shouldShow) {
    return { mode: 'visible', effectiveVpnOn, badgeLabel }
  }

  // In layout editor OR while the widget's inspector is open, render as semi-transparent ghost
  return {
    mode: params.editMode || params.isBeingInspected ? 'ghost' : 'hidden',
    effectiveVpnOn,
    badgeLabel
  }
}
