import http from 'http'
import https from 'https'
import tls from 'tls'
import WebSocket from 'ws'
import type { IpGeoInfo, TrafficTick } from '../../shared/types/telemetry'

export class TelemetryService {
  private ws: WebSocket | null = null
  private pingTimer: NodeJS.Timeout | null = null
  private ipTimer: NodeJS.Timeout | null = null
  private reconnectTimer: NodeJS.Timeout | null = null
  private active = false
  private mixedPort = 12080
  private clashPort = 19090
  private clashSecret = ''
  private sessionUpBytes = 0
  private sessionDownBytes = 0
  private lastPingMs: number | null = null
  private lastJitterMs: number | null = null
  private lastTick: TrafficTick | null = null
  private lastIp: IpGeoInfo | null = null
  private recentPings: number[] = []
  private reconnectDelayMs = 300
  private ipEpoch = 0

  constructor(
    private readonly onTick: (tick: TrafficTick) => void,
    private readonly onIp: (info: IpGeoInfo | null) => void
  ) {}

  getLastSnapshot(): { tick: TrafficTick | null; ip: IpGeoInfo | null } {
    return { tick: this.lastTick, ip: this.lastIp }
  }

  start(mixedPort: number, clashPort: number, clashSecret: string): void {
    this.stop()
    this.ipEpoch += 1
    this.active = true
    this.mixedPort = mixedPort
    this.clashPort = clashPort
    this.clashSecret = clashSecret
    this.sessionUpBytes = 0
    this.sessionDownBytes = 0
    this.recentPings = []
    this.lastPingMs = null
    this.lastJitterMs = null
    this.lastTick = null
    this.lastIp = null
    this.reconnectDelayMs = 300
    this.onIp(null)

    this.connectWs()
    this.refreshIpAndPing()
    this.pingTimer = setInterval(() => {
      if (this.active) {
        void this.probePing()
      }
    }, 4500)
    // Periodically re-check exit IP & country so switching countries inside Happ updates the flag automatically
    this.ipTimer = setInterval(() => {
      if (this.active) {
        void this.fetchExitIp()
      }
    }, 10000)
  }

  stop(): void {
    this.ipEpoch += 1
    this.active = false
    this.lastTick = null
    this.lastIp = null
    this.onIp(null)
    if (this.pingTimer) {
      clearInterval(this.pingTimer)
      this.pingTimer = null
    }
    if (this.ipTimer) {
      clearInterval(this.ipTimer)
      this.ipTimer = null
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.ws) {
      try {
        this.ws.removeAllListeners()
        this.ws.close()
      } catch {
        // ignore
      }
      this.ws = null
    }
  }

  refreshIpAndPing(): void {
    if (!this.active) return
    void this.fetchExitIp()
    void this.probePing()
  }

  /**
   * Called after a zero-downtime hot-swap: keeps the live /traffic WebSocket intact,
   * clears stale exit IP / ping samples, and probes the new server immediately.
   */
  onHotSwapped(): void {
    if (!this.active) return
    this.ipEpoch += 1
    this.lastIp = null
    this.recentPings = []
    this.lastPingMs = null
    this.lastJitterMs = null
    this.onIp(null)
    void this.fetchExitIp()
    void this.probePing()
  }

  private connectWs(): void {
    if (!this.active) return
    const url = `ws://127.0.0.1:${this.clashPort}/traffic?token=${encodeURIComponent(this.clashSecret)}`
    const ws = new WebSocket(url, {
      headers: { Authorization: `Bearer ${this.clashSecret}` }
    })
    this.ws = ws

    ws.on('open', () => {
      this.reconnectDelayMs = 300
    })

    ws.on('message', (data: WebSocket.RawData) => {
      if (!this.active) return
      try {
        const parsed = JSON.parse(data.toString()) as { up?: number; down?: number }
        const upBps = typeof parsed.up === 'number' ? parsed.up : 0
        const downBps = typeof parsed.down === 'number' ? parsed.down : 0
        this.sessionUpBytes += upBps
        this.sessionDownBytes += downBps
        const tick: TrafficTick = {
          upBps,
          downBps,
          sessionUpBytes: this.sessionUpBytes,
          sessionDownBytes: this.sessionDownBytes,
          pingMs: this.lastPingMs,
          jitterMs: this.lastJitterMs,
          timestamp: Date.now()
        }
        this.lastTick = tick
        this.onTick(tick)
      } catch {
        // ignore malformed WS frame
      }
    })

    ws.on('close', () => {
      if (this.ws === ws) this.ws = null
      if (!this.active) return
      const delay = this.reconnectDelayMs
      this.reconnectDelayMs = Math.min(3000, this.reconnectDelayMs * 2)
      this.reconnectTimer = setTimeout(() => this.connectWs(), delay)
    })

    ws.on('error', () => {
      // Handled by close event
    })
  }

