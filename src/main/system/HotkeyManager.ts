import { globalShortcut } from 'electron'
import type { HotkeyAction, HotkeysConfig } from '../../shared/types/config'
import type { HotkeySyncResult } from '../../shared/types/ipc'

const ALL_ACTIONS: HotkeyAction[] = [
  'toggleConnect',
  'nextServer',
  'cycleRoutingMode',
  'toggleWindow',
  'toggleZapret'
]

export class HotkeyManager {
  private lastConfig: HotkeysConfig | null = null
  private lastResult: HotkeySyncResult = { registered: {}, conflicts: {} }
  private recordingPaused = false

  constructor(private readonly onAction: (action: HotkeyAction) => void) {}

  getStatus(): HotkeySyncResult {
    return {
      registered: { ...this.lastResult.registered },
      conflicts: { ...this.lastResult.conflicts }
    }
  }

  setRecordingPaused(paused: boolean): void {
    if (this.recordingPaused === paused) return
    this.recordingPaused = paused
    if (paused) {
      globalShortcut.unregisterAll()
    } else if (this.lastConfig) {
      this.sync(this.lastConfig)
    }
  }

  sync(config: HotkeysConfig): HotkeySyncResult {
    this.lastConfig = {
      enabled: Boolean(config.enabled),
      bindings: { ...config.bindings }
    }

    globalShortcut.unregisterAll()

    const registered: Partial<Record<HotkeyAction, boolean>> = {}
    const conflicts: Partial<Record<HotkeyAction, string>> = {}

    if (!config.enabled || this.recordingPaused) {
      this.lastResult = { registered, conflicts }
      return this.getStatus()
    }

    const usedAccelerators = new Map<string, HotkeyAction>()

    for (const action of ALL_ACTIONS) {
      const accel = String(config.bindings?.[action] ?? '').trim()
      if (!accel) {
        registered[action] = false
        continue
      }

      const norm = accel.toLowerCase()
      if (usedAccelerators.has(norm)) {
        registered[action] = false
        conflicts[action] = 'Комбинация уже назначена на другое действие'
        continue
      }

      try {
        const ok = globalShortcut.register(accel, () => {
          if (!this.recordingPaused) {
            this.onAction(action)
          }
        })
        registered[action] = ok
        if (ok) {
          usedAccelerators.set(norm, action)
        } else {
          conflicts[action] = 'Занято Windows или другим приложением'
        }
      } catch {
        registered[action] = false
        conflicts[action] = 'Некорректная комбинация клавиш'
      }
    }

    this.lastResult = { registered, conflicts }
    return this.getStatus()
  }

  dispose(): void {
    this.recordingPaused = true
    try {
      globalShortcut.unregisterAll()
    } catch {
      // ignore if app shutting down
    }
  }
}
