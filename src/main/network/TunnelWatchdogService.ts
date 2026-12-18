import http from 'http'
import { powerMonitor } from 'electron'
import type { AppConfig } from '../../shared/types/config'
import type { AppNoticePayload } from '../../shared/types/ipc'
import type { ServerNode } from '../../shared/types/server'
import type { CoreStatus } from '../../shared/types/telemetry'
import type { AppLogger } from '../system/AppLogger'

const CHECK_INTERVAL_MS = 20_000
const PROBE_TIMEOUT_MS = 5_000
const RESUME_DELAY_MS = 2_500
const FAILURE_THRESHOLD = 3
const COOLDOWN_TTL_MS = 10 * 60_000

export interface WatchdogDeps {
  getConfig: () => AppConfig
  getServers: () => ServerNode[]
  getStatus: () => CoreStatus
  selectAndReconnect: (serverId: string) => Promise<CoreStatus>
  reconnectCurrent: () => Promise<CoreStatus>
  emitNotice: (notice: AppNoticePayload) => void
  probeFn?: (mixedPort: number) => Promise<boolean>
  logger?: AppLogger
}

export function defaultProxyProbe(mixedPort: number): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: mixedPort,
        method: 'GET',
        path: 'http://cp.cloudflare.com/generate_204',
        headers: {
          Host: 'cp.cloudflare.com',
          Connection: 'close'
        },
        timeout: PROBE_TIMEOUT_MS
      },
      (res) => {
        res.resume()
        const ok = (res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 400
        resolve(ok)
      }
    )
    req.once('timeout', () => {
      req.destroy()
      resolve(false)
    })
    req.once('error', () => resolve(false))
    req.end()
  })
}

export class TunnelWatchdogService {
  private timer: NodeJS.Timeout | null = null
  private resumeTimer: NodeJS.Timeout | null = null
  private epoch = 0
  private consecutiveFailures = 0
  private retriedSameServer = false
  private checking = false
  private reconnecting = false
  private sleeping = false
  private wasConnectedBeforeSleep = false
  private suppressedReasons = new Set<string>()
  private failedCooldown = new Map<string, number>()
  private boundSuspend: (() => void) | null = null
  private boundResume: (() => void) | null = null