  private async probePing(): Promise<void> {
    const start = performance.now()
    try {
      await proxyHttpsRequest(this.mixedPort, 'cp.cloudflare.com', '/generate_204', 3500)
      const rtt = Math.round(performance.now() - start)
      this.recentPings.push(rtt)
      if (this.recentPings.length > 6) this.recentPings.shift()
      this.lastPingMs = rtt
      if (this.recentPings.length > 1) {
        let diffs = 0
        for (let i = 1; i < this.recentPings.length; i++) {
          diffs += Math.abs(this.recentPings[i] - this.recentPings[i - 1])
        }
        this.lastJitterMs = Math.round(diffs / (this.recentPings.length - 1))
      } else {
        this.lastJitterMs = 0
      }
    } catch {
      // keep previous ping if transient timeout
    }
  }

  private async fetchExitIp(): Promise<void> {
    const ep = this.ipEpoch
    try {
      const body = await proxyHttpsRequest(
        this.mixedPort,
        'speed.cloudflare.com',
        '/meta',
        5000,
        {
          'User-Agent': 'Mozilla/5.0',
          Referer: 'https://speed.cloudflare.com/'
        }
      )
      if (!this.active || ep !== this.ipEpoch) return
      const data = JSON.parse(body) as {
        clientIp?: string
        country?: string
        city?: string
        asOrganization?: string
        colo?: { iata?: string }
      }
      if (data.clientIp) {
        const info: IpGeoInfo = {
          ip: data.clientIp,
          countryCode: data.country ?? 'UN',
          city: data.city,
          asn: data.asOrganization,
          colo: data.colo?.iata,
          updatedAt: Date.now()
        }
        this.lastIp = info
        this.onIp(info)
      }
    } catch {
      // ignore if offline
    }
  }
}

export function proxyHttpsRequest(
  proxyPort: number,
  targetHost: string,
  targetPath: string,
  timeoutMs = 5000,
  extraHeaders: Record<string, string> = {}
): Promise<string> {
  return new Promise((resolve, reject) => {
    const connectReq = http.request({
      host: '127.0.0.1',
      port: proxyPort,
      method: 'CONNECT',
      path: `${targetHost}:443`,
      timeout: timeoutMs
    })

    const timer = setTimeout(() => {
      connectReq.destroy()
      reject(new Error('Proxy request timeout'))
    }, timeoutMs)

    connectReq.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        clearTimeout(timer)
        socket.destroy()
        reject(new Error(`CONNECT failed: ${res.statusCode}`))
        return
      }

      const tlsSock = tls.connect({
        socket,
        servername: targetHost
      })

      const req = https.request(
        {
          hostname: targetHost,
          path: targetPath,
          method: 'GET',
          headers: {
            Host: targetHost,
            Connection: 'close',
            ...extraHeaders
          },
          createConnection: () => tlsSock
        },
        (httpsRes) => {
          const chunks: Buffer[] = []
          httpsRes.on('data', (c: Buffer) => chunks.push(c))
          httpsRes.on('end', () => {
            clearTimeout(timer)
            resolve(Buffer.concat(chunks).toString('utf8'))
          })
        }
      )

      req.on('error', (err) => {
        clearTimeout(timer)
        tlsSock.destroy()
        reject(err)
      })
      req.end()
    })

    connectReq.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
    connectReq.end()
  })
}
