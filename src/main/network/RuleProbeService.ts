import http from 'http'
import https from 'https'
import net from 'net'
import tls from 'tls'
import type { AppRoutingAction, DomainAction, DomainMatchType } from '../../shared/types/routing'
import type { RuleProbeResult } from '../../shared/types/ipc'
import type { CoreStatus } from '../../shared/types/telemetry'
import type { WinHelperBridge } from '../system/WinHelperBridge'
import type { StartupDiagnosticsService } from '../system/StartupDiagnosticsService'
import { normalizeProcessName, processNameKey } from '../../shared/processUtils'

export interface ProbeEndpoint {
  host: string
  port: number
  httpPath: string | null
  label: string
}

const TELEGRAM_ENDPOINTS: ProbeEndpoint[] = [
  { host: 'api.telegram.org', port: 443, httpPath: '/bot0/getMe', label: 'api.telegram.org' },
  { host: 'zws2.web.telegram.org', port: 443, httpPath: '/', label: 'web.telegram.org' },
  { host: 't.me', port: 443, httpPath: '/telegram', label: 't.me' }
]

const APP_PROBE_ENDPOINTS: Record<string, ProbeEndpoint[]> = {
  'telegram.exe': TELEGRAM_ENDPOINTS,
  'ayugram.exe': TELEGRAM_ENDPOINTS,
  'unigram.exe': TELEGRAM_ENDPOINTS,
  'discord.exe': [{ host: 'discord.com', port: 443, httpPath: '/api/v9/experiments', label: 'discord.com' }],
  'discordptb.exe': [{ host: 'discord.com', port: 443, httpPath: '/api/v9/experiments', label: 'discord.com' }],
  'discordcanary.exe': [{ host: 'discord.com', port: 443, httpPath: '/api/v9/experiments', label: 'discord.com' }],
  'rocketleague.exe': [{ host: 'api.epicgames.dev', port: 443, httpPath: '/', label: 'Epic Games' }],
  'epicgameslauncher.exe': [{ host: 'store.epicgames.com', port: 443, httpPath: '/', label: 'Epic Store' }],
  'spotify.exe': [{ host: 'apresolve.spotify.com', port: 443, httpPath: '/', label: 'Spotify' }],
  'steam.exe': [{ host: 'api.steampowered.com', port: 443, httpPath: '/', label: 'Steam' }],
  'robloxplayerbeta.exe': [{ host: 'www.roblox.com', port: 443, httpPath: '/', label: 'Roblox' }],
  'claude.exe': [{ host: 'claude.ai', port: 443, httpPath: '/', label: 'Claude' }],
  'antigravity.exe': [{ host: 'generativelanguage.googleapis.com', port: 443, httpPath: '/', label: 'Google AI' }],
  'twitch.exe': [{ host: 'www.twitch.tv', port: 443, httpPath: '/', label: 'Twitch' }]
}

export function resolveAppProbeTargets(processName: string): ProbeEndpoint[] {
  const key = processNameKey(processName)
  return (
    APP_PROBE_ENDPOINTS[key] ?? [
      { host: 'cp.cloudflare.com', port: 443, httpPath: '/generate_204', label: 'Cloudflare (маршрут)' }
    ]
  )
}

export function normalizeProbeHost(pattern: string): string {
  return pattern
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/^\*\./, '')
    .replace(/\.$/, '')
}