  constructor(private readonly deps: WatchdogDeps) {}

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => {
      void this.tick()
    }, CHECK_INTERVAL_MS)

    this.boundSuspend = () => {
      this.sleeping = true
      this.wasConnectedBeforeSleep = this.deps.getStatus().state === 'connected'
      this.consecutiveFailures = 0
      this.epoch += 1
      if (this.resumeTimer) {
        clearTimeout(this.resumeTimer)
        this.resumeTimer = null
      }
    }

    this.boundResume = () => {
      this.sleeping = false
      const shouldRecover = this.wasConnectedBeforeSleep
      this.wasConnectedBeforeSleep = false
      if (!shouldRecover) return
      const resumeEpoch = this.epoch
      this.resumeTimer = setTimeout(() => {
        this.resumeTimer = null
        void this.handleResumeRecovery(resumeEpoch)
      }, RESUME_DELAY_MS)
    }

    try {
      powerMonitor.on('suspend', this.boundSuspend)
      powerMonitor.on('resume', this.boundResume)
    } catch {
      // ignore in unit tests outside Electron app lifecycle
    }
  }

  stop(): void {
    this.epoch += 1
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    if (this.resumeTimer) {
      clearTimeout(this.resumeTimer)
      this.resumeTimer = null
    }
    try {
      if (this.boundSuspend) powerMonitor.removeListener('suspend', this.boundSuspend)
      if (this.boundResume) powerMonitor.removeListener('resume', this.boundResume)
    } catch {
      // ignore
    }
    this.boundSuspend = null
    this.boundResume = null
  }

  bumpEpoch(): void {
    this.epoch += 1
    this.consecutiveFailures = 0
    this.retriedSameServer = false
    this.wasConnectedBeforeSleep = false
  }

  onStatusChanged(status: CoreStatus): void {
    if (status.state === 'disconnected') {
      if (!this.reconnecting) {
        this.bumpEpoch()
      }
    } else if (status.state === 'connected') {
      this.consecutiveFailures = 0
    }
  }

  setSuppressed(reason: string, active: boolean): void {
    if (active) this.suppressedReasons.add(reason)
    else this.suppressedReasons.delete(reason)
  }

  private async probe(mixedPort: number): Promise<boolean> {
    const fn = this.deps.probeFn ?? defaultProxyProbe
    return fn(mixedPort)
  }

  private async handleResumeRecovery(resumeEpoch: number): Promise<void> {
    if (resumeEpoch !== this.epoch || this.sleeping || this.checking || this.suppressedReasons.size > 0) return
    const st = this.deps.getStatus()
    if (st.state !== 'connected') return
    this.checking = true
    try {
      const ok = await this.probe(st.mixedPort)
      if (resumeEpoch !== this.epoch || this.sleeping || this.suppressedReasons.size > 0) return
      if (!ok) {
        this.deps.logger?.warn('watchdog', 'Windows resume probe failed -> reconnecting current server')
        this.deps.emitNotice({
          level: 'info',
          title: 'Восстановление после сна',
          message: 'Туннель переподключается после выхода Windows из сна...'
        })
        this.reconnecting = true
        try {
          await this.deps.reconnectCurrent()
        } catch {
          // ignore transient resume reconnect error
        } finally {
          this.reconnecting = false
        }
      }
    } finally {
      this.checking = false
    }
  }

  async tick(): Promise<void> {
    if (this.checking || this.sleeping || this.suppressedReasons.size > 0) return
    const cfg = this.deps.getConfig()
    if (cfg.network.autoFailoverEnabled === false) return

    const st = this.deps.getStatus()
    if (st.state !== 'connected') return

    this.checking = true
    const probeEpoch = this.epoch
    try {
      const alive = await this.probe(st.mixedPort)
      if (probeEpoch !== this.epoch || this.sleeping || this.suppressedReasons.size > 0) {
        return
      }
      if (alive) {
        this.consecutiveFailures = 0
        this.retriedSameServer = false
        return
      }

      this.consecutiveFailures += 1
      this.deps.logger?.warn(
        'watchdog',
        `proxy probe failed (${this.consecutiveFailures}/${FAILURE_THRESHOLD}) on port ${st.mixedPort}`
      )
      if (this.consecutiveFailures < FAILURE_THRESHOLD) return

      this.consecutiveFailures = 0

      // First try a soft reconnect on the same server
      if (!this.retriedSameServer) {
        this.retriedSameServer = true
        this.deps.logger?.warn('watchdog', 'threshold reached -> soft reconnecting current server')
        this.deps.emitNotice({
          level: 'warn',
          title: 'Туннель не отвечает',
          message: 'Выполняю мягкое переподключение к текущему серверу...'
        })
        this.reconnecting = true
        try {
          await this.deps.reconnectCurrent()
        } catch {
          // ignore; next tick proceeds to failover if still unhealthy
        } finally {
          this.reconnecting = false
        }
        return
      }

      // Already retried current server -> try auto-failover to best healthy backup
      if (cfg.mode !== 'core') return
      const currentId = cfg.activeMainServerId ?? st.activeMainServerId
      const now = Date.now()
      if (currentId) {
        this.failedCooldown.set(currentId, now + COOLDOWN_TTL_MS)
      }
      for (const [sid, exp] of this.failedCooldown.entries()) {
        if (exp <= now) this.failedCooldown.delete(sid)
      }

      const rankLatency = (ms: number | null | undefined): number =>
        typeof ms === 'number' ? ms : ms === null ? 999_999 : 50_000

      const candidates = this.deps
        .getServers()
        .filter((s) => s.id !== currentId && !this.failedCooldown.has(s.id))
        .sort((a, b) => rankLatency(a.lastLatencyMs) - rankLatency(b.lastLatencyMs))

      const fallback = candidates[0]
      if (!fallback) {
        this.retriedSameServer = false
        this.deps.emitNotice({
          level: 'error',
          title: 'Авто-фэйловер',
          message: 'Нет доступных резервных серверов для переключения.'
        })
        return
      }

      this.retriedSameServer = false
      const name = cfg.serverCustomizations?.[fallback.id]?.customName || fallback.name
      this.deps.logger?.warn('watchdog', `auto-failover switching to backup server: ${name}`)
      this.deps.emitNotice({
        level: 'info',
        title: 'Авто-фэйловер сервера',
        message: `Переключаюсь на резервный сервер: ${name}`
      })
      this.reconnecting = true
      try {
        await this.deps.selectAndReconnect(fallback.id)
      } catch {
        // ignore; handled by core status
      } finally {
        this.reconnecting = false
      }
    } finally {
      this.checking = false
    }
  }
}
