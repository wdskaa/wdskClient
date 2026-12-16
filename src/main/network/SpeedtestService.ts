import http from 'http'
import https from 'https'
import tls from 'tls'
import net from 'net'
import dgram from 'dgram'
import crypto from 'crypto'
import type { CoreMode } from '../../shared/types/config'
import type { SpeedtestResult, UdpTestResult } from '../../shared/types/telemetry'
import { proxyHttpsRequest } from './TelemetryService'

const CF_HOST = 'speed.cloudflare.com'
const CF_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  Referer: 'https://speed.cloudflare.com/'
}

function openTunnelSocket(proxyPort: number, host: string, timeoutMs = 6000): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    let settled = false
    let tlsSock: tls.TLSSocket | null = null
    const fail = (err: Error): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      req.destroy()
      tlsSock?.destroy()
      reject(err)
    }

    const req = http.request({
      host: '127.0.0.1',
      port: proxyPort,
      method: 'CONNECT',
      path: `${host}:443`,
      timeout: timeoutMs
    })
    const timer = setTimeout(() => fail(new Error('CONNECT/TLS timeout')), timeoutMs)

    req.on('connect', (res, sock) => {
      if (res.statusCode !== 200) {
        sock.destroy()
        fail(new Error(`CONNECT status ${res.statusCode}`))
        return
      }
      tlsSock = tls.connect({ socket: sock, servername: host })
      tlsSock.once('secureConnect', () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(tlsSock!)
      })
      tlsSock.once('error', (err) => fail(err))
      tlsSock.once('close', () => fail(new Error('TLS closed before handshake')))
    })
    req.on('error', (err) => fail(err))
    req.end()
  })
}

export class SpeedtestService {
  private cancelled = false

  cancel(): void {
    this.cancelled = true
  }

  async runFull(params: {
    proxyPort: number
    mode: CoreMode
    serverName: string
    includeUdp: boolean
    onProgress: (ev: { phase: 'ping' | 'dl' | 'ul' | 'udp'; currentMbps?: number; progressPct: number }) => void
  }): Promise<SpeedtestResult> {
    this.cancelled = false
    const { proxyPort, mode, serverName, includeUdp, onProgress } = params

    // 1. Exit IP + Ping
    onProgress({ phase: 'ping', progressPct: 5 })
    let exitIp = '?'
    let countryCode = 'UN'
    try {
      const metaRaw = await proxyHttpsRequest(proxyPort, CF_HOST, '/meta', 5000, CF_HEADERS)
      const meta = JSON.parse(metaRaw) as { clientIp?: string; country?: string }
      exitIp = meta.clientIp ?? '?'
      countryCode = meta.country ?? 'UN'
    } catch {
      // ignore meta lookup failure
    }

    const { avgPing, jitter } = await this.measurePing(proxyPort, 5)
    if (this.cancelled) throw new Error('Тест отменён')
    onProgress({ phase: 'ping', progressPct: 100 })

    // 2. Download (4 parallel streams, 5.5s window)
    const downloadMbps = await this.measureDownload(proxyPort, 5500, 500, 4, (mbps, pct) => {
      onProgress({ phase: 'dl', currentMbps: mbps, progressPct: pct })
    })
    if (this.cancelled) throw new Error('Тест отменён')

    // 3. Upload (3 parallel streams, 4.5s window)
    const uploadMbps = await this.measureUpload(proxyPort, 4500, 400, 3, (mbps, pct) => {
      onProgress({ phase: 'ul', currentMbps: mbps, progressPct: pct })
    })
    if (this.cancelled) throw new Error('Тест отменён')

    // 4. Optional SOCKS5 UDP test (30 normal + 10 large 1150B packets)
    let udp: UdpTestResult | undefined
    if (includeUdp) {
      udp = await this.measureSocks5Udp(proxyPort, (pct) => {
        onProgress({ phase: 'udp', progressPct: pct })
      })
      if (this.cancelled) throw new Error('Тест отменён')
    }

    return {
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      mode,
      serverName,
      exitIp,
      countryCode,
      downloadMbps: Number(downloadMbps.toFixed(2)),
      uploadMbps: Number(uploadMbps.toFixed(2)),
      pingMs: Number(avgPing.toFixed(1)),
      jitterMs: Number(jitter.toFixed(1)),
      udp
    }
  }

