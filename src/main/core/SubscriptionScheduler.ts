import type { AppConfig } from '../../shared/types/config'
import type { ServerNode } from '../../shared/types/server'
import { fetchSubscription, reconcileConfigAfterServerRefresh } from './SubscriptionParser'
import type { ConfigStore } from '../storage/ConfigStore'

const CHECK_INTERVAL_MS = 15 * 60_000
const INITIAL_DELAY_MS = 30_000

export class SubscriptionScheduler {
  private initTimer: NodeJS.Timeout | null = null
  private intervalTimer: NodeJS.Timeout | null = null
  private running = false
  private stopped = false

  constructor(
    private readonly store: ConfigStore,
    private readonly onUpdated: (servers: ServerNode[], config: AppConfig) => void,
    private readonly getActiveProxyPort?: () => number | undefined
  ) {}

  start(): void {
    if (this.initTimer || this.intervalTimer) return
    this.stopped = false
    this.initTimer = setTimeout(() => {
      this.initTimer = null
      void this.checkDueSubscriptions()
    }, INITIAL_DELAY_MS)
    this.intervalTimer = setInterval(() => {
      void this.checkDueSubscriptions()
    }, CHECK_INTERVAL_MS)
  }

  stop(): void {
    this.stopped = true
    if (this.initTimer) {
      clearTimeout(this.initTimer)
      this.initTimer = null
    }
    if (this.intervalTimer) {
      clearInterval(this.intervalTimer)
      this.intervalTimer = null
    }
  }

  async checkDueSubscriptions(): Promise<number> {
    if (this.running) return 0
    this.running = true
    let refreshedCount = 0

    try {
      const now = Date.now()
      const initialCfg = this.store.getConfig()
      const dueSubs = initialCfg.subscriptions.filter((sub) => {
        if (sub.url.startsWith('manual://')) return false
        if (!sub.autoUpdateHours || sub.autoUpdateHours <= 0) return false
        const intervalMs = sub.autoUpdateHours * 3600_000
        return now - (sub.updatedAt || 0) >= intervalMs
      })

      if (dueSubs.length === 0) return 0

      for (const sub of dueSubs) {
        if (this.stopped) break
        try {
          const fetched = await fetchSubscription(
            sub.url,
            sub.id,
            sub.name,
            this.getActiveProxyPort?.()
          )
          if (this.stopped) break
          // Re-read fresh state after each async network call
          const freshCfg = this.store.getConfig()
          if (!freshCfg.subscriptions.some((s) => s.id === sub.id)) continue

          const updatedSubs = freshCfg.subscriptions.map((s) => (s.id === sub.id ? fetched.meta : s))
          const freshServers = this.store.getServers()
          const nextServers = [
            ...freshServers.filter((n) => n.subscriptionId !== sub.id),
            ...fetched.servers
          ]
          this.store.setServers(nextServers)

          const reconciled = reconcileConfigAfterServerRefresh(
            freshCfg,
            freshServers,
            nextServers,
            new Set([sub.id])
          )
          const nextCfg = this.store.patchConfig({
            subscriptions: updatedSubs,
            serverGroups: reconciled.serverGroups,
            serverCustomizations: reconciled.serverCustomizations,
            activeMainServerId: reconciled.activeMainServerId,
            defaultGameServerId: reconciled.defaultGameServerId
          })
          this.onUpdated(nextServers, nextCfg)
          refreshedCount += 1
        } catch {
          // Keep cached servers if provider temporarily unreachable
        }
      }

      return refreshedCount
    } finally {
      this.running = false
    }
  }
}
