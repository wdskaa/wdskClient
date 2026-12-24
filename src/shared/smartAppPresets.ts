import rawPresets from '../../shared/smart-app-presets.json'
import { processNameKey } from './processUtils'
import type { CoreStatus, TunMode } from './types/telemetry'

export interface SmartAppPreset {
  id: string
  label: string
  executables: string[]
  companions: string[]
  mode: 'scoped' | 'full-intercept'
  domains: string[]
  ipv4Cidrs: string[]
  ipv6Cidrs: string[]
  note: string
}

export const SMART_APP_PRESETS: SmartAppPreset[] = rawPresets as SmartAppPreset[]

export function findSmartAppPreset(processName: string): SmartAppPreset | undefined {
  const key = processNameKey(processName)
  if (!key) return undefined
  return SMART_APP_PRESETS.find((preset) =>
    [...preset.executables, ...preset.companions].some((exe) => processNameKey(exe) === key)
  )
}

export interface TunModeBadgeInfo {
  mode: TunMode
  label: string
  title: string
  className: string
}

export function getTunModeBadge(coreStatus: CoreStatus): TunModeBadgeInfo | null {
  if (coreStatus.state !== 'connected' && coreStatus.state !== 'reloading') {
    return null
  }
  const mode: TunMode =
    coreStatus.tunMode ?? (coreStatus.tunActive ? 'full-intercept' : 'off')

  if (mode === 'scoped') {
    const dnsSuffix = coreStatus.dnsGuardActive ? ' · DNS Guard активен' : ''
    return {
      mode,
      label: 'Scoped TUN (0 мс для игр)',
      title: `FakeIP + целевые CIDR: игровой и прямой трафик идёт напрямую мимо wdsk-tun${dnsSuffix}`,
      className: 'bg-emerald-500/15 text-emerald-300 border-emerald-400/35'
    }
  }
  if (mode === 'full-intercept') {
    const procs = coreStatus.fallbackProcessNames ?? []
    const procHint = procs.length > 0 ? `: ${procs.slice(0, 2).join(', ')}${procs.length > 2 ? '…' : ''}` : ''
    return {
      mode,
      label: `Full TUN (захват по .exe${procHint})`,
      title:
        procs.length > 0
          ? `Включён перехват 0.0.0.0/0 ради процессов: ${procs.join(', ')}`
          : 'Включён перехват 0.0.0.0/0 с фильтрацией по процессам (stack: system)',
      className: 'bg-amber-500/15 text-amber-300 border-amber-400/35'
    }
  }
  if (mode === 'full-system') {
    return {
      mode,
      label: 'Весь ПК (Full TUN)',
      title: 'Весь системный трафик направляется через wdsk-tun (кроме исключений)',
      className: 'bg-cyan-500/15 text-cyan-300 border-cyan-400/35'
    }
  }
  return {
    mode: 'off',
    label: 'Без TUN (PAC / Прокси)',
    title: 'Работает только локальный прокси / PAC без виртуального адаптера',
    className: 'bg-white/8 text-slate-300 border-white/15'
  }
}
