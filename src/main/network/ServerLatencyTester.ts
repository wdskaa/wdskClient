import net from 'net'
import type { ServerNode } from '../../shared/types/server'

export class ServerLatencyTester {
  private cancelled = false

  cancel(): void {
    this.cancelled = true
  }

  async testAll(
    servers: ServerNode[],
    onProgress: (ev: { serverId: string; latencyMs: number | null; done: number; total: number }) => void
  ): Promise<ServerNode[]> {
    this.cancelled = false
    const total = servers.length
    let done = 0
    const results = new Map<string, number | null>()

    const concurrency = 4
    let cursor = 0

    const worker = async (): Promise<void> => {
      while (!this.cancelled) {
        const idx = cursor++
        if (idx >= servers.length) break
        const node = servers[idx]
        const ms = await this.tcpPing(node.address, node.port, 2500)
        results.set(node.id, ms)
        done++
        onProgress({ serverId: node.id, latencyMs: ms, done, total })
      }
    }

    await Promise.all(Array.from({ length: Math.min(concurrency, servers.length) }, () => worker()))

    return servers.map((s) => ({
      ...s,
      lastLatencyMs: results.has(s.id) ? results.get(s.id) : s.lastLatencyMs
    }))
  }

  private tcpPing(host: string, port: number, timeoutMs: number): Promise<number | null> {
    return new Promise((resolve) => {
      const start = performance.now()
      const sock = new net.Socket()
      let settled = false
      const finish = (ms: number | null): void => {
        if (settled) return
        settled = true
        sock.destroy()
        resolve(ms)
      }
      sock.setTimeout(timeoutMs)
      sock.once('connect', () => finish(Math.round(performance.now() - start)))
      sock.once('timeout', () => finish(null))
      sock.once('error', () => finish(null))
      sock.connect(port, host)
    })
  }
}
