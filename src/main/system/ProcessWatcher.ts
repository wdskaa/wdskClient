import type { AppConfig } from '../../shared/types/config'
import { normalizeProcessName, processNameKey } from '../../shared/processUtils'
import { WinHelperBridge } from '../system/WinHelperBridge'

export interface ProcessStateEvent {
  kind: 'game' | 'app'
  processName: string
  active: boolean
}

export interface ProcessPollSnapshot {
  activeGame: string | null
  activeApps: string[]
}

export interface ProcessReconcileState {
  hasActiveGame: boolean
  hasActiveApp: boolean
  activeGame: string | null
  activeApps: string[]
}

export interface SyncNowOptions {
  /** Suppress `kind: 'app'` edge callbacks (used immediately before an explicit reload). */
  silentApps?: boolean
  /** Suppress both `game` and `app` edge callbacks. */
  silent?: boolean
}

export class ProcessWatcher {
  private timer: NodeJS.Timeout | null = null
  private activeGameProcess: string | null = null
  private activeAppProcesses = new Map<string, string>()
  private pollInFlight: Promise<ProcessPollSnapshot> | null = null

  constructor(
    private readonly winHelper: WinHelperBridge,
    private readonly getConfig: () => AppConfig,
    private readonly onStateChange: (ev: ProcessStateEvent) => void,
    private readonly onReconcile?: (state: ProcessReconcileState) => void
  ) {}

  start(): void {
    this.stop()
    this.timer = setInterval(() => {
      if (this.pollInFlight) return
      void this.pollInternal({ silent: false, silentApps: false, allowReconcile: true })
    }, 3500)
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    this.activeGameProcess = null
    this.activeAppProcesses.clear()
  }

  getActiveGameProcess(): string | null {
    return this.activeGameProcess
  }

  getActiveAppProcess(): string | null {
    const first = this.activeAppProcesses.values().next()
    return first.done ? null : first.value
  }

  getActiveAppProcesses(): string[] {
    return Array.from(this.activeAppProcesses.values())
  }

  isAppOrGameActive(): boolean {
    return Boolean(this.activeGameProcess || this.activeAppProcesses.size > 0)
  }

  async forcePollNow(): Promise<ProcessPollSnapshot> {
    return this.syncNow()
  }

  async syncNow(opts?: SyncNowOptions): Promise<ProcessPollSnapshot> {
    // Wait for any stale in-flight poll to finish so we always evaluate the latest config
    while (this.pollInFlight) {
      await this.pollInFlight.catch(() => undefined)
    }
    const silent = Boolean(opts?.silent)
    const silentApps = silent || Boolean(opts?.silentApps)
    return this.pollInternal({
      silent,
      silentApps,
      allowReconcile: !silent && !silentApps
    })
  }

  private buildSnapshot(): ProcessPollSnapshot {
    return {
      activeGame: this.activeGameProcess,
      activeApps: Array.from(this.activeAppProcesses.values())
    }
  }

  private async pollInternal(opts: {
    silent: boolean
    silentApps: boolean
    allowReconcile: boolean
  }): Promise<ProcessPollSnapshot> {
    const run = (async (): Promise<ProcessPollSnapshot> => {
      const cfg = this.getConfig()
      const isFullTun = cfg.network.routingMode === 'tun'

      // 1. Выделенные игры (список в блоке «Игровой сервер») — отслеживаются независимо от обычных приложений
      const gameRules = (cfg.gameRules ?? []).filter(
        (r) => r.enabled && normalizeProcessName(r.processName).length > 0
      )

      // 2. Обычные VPN-приложения (список «Приложения») — авто-TUN только когда не включён полный TUN
      const appRules = isFullTun
        ? []
        : cfg.appTunRules.filter(
            (r) =>
              r.enabled &&
              (r.action ?? 'vpn') === 'vpn' &&
              r.autoActivateTun !== false &&
              normalizeProcessName(r.processName).length > 0
          )

      let hadEdgeEvent = false

      if (gameRules.length === 0 && appRules.length === 0) {
        if (this.activeGameProcess) {
          const prev = this.activeGameProcess
          this.activeGameProcess = null
          if (!opts.silent) {
            hadEdgeEvent = true
            this.onStateChange({ kind: 'game', processName: prev, active: false })
          }
        }
        if (this.activeAppProcesses.size > 0) {
          const prevApps = Array.from(this.activeAppProcesses.values())
          this.activeAppProcesses.clear()
          if (!opts.silentApps) {
            hadEdgeEvent = true
            for (const prev of prevApps) {
              this.onStateChange({ kind: 'app', processName: prev, active: false })
            }
          }
        }
        if (!hadEdgeEvent && opts.allowReconcile) {
          this.onReconcile?.({
            hasActiveGame: false,
            hasActiveApp: false,
            activeGame: null,
            activeApps: []
          })
        }
        return this.buildSnapshot()
      }

      const running = await this.winHelper.listRunningProcessNames()
      // Guard against transient tasklist.exe failure/timeout returning an empty set
      if (running.size === 0) {
        return this.buildSnapshot()
      }

      // Check games first
      const foundGame = gameRules.find((r) => running.has(processNameKey(r.processName)))
      const nextGame = foundGame ? normalizeProcessName(foundGame.processName) : null
      const prevGameKey = this.activeGameProcess ? processNameKey(this.activeGameProcess) : ''
      const nextGameKey = nextGame ? processNameKey(nextGame) : ''

      if (nextGame && prevGameKey !== nextGameKey) {
        this.activeGameProcess = nextGame
        if (!opts.silent) {
          hadEdgeEvent = true
          this.onStateChange({ kind: 'game', processName: nextGame, active: true })
        }
      } else if (!nextGame && this.activeGameProcess) {
        const prev = this.activeGameProcess
        this.activeGameProcess = null
        if (!opts.silent) {
          hadEdgeEvent = true
          this.onStateChange({ kind: 'game', processName: prev, active: false })
        }
      }

      // Check all regular VPN apps independently
      const nextApps = new Map<string, string>()
      for (const r of appRules) {
        const norm = normalizeProcessName(r.processName)
        const key = norm.toLowerCase()
        if (key && running.has(key) && !nextApps.has(key)) {
          nextApps.set(key, norm)
        }
      }

      const addedApps: string[] = []
      const removedApps: string[] = []
      for (const [key, name] of nextApps) {
        if (!this.activeAppProcesses.has(key)) {
          addedApps.push(name)
        }
      }
      for (const [key, prevName] of this.activeAppProcesses) {
        if (!nextApps.has(key)) {
          removedApps.push(prevName)
        }
      }

      this.activeAppProcesses = nextApps

      if (!opts.silentApps) {
        for (const name of addedApps) {
          hadEdgeEvent = true
          this.onStateChange({ kind: 'app', processName: name, active: true })
        }
        for (const prev of removedApps) {
          hadEdgeEvent = true
          this.onStateChange({ kind: 'app', processName: prev, active: false })
        }
      }

      const snap = this.buildSnapshot()
      if (!hadEdgeEvent && opts.allowReconcile) {
        this.onReconcile?.({
          hasActiveGame: Boolean(snap.activeGame),
          hasActiveApp: snap.activeApps.length > 0,
          activeGame: snap.activeGame,
          activeApps: snap.activeApps
        })
      }

      return snap
    })()

    this.pollInFlight = run
    try {
      return await run
    } finally {
      if (this.pollInFlight === run) {
        this.pollInFlight = null
      }
    }
  }
}