  private async measurePing(proxyPort: number, samples: number): Promise<{ avgPing: number; jitter: number }> {
    const rtts: number[] = []
    for (let i = 0; i < samples; i++) {
      if (this.cancelled) break
      const t0 = performance.now()
      try {
        await proxyHttpsRequest(proxyPort, CF_HOST, '/__down?bytes=0', 4000, CF_HEADERS)
        rtts.push(performance.now() - t0)
      } catch {
        // skip failed sample
      }
    }
    if (rtts.length === 0) return { avgPing: 999, jitter: 0 }
    const avgPing = rtts.reduce((a, b) => a + b, 0) / rtts.length
    let jitSum = 0
    for (let i = 1; i < rtts.length; i++) jitSum += Math.abs(rtts[i] - rtts[i - 1])
    const jitter = rtts.length > 1 ? jitSum / (rtts.length - 1) : 0
    return { avgPing, jitter }
  }

  private async measureDownload(
    proxyPort: number,
    durationMs: number,
    warmupMs: number,
    threads: number,
    onProgress: (mbps: number, pct: number) => void
  ): Promise<number> {
    let firstByteAt: number | null = null
    let measuredBytes = 0
    let totalBytes = 0
    let stopped = false
    const activeRequests: http.ClientRequest[] = []

    const worker = async (): Promise<void> => {
      while (!stopped && !this.cancelled) {
        let sock: tls.TLSSocket | null = null
        try {
          sock = await openTunnelSocket(proxyPort, CF_HOST, 6000)
          await new Promise<void>((resolve) => {
            const req = https.request(
              {
                hostname: CF_HOST,
                path: '/__down?bytes=30000000',
                method: 'GET',
                headers: { ...CF_HEADERS, Host: CF_HOST, Connection: 'close' },
                createConnection: () => sock!
              },
              (res) => {
                if (res.statusCode !== 200) {
                  res.resume()
                  resolve()
                  return
                }
                res.on('data', (chunk: Buffer) => {
                  if (stopped || this.cancelled) {
                    req.destroy()
                    return
                  }
                  const now = performance.now()
                  if (firstByteAt === null) firstByteAt = now
                  totalBytes += chunk.length
                  if (now - firstByteAt >= warmupMs) {
                    measuredBytes += chunk.length
                  }
                })
                res.on('end', () => resolve())
                res.on('error', () => resolve())
              }
            )
            activeRequests.push(req)
            req.on('error', () => resolve())
            req.end()
          })
        } catch {
          await new Promise((r) => setTimeout(r, 200))
        } finally {
          sock?.destroy()
        }
      }
    }

    const promises = Array.from({ length: threads }, () => worker())
    const launchAt = performance.now()
    while (firstByteAt === null && performance.now() - launchAt < 5000 && !this.cancelled) {
      await new Promise((r) => setTimeout(r, 50))
    }

    if (firstByteAt === null) {
      stopped = true
      activeRequests.forEach((r) => r.destroy())
      await Promise.allSettled(promises)
      return 0
    }

    const measureStart = firstByteAt + warmupMs
    const measureEnd = measureStart + durationMs
    while (performance.now() < measureEnd && !this.cancelled) {
      const now = performance.now()
      if (now > measureStart + 150) {
        const elapsedSec = (now - measureStart) / 1000
        const mbps = (measuredBytes * 8) / (elapsedSec * 1_000_000)
        const pct = Math.min(99, Math.round(((now - measureStart) / durationMs) * 100))
        onProgress(Number(mbps.toFixed(1)), pct)
      }
      await new Promise((r) => setTimeout(r, 200))
    }

    stopped = true
    activeRequests.forEach((r) => r.destroy())
    await Promise.allSettled(promises)

    const elapsedSec = Math.max(0.1, (performance.now() - measureStart) / 1000)
    const mbps =
      measuredBytes > 0
        ? (measuredBytes * 8) / (elapsedSec * 1_000_000)
        : (totalBytes * 8) / (Math.max(0.1, (performance.now() - firstByteAt) / 1000) * 1_000_000)
    onProgress(Number(mbps.toFixed(1)), 100)
    return mbps
  }

