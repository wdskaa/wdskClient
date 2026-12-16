import type { AppConfig } from '../../shared/types/config'
import { WinHelperBridge } from '../system/WinHelperBridge'

export class ProcessWatcher {
  private timer: NodeJS.Timeout | null = null
  private activeGameProcess: string | null = null

  constructor(
    private readonly winHelper: WinHelperBridge,
    private readonly getConfig: () => AppConfig,
    private readonly onGameStateChange: (processName: string, active: boolean) => void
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
  }

  getActiveGameProcess(): string | null {
    return this.activeGameProcess
  }

  private async poll(): Promise<void> {
    const cfg = this.getConfig()
    if (cfg.network.routingMode === 'tun') return
    const autoRules = cfg.appTunRules.filter(
      (r) => r.enabled && (r.action ?? 'vpn') === 'vpn' && r.autoActivateTun
    )
    if (autoRules.length === 0) {
      if (this.activeGameProcess) {
        const prev = this.activeGameProcess
        this.activeGameProcess = null
        this.onGameStateChange(prev, false)
      }
      return
    }

    const running = await this.winHelper.listRunningProcessNames()
    const found = autoRules.find((r) => running.has(r.processName.toLowerCase()))

    if (found && this.activeGameProcess !== found.processName) {
      this.activeGameProcess = found.processName
      this.onGameStateChange(found.processName, true)
    } else if (!found && this.activeGameProcess) {
      const prev = this.activeGameProcess
      this.activeGameProcess = null
      this.onGameStateChange(prev, false)
    }
  }
}