function probeViaProxy(
  proxyPort: number,
  endpoint: ProbeEndpoint,
  timeoutMs = 4500
): Promise<{ ok: boolean; latencyMs: number; statusCode?: number; error?: string }> {
  return new Promise((resolve) => {
    const started = performance.now()
    let settled = false
    const finish = (res: { ok: boolean; latencyMs: number; statusCode?: number; error?: string }): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(res)
    }

    const connectReq = http.request({
      host: '127.0.0.1',
      port: proxyPort,
      method: 'CONNECT',
      path: `${endpoint.host}:${endpoint.port}`,
      timeout: timeoutMs
    })

    const timer = setTimeout(() => {
      try {
        connectReq.destroy()
      } catch {
        // ignore
      }
      finish({ ok: false, latencyMs: Math.round(performance.now() - started), error: 'Таймаут ожидания ответа' })
    }, timeoutMs)

    connectReq.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy()
        finish({
          ok: false,
          latencyMs: Math.round(performance.now() - started),
          error: `Прокси отклонил соединение (HTTP ${res.statusCode})`
        })
        return
      }

      // Never resolve early on HTTP 200 CONNECT (sing-box responds optimistically in ~1ms before remote dial).
      // Always perform real TLS handshake + HTTP GET (immediately destroying response on headers) for honest RTT.
      const tlsSock = tls.connect({
        socket,
        servername: net.isIP(endpoint.host) ? undefined : endpoint.host,
        rejectUnauthorized: false
      })

      const req = https.request(
        {
          hostname: endpoint.host,
          port: endpoint.port,
          path: endpoint.httpPath || '/',
          method: 'GET',
          headers: {
            Host: endpoint.host,
            'User-Agent': 'Mozilla/5.0',
            Connection: 'close'
          },
          createConnection: () => tlsSock
        },
        (httpsRes) => {
          const latencyMs = Math.max(1, Math.round(performance.now() - started))
          httpsRes.destroy()
          tlsSock.destroy()
          finish({ ok: true, latencyMs, statusCode: httpsRes.statusCode })
        }
      )

      req.on('error', (err) => {
        tlsSock.destroy()
        finish({ ok: false, latencyMs: Math.round(performance.now() - started), error: err.message })
      })
      tlsSock.on('error', (err) => {
        finish({ ok: false, latencyMs: Math.round(performance.now() - started), error: err.message })
      })
      req.end()
    })

    connectReq.on('error', (err) => {
      finish({ ok: false, latencyMs: Math.round(performance.now() - started), error: err.message })
    })

    connectReq.end()
  })
}

function probeDirect(
  endpoint: ProbeEndpoint,
  timeoutMs = 4500
): Promise<{ ok: boolean; latencyMs: number; statusCode?: number; error?: string }> {
  return new Promise((resolve) => {
    const started = performance.now()
    let settled = false
    const finish = (res: { ok: boolean; latencyMs: number; statusCode?: number; error?: string }): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(res)
    }

    let activeSock: net.Socket | tls.TLSSocket | null = null
    const timer = setTimeout(() => {
      try {
        activeSock?.destroy()
      } catch {
        // ignore
      }
      finish({ ok: false, latencyMs: Math.round(performance.now() - started), error: 'Таймаут прямого соединения' })
    }, timeoutMs)

    if (endpoint.httpPath === null) {
      const sock = net.connect({ host: endpoint.host, port: endpoint.port })
      activeSock = sock
      sock.once('connect', () => {
        const latencyMs = Math.max(1, Math.round(performance.now() - started))
        sock.destroy()
        finish({ ok: true, latencyMs })
      })
      sock.once('error', (err) => {
        sock.destroy()
        finish({ ok: false, latencyMs: Math.round(performance.now() - started), error: err.message })
      })
      return
    }

    const tlsSock = tls.connect({
      host: endpoint.host,
      port: endpoint.port,
      servername: net.isIP(endpoint.host) ? undefined : endpoint.host,
      rejectUnauthorized: false
    })
    activeSock = tlsSock

    const req = https.request(
      {
        hostname: endpoint.host,
        port: endpoint.port,
        path: endpoint.httpPath,
        method: 'HEAD',
        headers: {
          Host: endpoint.host,
          'User-Agent': 'Mozilla/5.0',
          Connection: 'close'
        },
        createConnection: () => tlsSock
      },
      (res) => {
        const latencyMs = Math.max(1, Math.round(performance.now() - started))
        res.resume()
        tlsSock.destroy()
        finish({ ok: true, latencyMs, statusCode: res.statusCode })
      }
    )

    req.on('error', (err) => {
      tlsSock.destroy()
      finish({ ok: false, latencyMs: Math.round(performance.now() - started), error: err.message })
    })
    tlsSock.on('error', (err) => {
      finish({ ok: false, latencyMs: Math.round(performance.now() - started), error: err.message })
    })
    req.end()
  })
}