  private async measureUpload(
    proxyPort: number,
    durationMs: number,
    warmupMs: number,
    threads: number,
    onProgress: (mbps: number, pct: number) => void
  ): Promise<number> {
    const payload = Buffer.alloc(512 * 1024, 0x78)
    let firstOkAt: number | null = null
    let measuredBytes = 0
    let totalBytes = 0
    let stopped = false
    const activeRequests: http.ClientRequest[] = []

    const worker = async (): Promise<void> => {
      while (!stopped && !this.cancelled) {
        let sock: tls.TLSSocket | null = null
        try {
          sock = await openTunnelSocket(proxyPort, CF_HOST, 6000)
          await new Promise<void>((resolve) => {
            const req = https.request(
              {
                hostname: CF_HOST,
                path: '/__up',
                method: 'POST',
                headers: {
                  ...CF_HEADERS,
                  Host: CF_HOST,
                  'Content-Type': 'application/octet-stream',
                  'Content-Length': payload.length,
                  Connection: 'close'
                },
                createConnection: () => sock!
              },
              (res) => {
                res.resume()
                res.on('end', () => {
                  if (res.statusCode === 200 && !stopped && !this.cancelled) {
                    const now = performance.now()
                    if (firstOkAt === null) firstOkAt = now
                    totalBytes += payload.length
                    if (now - firstOkAt >= warmupMs) measuredBytes += payload.length
                  }
                  resolve()
                })
                res.on('error', () => resolve())
              }
            )
            activeRequests.push(req)
            req.on('error', () => resolve())
            req.write(payload)
            req.end()
          })
        } catch {
          await new Promise((r) => setTimeout(r, 200))
        } finally {
          sock?.destroy()
        }
      }
    }

    const promises = Array.from({ length: threads }, () => worker())
    const launchAt = performance.now()
    while (firstOkAt === null && performance.now() - launchAt < 5000 && !this.cancelled) {
      await new Promise((r) => setTimeout(r, 50))
    }

    if (firstOkAt === null) {
      stopped = true
      activeRequests.forEach((r) => r.destroy())
      await Promise.allSettled(promises)
      return 0
    }

    const measureStart = firstOkAt + warmupMs
    const measureEnd = measureStart + durationMs
    while (performance.now() < measureEnd && !this.cancelled) {
      const now = performance.now()
      if (now > measureStart + 150) {
        const elapsedSec = (now - measureStart) / 1000
        const mbps = (measuredBytes * 8) / (elapsedSec * 1_000_000)
        const pct = Math.min(99, Math.round(((now - measureStart) / durationMs) * 100))
        onProgress(Number(mbps.toFixed(1)), pct)
      }
      await new Promise((r) => setTimeout(r, 200))
    }

    stopped = true
    activeRequests.forEach((r) => r.destroy())
    await Promise.allSettled(promises)

    const elapsedSec = Math.max(0.1, (performance.now() - measureStart) / 1000)
    const mbps =
      measuredBytes > 0
        ? (measuredBytes * 8) / (elapsedSec * 1_000_000)
        : (totalBytes * 8) / (Math.max(0.1, (performance.now() - firstOkAt) / 1000) * 1_000_000)
    onProgress(Number(mbps.toFixed(1)), 100)
    return mbps
  }

