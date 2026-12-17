import type { AppConfig } from '../../shared/types/config'
import { WinHelperBridge } from '../system/WinHelperBridge'

export interface ProcessStateEvent {
  kind: 'game' | 'app'
  processName: string
  active: boolean
}

export class ProcessWatcher {
  private timer: NodeJS.Timeout | null = null
  private activeGameProcess: string | null = null
  private activeAppProcess: string | null = null

  constructor(
    private readonly winHelper: WinHelperBridge,
    private readonly getConfig: () => AppConfig,
    private readonly onStateChange: (ev: ProcessStateEvent) => void
  ) {}

  start(): void {
    this.stop()
    this.timer = setInterval(() => {
      void this.poll()
    }, 3500)
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    this.activeGameProcess = null
    this.activeAppProcess = null
  }

  getActiveGameProcess(): string | null {
    return this.activeGameProcess
  }

  getActiveAppProcess(): string | null {
    return this.activeAppProcess
  }

  isAppOrGameActive(): boolean {
    return Boolean(this.activeGameProcess || this.activeAppProcess)
  }

  async forcePollNow(): Promise<void> {
    await this.poll()
  }

  private async poll(): Promise<void> {
    const cfg = this.getConfig()
    const isFullTun = cfg.network.routingMode === 'tun'

    // 1. Выделенные игры (список в блоке «Игровой сервер») — отслеживаются независимо от обычных приложений
    const gameRules = (cfg.gameRules ?? []).filter((r) => r.enabled)

    // 2. Обычные VPN-приложения (список «Приложения») — авто-TUN только когда не включён полный TUN
    const appRules = isFullTun
      ? []
      : cfg.appTunRules.filter((r) => r.enabled && (r.action ?? 'vpn') === 'vpn' && r.autoActivateTun)

    if (gameRules.length === 0 && appRules.length === 0) {
      if (this.activeGameProcess) {
        const prev = this.activeGameProcess
        this.activeGameProcess = null
        this.onStateChange({ kind: 'game', processName: prev, active: false })
      }
      if (this.activeAppProcess) {
        const prev = this.activeAppProcess
        this.activeAppProcess = null
        this.onStateChange({ kind: 'app', processName: prev, active: false })
      }
      return
    }

    const running = await this.winHelper.listRunningProcessNames()

    // Check games first
    const foundGame = gameRules.find((r) => running.has(r.processName.toLowerCase()))
    if (foundGame && this.activeGameProcess !== foundGame.processName) {
      this.activeGameProcess = foundGame.processName
      this.onStateChange({ kind: 'game', processName: foundGame.processName, active: true })
    } else if (!foundGame && this.activeGameProcess) {
      const prev = this.activeGameProcess
      this.activeGameProcess = null
      this.onStateChange({ kind: 'game', processName: prev, active: false })
    }

    // Check regular apps independently
    const foundApp = appRules.find((r) => running.has(r.processName.toLowerCase()))
    if (foundApp && this.activeAppProcess !== foundApp.processName) {
      this.activeAppProcess = foundApp.processName
      this.onStateChange({ kind: 'app', processName: foundApp.processName, active: true })
    } else if (!foundApp && this.activeAppProcess) {
      const prev = this.activeAppProcess
      this.activeAppProcess = null
      this.onStateChange({ kind: 'app', processName: prev, active: false })
    }
  }
}