export class RuleProbeService {
  constructor(
    private readonly getCoreStatus: () => CoreStatus,
    private readonly winHelper: WinHelperBridge,
    private readonly diagnostics: StartupDiagnosticsService
  ) {}

  async probeDomain(payload: {
    pattern: string
    matchType?: DomainMatchType
    action: DomainAction
  }): Promise<RuleProbeResult> {
    const host = normalizeProbeHost(payload.pattern)
    if (!host || (payload.matchType === 'domain_keyword' && !host.includes('.'))) {
      return {
        ok: false,
        latencyMs: null,
        via: 'direct',
        target: host || payload.pattern,
        summary: 'Ключевое слово без домена нельзя проверить напрямую'
      }
    }

    if (payload.action === 'block') {
      return {
        ok: true,
        latencyMs: 0,
        via: 'direct',
        target: host,
        summary: `Домен «${host}» стоит в правиле блокировки (BLOCK)`
      }
    }

    const endpoint: ProbeEndpoint = { host, port: 443, httpPath: '/', label: host }

    if (payload.action === 'vpn') {
      const st = this.getCoreStatus()
      if (st.state !== 'connected') {
        return {
          ok: false,
          latencyMs: null,
          via: 'proxy',
          target: host,
          warnings: ['VPN отключён'],
          summary: `VPN отключён — включите туннель, чтобы проверить «${host}»`
        }
      }

      const res = await probeViaProxy(st.mixedPort, endpoint, 4500)
      if (res.ok) {
        return {
          ok: true,
          latencyMs: res.latencyMs,
          via: 'proxy',
          target: host,
          summary: `«${host}» доступен через VPN (${res.latencyMs} мс)`
        }
      }

      return {
        ok: false,
        latencyMs: null,
        via: 'proxy',
        target: host,
        warnings: [res.error || 'Таймаут'],
        summary: `«${host}» не отвечает через текущий VPN-сервер (${res.error || 'таймаут'})`
      }
    }

    // direct / direct_zapret
    const res = await probeDirect(endpoint, 4500)
    if (res.ok) {
      return {
        ok: true,
        latencyMs: res.latencyMs,
        via: 'direct',
        target: host,
        summary: `«${host}» доступен напрямую (${res.latencyMs} мс)`
      }
    }

    return {
      ok: false,
      latencyMs: null,
      via: 'direct',
      target: host,
      warnings: [res.error || 'Нет ответа'],
      summary: `«${host}» не отвечает напрямую — возможно, заблокирован провайдером (переключите на VPN или проверьте Zapret)`
    }
  }