  private async measureSocks5Udp(
    socksPort: number,
    onProgress: (pct: number) => void
  ): Promise<UdpTestResult> {
    const totalNormal = 30
    const totalLarge = 10
    const total = totalNormal + totalLarge

    const tcp = await new Promise<net.Socket>((resolve, reject) => {
      const s = net.createConnection({ host: '127.0.0.1', port: socksPort }, () => {
        s.setTimeout(0)
        resolve(s)
      })
      s.setTimeout(4000, () => {
        s.destroy()
        reject(new Error('SOCKS5 TCP timeout'))
      })
      s.once('error', reject)
    })

    const readExact = (sock: net.Socket, len: number, timeoutMs = 4000): Promise<Buffer> =>
      new Promise((resolve, reject) => {
        let buf = Buffer.alloc(0)
        const cleanup = (): void => {
          clearTimeout(timer)
          sock.off('data', onData)
          sock.off('error', onErr)
          sock.off('close', onClose)
        }
        const timer = setTimeout(() => {
          cleanup()
          reject(new Error('SOCKS5 read timeout'))
        }, timeoutMs)
        const onData = (chunk: Buffer): void => {
          buf = Buffer.concat([buf, chunk])
          if (buf.length >= len) {
            cleanup()
            resolve(buf.subarray(0, len))
          }
        }
        const onErr = (err: Error): void => {
          cleanup()
          reject(err)
        }
        const onClose = (): void => {
          cleanup()
          reject(new Error('SOCKS5 TCP closed'))
        }
        sock.on('data', onData)
        sock.once('error', onErr)
        sock.once('close', onClose)
      })

    try {
      // RFC 1928 Greeting (no-auth)
      tcp.write(Buffer.from([0x05, 0x01, 0x00]))
      const authResp = await readExact(tcp, 2)
      if (authResp[0] !== 0x05 || authResp[1] !== 0x00) {
        throw new Error('SOCKS5 auth failed')
      }

      // UDP ASSOCIATE
      tcp.write(Buffer.from([0x05, 0x03, 0x00, 0x01, 0, 0, 0, 0, 0, 0]))
      const assocResp = await readExact(tcp, 10)
      if (assocResp[1] !== 0x00) {
        throw new Error(`SOCKS5 UDP ASSOCIATE failed: ${assocResp[1]}`)
      }
      const ipBytes = assocResp.subarray(4, 8)
      let bndIp = `${ipBytes[0]}.${ipBytes[1]}.${ipBytes[2]}.${ipBytes[3]}`
      if (bndIp === '0.0.0.0') bndIp = '127.0.0.1'
      const bndPort = assocResp.readUInt16BE(8)

      const udp = dgram.createSocket('udp4')
      udp.on('error', () => {
        // Prevent uncaught socket error from crashing main process
      })
      const rtts: number[] = []
      let largeReceived = 0

      try {
        for (let i = 0; i < total; i++) {
          if (this.cancelled) break
          const isLarge = i >= totalNormal
          const txId = 0x3000 + i
          const txBuf = Buffer.alloc(2)
          txBuf.writeUInt16BE(txId, 0)

          // Standard DNS query to 1.1.1.1:53 (for large probe, include EDNS0 OPT padding ~1150B)
          let dnsQuery: Buffer
          if (!isLarge) {
            dnsQuery = Buffer.concat([
              txBuf,
              Buffer.from([0x01, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
              Buffer.from([0x07, ...Buffer.from('example'), 0x03, ...Buffer.from('com'), 0x00, 0x00, 0x01, 0x00, 0x01])
            ])
          } else {
            const padLen = 1080
            const optHeader = Buffer.alloc(11 + 4 + padLen, 0)
            // OPT RR: root(0), type=41(0x0029), class=1232, ttl=0, rdlen=4+padLen
            optHeader[0] = 0x00
            optHeader.writeUInt16BE(41, 1)
            optHeader.writeUInt16BE(1232, 3)
            optHeader.writeUInt32BE(0, 5)
            optHeader.writeUInt16BE(4 + padLen, 9)
            // EDNS0 Padding option code 12
            optHeader.writeUInt16BE(12, 11)
            optHeader.writeUInt16BE(padLen, 13)

            dnsQuery = Buffer.concat([
              txBuf,
              Buffer.from([0x01, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01]),
              Buffer.from([0x07, ...Buffer.from('example'), 0x03, ...Buffer.from('com'), 0x00, 0x00, 0x01, 0x00, 0x01]),
              optHeader
            ])
          }

          const socksHeader = Buffer.from([0x00, 0x00, 0x00, 0x01, 1, 1, 1, 1, 0x00, 0x35])
          const packet = Buffer.concat([socksHeader, dnsQuery])

          const rtt = await new Promise<number | null>((resolve) => {
            const t0 = performance.now()
            const timer = setTimeout(() => {
              udp.off('message', onMsg)
              resolve(null)
            }, 850)
            const onMsg = (msg: Buffer): void => {
              if (msg.length >= 12 && msg.readUInt16BE(10) === txId) {
                clearTimeout(timer)
                udp.off('message', onMsg)
                resolve(performance.now() - t0)
              }
            }
            udp.on('message', onMsg)
            udp.send(packet, bndPort, bndIp)
          })

          if (rtt !== null) {
            rtts.push(rtt)
            if (isLarge) largeReceived++
          }

          onProgress(Math.round(((i + 1) / total) * 100))
          await new Promise((r) => setTimeout(r, 45))
        }
      } finally {
        udp.close()
      }

      const received = rtts.length
      const lossPercent = Number((((total - received) / total) * 100).toFixed(1))
      const largePacketLossPercent = Number((((totalLarge - largeReceived) / totalLarge) * 100).toFixed(1))

      if (rtts.length === 0) {
        return {
          sent: total,
          received: 0,
          lossPercent: 100,
          avgPingMs: 999,
          minPingMs: 999,
          maxPingMs: 999,
          jitterMs: 0,
          largePacketPassed: false,
          largePacketLossPercent: 100
        }
      }

      const avg = rtts.reduce((a, b) => a + b, 0) / rtts.length
      let jitSum = 0
      for (let i = 1; i < rtts.length; i++) jitSum += Math.abs(rtts[i] - rtts[i - 1])
      const jitter = rtts.length > 1 ? jitSum / (rtts.length - 1) : 0

      return {
        sent: total,
        received,
        lossPercent,
        avgPingMs: Number(avg.toFixed(1)),
        minPingMs: Number(Math.min(...rtts).toFixed(1)),
        maxPingMs: Number(Math.max(...rtts).toFixed(1)),
        jitterMs: Number(jitter.toFixed(1)),
        largePacketPassed: largePacketLossPercent <= 20,
        largePacketLossPercent
      }
    } finally {
      tcp.destroy()
    }
  }
}