  async probeApp(payload: {
    processName: string
    action: AppRoutingAction
  }): Promise<RuleProbeResult> {
    const procName = normalizeProcessName(payload.processName) || payload.processName.trim()
    const targets = resolveAppProbeTargets(procName)
    const primaryTarget = targets[0]
    const st = this.getCoreStatus()
    const warnings: string[] = []

    const runningSet = await this.winHelper.listRunningProcessNames().catch(() => new Set<string>())
    const isRunning = runningSet.has(processNameKey(procName))
    const diag = this.diagnostics.getLastReport()
    const isAdmin = diag ? diag.isAdmin : true
    const isTelegram = /telegram|ayugram|unigram/i.test(procName)

    if (isRunning) {
      const deadPort = await this.winHelper
        .detectDeadLoopbackProxy(procName, [st.mixedPort, 10808, 10809, 12081])
        .catch(() => null)
      if (deadPort !== null) {
        const fixHint = isTelegram
          ? 'отключите прокси в настройках самого Telegram (Настройки → Продвинутые настройки → Тип соединения → По умолчанию).'
          : 'отключите встроенный локальный прокси в настройках этого приложения.'
        return {
          ok: false,
          latencyMs: null,
          via: 'direct',
          target: `127.0.0.1:${deadPort}`,
          warnings: [`Внутри приложения активен мёртвый прокси 127.0.0.1:${deadPort}`],
          summary: `${procName} пытается подключиться к мёртвому локальному прокси 127.0.0.1:${deadPort} и не доходит до VPN — ${fixHint}`
        }
      }
    }

    if (payload.action === 'vpn') {
      if (st.state !== 'connected') {
        return {
          ok: false,
          latencyMs: null,
          via: 'tun',
          target: primaryTarget.label,
          warnings: ['VPN отключён'],
          summary: `VPN отключён — включите туннель, чтобы проверить «${procName}»`
        }
      }

      if (!isAdmin) {
        warnings.push('Нет прав администратора — TUN-адаптер не сможет перехватывать приложения')
      }
      if (!st.tunActive) {
        warnings.push(
          isRunning
            ? 'TUN сейчас не активен — трафик приложения идёт мимо VPN'
            : 'TUN поднимется автоматически при запуске приложения (в Гибриде)'
        )
      }
      if (!isRunning) {
        warnings.push(`Процесс ${procName} сейчас не запущен`)
      }

      let bestLatency: number | null = null
      let bestLabel = primaryTarget.label
      let lastErr = ''
      for (const ep of targets) {
        const res = await probeViaProxy(st.mixedPort, ep, 4500)
        if (res.ok) {
          bestLatency = res.latencyMs
          bestLabel = ep.label
          break
        }
        lastErr = res.error || 'таймаут'
      }

      if (bestLatency !== null) {
        const extraHint =
          isTelegram && isRunning
            ? ' Если Telegram завис на «Соединение...», перезапустите его после включения VPN.'
            : ''
        return {
          ok: true,
          latencyMs: bestLatency,
          via: st.tunActive ? 'tun' : 'proxy',
          target: bestLabel,
          warnings: warnings.length > 0 ? warnings : undefined,
          summary: `Сервис «${bestLabel}» для ${procName} доступен через VPN (${bestLatency} мс).${extraHint}`
        }
      }

      return {
        ok: false,
        latencyMs: null,
        via: st.tunActive ? 'tun' : 'proxy',
        target: primaryTarget.label,
        warnings: [...warnings, lastErr || 'Таймаут'],
        summary: `Сервис «${primaryTarget.label}» не отвечает через текущий VPN-сервер (${lastErr || 'таймаут'}) — попробуйте другой сервер`
      }
    }

    // direct_zapret
    if (!isRunning) {
      warnings.push(`Процесс ${procName} сейчас не запущен`)
    }

    let bestLatency: number | null = null
    let bestLabel = primaryTarget.label
    let lastErr = ''
    for (const ep of targets) {
      const res = await probeDirect(ep, 4500)
      if (res.ok) {
        bestLatency = res.latencyMs
        bestLabel = ep.label
        break
      }
      lastErr = res.error || 'таймаут'
    }

    if (bestLatency !== null) {
      return {
        ok: true,
        latencyMs: bestLatency,
        via: 'direct',
        target: bestLabel,
        warnings: warnings.length > 0 ? warnings : undefined,
        summary: `«${bestLabel}» для ${procName} доступен напрямую (${bestLatency} мс)`
      }
    }

    return {
      ok: false,
      latencyMs: null,
      via: 'direct',
      target: primaryTarget.label,
      warnings: [...warnings, lastErr || 'Нет ответа'],
      summary: `«${primaryTarget.label}» для ${procName} не отвечает напрямую (${lastErr || 'таймаут'})`
    }
  }
}
