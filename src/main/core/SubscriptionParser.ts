import crypto from 'crypto'
import http from 'http'
import https from 'https'
import tls from 'tls'
import type { AppConfig } from '../../shared/types/config'
import type { ProxyProtocol, ServerGroup, ServerNode, SubscriptionMeta, SubscriptionTraffic } from '../../shared/types/server'

const COUNTRY_HINTS: Array<[RegExp, string]> = [
  [/🇳🇱|нидерланд|голланди|netherland|holland|amsterdam|(?:^|[^a-z])nl(?=$|[^a-z])/i, 'NL'],
  [/🇩🇪|герман|german|frankfurt|nuremberg|munich|berlin|(?:^|[^a-z])de(?=$|[^a-z])/i, 'DE'],
  [/🇵🇱|польш|poland|warsaw|gdansk|(?:^|[^a-z])pl(?=$|[^a-z])/i, 'PL'],
  [/🇫🇮|финлянд|finland|helsinki|(?:^|[^a-z])fi(?=$|[^a-z])/i, 'FI'],
  [/🇨🇿|чехи|czech|prague|(?:^|[^a-z])cz(?=$|[^a-z])/i, 'CZ'],
  [/🇬🇧|британ|великобрит|england|london|manchester|(?:^|[^a-z])(?:gb|uk)(?=$|[^a-z])/i, 'GB'],
  [/🇺🇸|сша|америк|united states|new york|kansas|dallas|ashburn|miami|seattle|los angeles|(?:^|[^a-z])(?:us|usa)(?=$|[^a-z])/i, 'US'],
  [/🇷🇺|росси|russia|moscow|spb|(?:^|[^a-z])ru(?=$|[^a-z])/i, 'RU'],
  [/🇫🇷|франц|france|paris|marseille|(?:^|[^a-z])fr(?=$|[^a-z])/i, 'FR'],
  [/🇸🇪|швец|sweden|stockholm|(?:^|[^a-z])se(?=$|[^a-z])/i, 'SE'],
  [/🇨🇭|швейцар|switzerland|zurich|geneva|(?:^|[^a-z])ch(?=$|[^a-z])/i, 'CH'],
  [/🇹🇷|турц|turkey|istanbul|ankara|(?:^|[^a-z])tr(?=$|[^a-z])/i, 'TR'],
  [/🇸🇬|сингапур|singapore|(?:^|[^a-z])sg(?=$|[^a-z])/i, 'SG'],
  [/🇯🇵|япон|japan|tokyo|osaka|(?:^|[^a-z])jp(?=$|[^a-z])/i, 'JP'],
  [/🇰🇿|казахстан|kazakhstan|almaty|astana|(?:^|[^a-z])kz(?=$|[^a-z])/i, 'KZ'],
  [/🇺🇦|украин|ukraine|kyiv|kiev|(?:^|[^a-z])ua(?=$|[^a-z])/i, 'UA'],
  [/🇦🇹|австри|austria|vienna|(?:^|[^a-z])at(?=$|[^a-z])/i, 'AT'],
  [/🇮🇹|итали|italy|milan|rome|(?:^|[^a-z])it(?=$|[^a-z])/i, 'IT'],
  [/🇪🇸|испан|spain|madrid|barcelona|(?:^|[^a-z])es(?=$|[^a-z])/i, 'ES'],
  [/🇳🇴|норвег|norway|oslo|(?:^|[^a-z])no(?=$|[^a-z])/i, 'NO'],
  [/🇨🇦|канад|canada|toronto|montreal|(?:^|[^a-z])ca(?=$|[^a-z])/i, 'CA'],
  [/🇭🇰|гонконг|hong kong|(?:^|[^a-z])hk(?=$|[^a-z])/i, 'HK'],
  [/🇰🇷|коре|korea|seoul|(?:^|[^a-z])kr(?=$|[^a-z])/i, 'KR'],
  [/🇦🇪|оаэ|дубай|dubai|emirates|(?:^|[^a-z])ae(?=$|[^a-z])/i, 'AE'],
  [/🇪🇪|эстон|estonia|tallinn|(?:^|[^a-z])ee(?=$|[^a-z])/i, 'EE'],
  [/🇱🇻|латви|latvia|riga|(?:^|[^a-z])lv(?=$|[^a-z])/i, 'LV'],
  [/🇱🇹|литв|lithuania|vilnius|(?:^|[^a-z])lt(?=$|[^a-z])/i, 'LT'],
  [/🇧🇪|бельг|belgium|brussels|(?:^|[^a-z])be(?=$|[^a-z])/i, 'BE'],
  [/🇩🇰|дани|denmark|copenhagen|(?:^|[^a-z])dk(?=$|[^a-z])/i, 'DK'],
  [/🇧🇬|болгар|bulgaria|sofia|(?:^|[^a-z])bg(?=$|[^a-z])/i, 'BG'],
  [/🇷🇴|румын|romania|bucharest|(?:^|[^a-z])ro(?=$|[^a-z])/i, 'RO'],
  [/🇮🇪|ирланд|ireland|dublin|(?:^|[^a-z])ie(?=$|[^a-z])/i, 'IE'],
  [/🇦🇺|австрал|australia|sydney|(?:^|[^a-z])au(?=$|[^a-z])/i, 'AU']
]

export function detectCountryCode(name: string, address: string): string {
  // Check server display name first so a relay hostname (e.g. de.provider.com) doesn't override "Нидерланды"
  for (const [regex, code] of COUNTRY_HINTS) {
    if (regex.test(name)) return code
  }
  for (const [regex, code] of COUNTRY_HINTS) {
    if (regex.test(address)) return code
  }
  const hostPrefix = address.split('.')[0]?.toUpperCase()
  if (hostPrefix && /^[A-Z]{2}$/.test(hostPrefix)) return hostPrefix
  return 'UN'
}

export function normalizeBase64(input: string): string {
  const cleaned = input.trim().replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/')
  const pad = cleaned.length % 4
  return pad === 0 ? cleaned : cleaned + '='.repeat(4 - pad)
}

export function tryDecodeBase64Text(raw: string): string {
  const trimmed = raw.trim()
  if (/^(vless|hysteria2|hy2|trojan|ss):\/\//im.test(trimmed)) {
    return trimmed
  }
  try {
    const decoded = Buffer.from(normalizeBase64(trimmed), 'base64').toString('utf8')
    if (/^(vless|hysteria2|hy2|trojan|ss):\/\//im.test(decoded)) {
      return decoded
    }
  } catch {
    // Fallback to raw
  }
  return trimmed
}

export function decodeProfileTitle(headerVal: string | null | undefined, fallback: string): string {
  if (!headerVal) return fallback
  const trimmed = headerVal.trim()
  if (trimmed.toLowerCase().startsWith('base64:')) {
    try {
      const b64 = trimmed.slice(7).trim()
      const decoded = Buffer.from(normalizeBase64(b64), 'base64').toString('utf8').trim()
      if (decoded) return decoded
    } catch {
      return fallback
    }
  }
  try {
    return decodeURIComponent(trimmed)
  } catch {
    return trimmed
  }
}

export function parseSubscriptionUserinfo(headerVal: string | null | undefined): SubscriptionTraffic | undefined {
  if (!headerVal) return undefined
  const map: Record<string, number> = {}
  for (const part of headerVal.split(';')) {
    const [k, v] = part.split('=').map((s) => s.trim().toLowerCase())
    if (k && v && !Number.isNaN(Number(v))) {
      map[k] = Number(v)
    }
  }
  if (map.upload === undefined && map.download === undefined && map.total === undefined) {
    return undefined
  }
  return {
    uploadBytes: map.upload ?? 0,
    downloadBytes: map.download ?? 0,
    totalBytes: map.total ?? 0,
    expireTimestamp: map.expire
  }
}

function makeNodeId(subscriptionId: string, rawUri: string): string {
  return crypto.createHash('sha1').update(`${subscriptionId}:${rawUri}`).digest('hex').slice(0, 16)
}

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

export function parseProxyUri(rawUri: string, subscriptionId: string): ServerNode | null {
  const line = rawUri.trim()
  if (!line || line.startsWith('#')) return null

  try {
    if (line.startsWith('vless://')) {
      return parseVless(line, subscriptionId)
    }
    if (line.startsWith('hysteria2://') || line.startsWith('hy2://')) {
      return parseHysteria2(line, subscriptionId)
    }
    if (line.startsWith('trojan://')) {
      return parseTrojan(line, subscriptionId)
    }
    if (line.startsWith('ss://')) {
      return parseShadowsocks(line, subscriptionId)
    }
  } catch {
    return null
  }
  return null
}

function buildTlsAndTransport(
  params: URLSearchParams,
  serverHost: string
): { tls?: Record<string, unknown>; transport?: Record<string, unknown> } {
  const security = (params.get('security') ?? 'none').toLowerCase()
  const sni = params.get('sni') ?? params.get('peer') ?? serverHost
  const fp = params.get('fp') ?? 'chrome'
  const alpn = params.get('alpn')
  const insecure = params.get('allowInsecure') === '1' || params.get('insecure') === '1'

  let tls: Record<string, unknown> | undefined
  if (security === 'tls' || security === 'reality') {
    tls = {
      enabled: true,
      server_name: sni,
      insecure,
      utls: {
        enabled: true,
        fingerprint: fp
      }
    }
    if (alpn) {
      tls.alpn = alpn.split(',').map((s) => s.trim()).filter(Boolean)
    }
    if (security === 'reality') {
      const pbk = params.get('pbk') ?? ''
      const sid = params.get('sid') ?? ''
      tls.reality = {
        enabled: true,
        public_key: pbk,
        short_id: sid
      }
    }
  }

  const netType = (params.get('type') ?? 'tcp').toLowerCase()
  let transport: Record<string, unknown> | undefined
  if (netType === 'ws') {
    const wsHeaders: Record<string, string> = {}
    const hostHdr = params.get('host')
    if (hostHdr) wsHeaders.Host = hostHdr
    transport = {
      type: 'ws',
      path: params.get('path') ?? '/',
      ...(Object.keys(wsHeaders).length > 0 ? { headers: wsHeaders } : {})
    }
  } else if (netType === 'grpc') {
    transport = {
      type: 'grpc',
      service_name: params.get('serviceName') ?? params.get('path') ?? ''
    }
  } else if (netType === 'http' || netType === 'h2') {
    const hostHdr = params.get('host')
    transport = {
      type: 'http',
      path: params.get('path') ?? '/',
      ...(hostHdr ? { host: hostHdr.split(',').map((h) => h.trim()) } : {})
    }
  } else if (netType === 'httpupgrade') {
    transport = {
      type: 'httpupgrade',
      path: params.get('path') ?? '/',
      ...(params.get('host') ? { host: params.get('host') } : {})
    }
  }

  return { tls, transport }
}

function parseVless(rawUri: string, subscriptionId: string): ServerNode | null {
  const url = new URL(rawUri)
  const uuid = safeDecode(url.username)
  const address = url.hostname
  const port = Number(url.port || 443)
  if (!uuid || !address || address === '0.0.0.0' || !Number.isFinite(port) || port <= 0) {
    return null
  }
  const params = url.searchParams
  const name = safeDecode(url.hash.slice(1)).trim() || `${address}:${port}`
  const flow = params.get('flow') ?? ''
  const { tls, transport } = buildTlsAndTransport(params, address)

  const outboundSpec: Record<string, unknown> = {
    type: 'vless',
    server: address,
    server_port: port,
    uuid,
    ...(flow ? { flow } : {}),
    ...(tls ? { tls } : {}),
    ...(transport ? { transport } : {})
  }

  return {
    id: makeNodeId(subscriptionId, rawUri),
    subscriptionId,
    name,
    protocol: 'vless',
    address,
    port,
    countryCode: detectCountryCode(name, address),
    outboundSpec,
    udpGameSafe: true
  }
}

function parseHysteria2(rawUri: string, subscriptionId: string): ServerNode | null {
  const normalized = rawUri.startsWith('hy2://') ? `hysteria2://${rawUri.slice(6)}` : rawUri
  const url = new URL(normalized)
  const address = url.hostname
  const port = Number(url.port || 443)
  const password = url.password
    ? `${safeDecode(url.username)}:${safeDecode(url.password)}`
    : safeDecode(url.username)

  if (!password || !address || address === '0.0.0.0' || !Number.isFinite(port) || port <= 0) {
    return null
  }

  const params = url.searchParams
  const name = safeDecode(url.hash.slice(1)).trim() || `${address}:${port}`
  const sni = params.get('sni') ?? params.get('peer') ?? address
  const insecure = params.get('insecure') === '1' || params.get('allowInsecure') === '1'
  const obfsType = params.get('obfs')
  const obfsPassword = params.get('obfs-password')

  const outboundSpec: Record<string, unknown> = {
    type: 'hysteria2',
    server: address,
    server_port: port,
    password,
    tls: {
      enabled: true,
      server_name: sni,
      insecure
    },
    ...(obfsType && obfsPassword
      ? {
          obfs: {
            type: obfsType,
            password: obfsPassword
          }
        }
      : {})
  }

  return {
    id: makeNodeId(subscriptionId, rawUri),
    subscriptionId,
    name,
    protocol: 'hysteria2',
    address,
    port,
    countryCode: detectCountryCode(name, address),
    outboundSpec,
    // Hysteria2 / QUIC often drops large UDP datagrams (>800B) in games like Rocket League
    udpGameSafe: false
  }
}

function parseTrojan(rawUri: string, subscriptionId: string): ServerNode | null {
  const url = new URL(rawUri)
  const password = safeDecode(url.username)
  const address = url.hostname
  const port = Number(url.port || 443)
  if (!password || !address || !Number.isFinite(port) || port <= 0) return null

  const params = url.searchParams
  if (!params.get('security')) params.set('security', 'tls')
  const name = safeDecode(url.hash.slice(1)).trim() || `${address}:${port}`
  const { tls, transport } = buildTlsAndTransport(params, address)

  const outboundSpec: Record<string, unknown> = {
    type: 'trojan',
    server: address,
    server_port: port,
    password,
    ...(tls ? { tls } : {}),
    ...(transport ? { transport } : {})
  }

  return {
    id: makeNodeId(subscriptionId, rawUri),
    subscriptionId,
    name,
    protocol: 'trojan',
    address,
    port,
    countryCode: detectCountryCode(name, address),
    outboundSpec,
    udpGameSafe: true
  }
}

function parseShadowsocks(rawUri: string, subscriptionId: string): ServerNode | null {
  const withoutScheme = rawUri.slice(5)
  const hashIdx = withoutScheme.indexOf('#')
  const name = hashIdx >= 0 ? safeDecode(withoutScheme.slice(hashIdx + 1)).trim() : ''
  const mainPart = hashIdx >= 0 ? withoutScheme.slice(0, hashIdx) : withoutScheme
  const queryIdx = mainPart.indexOf('?')
  const authority = queryIdx >= 0 ? mainPart.slice(0, queryIdx) : mainPart

  let method = ''
  let password = ''
  let address = ''
  let port = 0

  if (authority.includes('@')) {
    const [userInfo, hostPort] = authority.split('@')
    const decodedUser = userInfo.includes(':')
      ? safeDecode(userInfo)
      : Buffer.from(normalizeBase64(userInfo), 'base64').toString('utf8')
    const sep = decodedUser.indexOf(':')
    if (sep < 0) return null
    method = decodedUser.slice(0, sep)
    password = decodedUser.slice(sep + 1)
    const lastColon = hostPort.lastIndexOf(':')
    if (lastColon < 0) return null
    address = hostPort.slice(0, lastColon).replace(/^\[|\]$/g, '')
    port = Number(hostPort.slice(lastColon + 1))
  } else {
    const decoded = Buffer.from(normalizeBase64(authority), 'base64').toString('utf8')
    const atIdx = decoded.lastIndexOf('@')
    if (atIdx < 0) return null
    const creds = decoded.slice(0, atIdx)
    const hostPort = decoded.slice(atIdx + 1)
    const sep = creds.indexOf(':')
    const lastColon = hostPort.lastIndexOf(':')
    if (sep < 0 || lastColon < 0) return null
    method = creds.slice(0, sep)
    password = creds.slice(sep + 1)
    address = hostPort.slice(0, lastColon).replace(/^\[|\]$/g, '')
    port = Number(hostPort.slice(lastColon + 1))
  }

  if (!method || !password || !address || !Number.isFinite(port) || port <= 0) return null

  const finalName = name || `${address}:${port}`
  const outboundSpec: Record<string, unknown> = {
    type: 'shadowsocks',
    server: address,
    server_port: port,
    method,
    password
  }

  return {
    id: makeNodeId(subscriptionId, rawUri),
    subscriptionId,
    name: finalName,
    protocol: 'shadowsocks' as ProxyProtocol,
    address,
    port,
    countryCode: detectCountryCode(finalName, address),
    outboundSpec,
    udpGameSafe: true
  }
}

export function parseSingBoxJsonOutbounds(rawJson: string, subscriptionId: string): ServerNode[] {
  try {
    const parsed = JSON.parse(rawJson) as { outbounds?: Array<Record<string, unknown>> }
    const outbounds = Array.isArray(parsed.outbounds)
      ? parsed.outbounds
      : Array.isArray(parsed)
        ? (parsed as Array<Record<string, unknown>>)
        : []

    const supported = new Set<ProxyProtocol>(['vless', 'hysteria2', 'trojan', 'shadowsocks'])
    const nodes: ServerNode[] = []
    for (const ob of outbounds) {
      const type = String(ob.type ?? '').toLowerCase() as ProxyProtocol
      const server = String(ob.server ?? '')
      const port = Number(ob.server_port ?? 0)
      if (!supported.has(type) || !server || server === '0.0.0.0' || !Number.isFinite(port) || port <= 0) {
        continue
      }
      const name = String(ob.tag ?? `${server}:${port}`).trim()
      const spec = { ...ob }
      delete spec.tag
      nodes.push({
        id: makeNodeId(subscriptionId, JSON.stringify(spec)),
        subscriptionId,
        name,
        protocol: type,
        address: server,
        port,
        countryCode: detectCountryCode(name, server),
        outboundSpec: spec,
        udpGameSafe: type !== 'hysteria2'
      })
    }
    return nodes
  } catch {
    return []
  }
}

export function parseXrayJsonConfig(rawJson: string, subscriptionId: string): ServerNode[] {
  try {
    const parsed = JSON.parse(rawJson) as {
      remarks?: string
      outbounds?: Array<Record<string, unknown>>
    }
    if (!Array.isArray(parsed.outbounds)) return []

    const supported = new Set(['vless', 'vmess', 'trojan', 'shadowsocks', 'hysteria', 'hysteria2'])
    const nodes: ServerNode[] = []

    for (const ob of parsed.outbounds) {
      const proto = String(ob.protocol ?? '').toLowerCase()
      if (!supported.has(proto)) continue

      const settings = (ob.settings ?? {}) as Record<string, unknown>
      let address = ''
      let port = 443

      if (Array.isArray(settings.vnext) && settings.vnext[0]) {
        const v = settings.vnext[0] as Record<string, unknown>
        address = String(v.address ?? '')
        port = Number(v.port ?? 443)
      } else if (Array.isArray(settings.servers) && settings.servers[0]) {
        const s = settings.servers[0] as Record<string, unknown>
        address = String(s.address ?? '')
        port = Number(s.port ?? 443)
      } else if (typeof settings.address === 'string') {
        address = settings.address
        port = Number(settings.port ?? 443)
      }

      if (!address || address === '0.0.0.0' || !Number.isFinite(port) || port <= 0) continue

      const stream = (ob.streamSettings ?? {}) as Record<string, unknown>
      const netType = String(stream.network ?? '').toLowerCase()
      const name = String(parsed.remarks ?? ob.tag ?? `${address}:${port}`).trim()
      const cleanOb = { ...ob, tag: 'proxy' }

      nodes.push({
        id: makeNodeId(subscriptionId, `${name}:${JSON.stringify(cleanOb)}`),
        subscriptionId,
        name,
        protocol: 'xray-json',
        address,
        port,
        countryCode: detectCountryCode(name, address),
        outboundSpec: {
          type: 'socks',
          server: '127.0.0.1',
          server_port: 12088,
          version: '5'
        },
        xrayOutbound: cleanOb,
        udpGameSafe: proto !== 'hysteria' && proto !== 'hysteria2' && netType !== 'hysteria'
      })
    }
    return nodes
  } catch {
    return []
  }
}

export function parseSubscriptionBody(body: string, subscriptionId: string): ServerNode[] {
  const trimmed = body.trim()
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const sbNodes = parseSingBoxJsonOutbounds(trimmed, subscriptionId)
    if (sbNodes.length > 0) return sbNodes
    const xrayNodes = parseXrayJsonConfig(trimmed, subscriptionId)
    if (xrayNodes.length > 0) return xrayNodes
  }

  const decoded = tryDecodeBase64Text(trimmed)
  if (decoded.trim().startsWith('{') || decoded.trim().startsWith('[')) {
    const sbNodes = parseSingBoxJsonOutbounds(decoded, subscriptionId)
    if (sbNodes.length > 0) return sbNodes
    const xrayNodes = parseXrayJsonConfig(decoded, subscriptionId)
    if (xrayNodes.length > 0) return xrayNodes
  }

  const lines = decoded.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const nodes: ServerNode[] = []
  const seen = new Set<string>()
  for (const line of lines) {
    const node = parseProxyUri(line, subscriptionId)
    if (node && !seen.has(node.id)) {
      seen.add(node.id)
      nodes.push(node)
    }
  }
  return nodes
}

function fetchViaHttpProxy(
  targetUrl: string,
  proxyPort: number,
  timeoutMs = 12000,
  redirectsLeft = 3
): Promise<{ status: number; headers: Record<string, string | undefined>; body: string }> {
  return new Promise((resolve, reject) => {
    let parsed: URL
    try {
      parsed = new URL(targetUrl)
    } catch {
      reject(new Error('Некорректный URL подписки'))
      return
    }
    const isHttps = parsed.protocol === 'https:'
    const port = Number(parsed.port || (isHttps ? 443 : 80))
    const reqPath = `${parsed.pathname || '/'}${parsed.search || ''}`
    const baseHeaders: Record<string, string> = {
      Host: parsed.host,
      'User-Agent': 'v2rayN/7.10',
      'Cache-Control': 'no-cache, no-store',
      Pragma: 'no-cache',
      Connection: 'close'
    }

    let settled = false
    const done = (fn: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn()
    }

    const timer = setTimeout(() => {
      done(() => reject(new Error('Таймаут загрузки подписки через VPN')))
    }, timeoutMs)

    const handleResponse = (res: http.IncomingMessage): void => {
      const status = res.statusCode ?? 0
      const loc = typeof res.headers.location === 'string' ? res.headers.location : undefined
      if (status >= 300 && status < 400 && loc && redirectsLeft > 0) {
        res.resume()
        const nextUrl = new URL(loc, targetUrl).toString()
        done(() => {
          void fetchViaHttpProxy(nextUrl, proxyPort, timeoutMs, redirectsLeft - 1).then(resolve, reject)
        })
        return
      }
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => {
        const hdrs: Record<string, string | undefined> = {}
        for (const [k, v] of Object.entries(res.headers)) {
          hdrs[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v
        }
        done(() => resolve({ status, headers: hdrs, body: Buffer.concat(chunks).toString('utf8') }))
      })
      res.on('error', (err) => done(() => reject(err)))
    }

    if (!isHttps) {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: proxyPort,
          method: 'GET',
          path: targetUrl,
          headers: baseHeaders
        },
        handleResponse
      )
      req.on('error', (err) => done(() => reject(err)))
      req.end()
      return
    }

    const connectReq = http.request({
      host: '127.0.0.1',
      port: proxyPort,
      method: 'CONNECT',
      path: `${parsed.hostname}:${port}`
    })
    connectReq.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy()
        done(() => reject(new Error(`Прокси отклонил CONNECT (${res.statusCode})`)))
        return
      }
      const tlsSock = tls.connect({ socket, servername: parsed.hostname })
      const req = https.request(
        {
          hostname: parsed.hostname,
          port,
          path: reqPath,
          method: 'GET',
          headers: baseHeaders,
          createConnection: () => tlsSock
        },
        handleResponse
      )
      req.on('error', (err) => {
        tlsSock.destroy()
        done(() => reject(err))
      })
      tlsSock.on('error', (err) => done(() => reject(err)))
      req.end()
    })
    connectReq.on('error', (err) => done(() => reject(err)))
    connectReq.end()
  })
}

export function reconcileConfigAfterServerRefresh(
  cfg: AppConfig,
  oldServers: ServerNode[],
  newServers: ServerNode[],
  refreshedSubIds: ReadonlySet<string>
): {
  serverGroups: ServerGroup[]
  serverCustomizations: AppConfig['serverCustomizations']
  activeMainServerId: string | null
  defaultGameServerId: string | null
} {
  const validIds = new Set(newServers.map((s) => s.id))
  const idRemap = new Map<string, string>()

  for (const subId of refreshedSubIds) {
    const oldSub = oldServers.filter((s) => s.subscriptionId === subId)
    const newSub = newServers.filter((s) => s.subscriptionId === subId)
    const newById = new Set(newSub.map((s) => s.id))

    const newByName = new Map<string, ServerNode>()
    const newByEndpoint = new Map<string, ServerNode>()
    for (const ns of newSub) {
      const nameKey = ns.name.trim().toLowerCase()
      if (nameKey && !newByName.has(nameKey)) newByName.set(nameKey, ns)
      const epKey = `${ns.protocol}:${ns.address.toLowerCase()}:${ns.port}`
      if (!newByEndpoint.has(epKey)) newByEndpoint.set(epKey, ns)
    }

    for (const os of oldSub) {
      if (newById.has(os.id)) continue
      const byName = newByName.get(os.name.trim().toLowerCase())
      if (byName) {
        idRemap.set(os.id, byName.id)
        continue
      }
      const byEp = newByEndpoint.get(`${os.protocol}:${os.address.toLowerCase()}:${os.port}`)
      if (byEp) {
        idRemap.set(os.id, byEp.id)
      }
    }
  }

  const remapId = (id: string): string => idRemap.get(id) ?? id

  const serverGroups: ServerGroup[] = (cfg.serverGroups ?? []).map((g) => {
    const seen = new Set<string>()
    const nextIds: string[] = []
    for (const sid of g.serverIds) {
      const mapped = remapId(sid)
      if (validIds.has(mapped) && !seen.has(mapped)) {
        seen.add(mapped)
        nextIds.push(mapped)
      }
    }
    return { ...g, serverIds: nextIds }
  })

  const serverCustomizations: AppConfig['serverCustomizations'] = {}
  for (const [k, v] of Object.entries(cfg.serverCustomizations ?? {})) {
    const mapped = remapId(k)
    if (validIds.has(mapped)) {
      serverCustomizations[mapped] = v
    }
  }

  const remappedMain = cfg.activeMainServerId ? remapId(cfg.activeMainServerId) : null
  const activeMainServerId =
    remappedMain && validIds.has(remappedMain) ? remappedMain : newServers[0]?.id ?? null

  const remappedGame = cfg.defaultGameServerId ? remapId(cfg.defaultGameServerId) : null
  const defaultGameServerId =
    remappedGame && validIds.has(remappedGame)
      ? remappedGame
      : newServers.find((s) => s.udpGameSafe)?.id ?? null

  return { serverGroups, serverCustomizations, activeMainServerId, defaultGameServerId }
}

export async function fetchSubscription(
  url: string,
  subscriptionId: string,
  fallbackName: string,
  proxyPort?: number
): Promise<{ meta: SubscriptionMeta; servers: ServerNode[] }> {
  const trimmed = url.trim()

  // Allow pasting direct proxy URI(s) or sing-box JSON directly instead of an HTTP URL
  if (
    /^(vless|hysteria2|hy2|trojan|ss):\/\//i.test(trimmed) ||
    trimmed.startsWith('{') ||
    trimmed.startsWith('[')
  ) {
    const servers = parseSubscriptionBody(trimmed, subscriptionId)
    if (servers.length === 0) {
      throw new Error('Не удалось распознать серверы в вставленной ссылке/JSON.')
    }
    return {
      meta: {
        id: subscriptionId,
        name: fallbackName || servers[0].name,
        url: 'manual://imported',
        updatedAt: Date.now(),
        autoUpdateHours: 0
      },
      servers
    }
  }

  const cleanUrl = trimmed.startsWith('happ://add/') ? trimmed.slice('happ://add/'.length) : trimmed
  let body = ''
  let profileTitleHdr: string | null | undefined
  let userinfoHdr: string | null | undefined
  let intervalHdr: string | null | undefined

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 12000)

  try {
    const res = await fetch(cleanUrl, {
      method: 'GET',
      headers: {
        // Use neutral v2ray-compatible User-Agent so providers return standard URI base64 lists
        'User-Agent': 'v2rayN/7.10',
        'Cache-Control': 'no-cache, no-store',
        Pragma: 'no-cache'
      },
      signal: controller.signal
    })
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} при загрузке подписки`)
    }
    body = await res.text()
    profileTitleHdr = res.headers.get('profile-title')
    userinfoHdr = res.headers.get('subscription-userinfo')
    intervalHdr = res.headers.get('profile-update-interval')
  } catch (directErr) {
    if (!proxyPort) {
      throw directErr
    }
    const viaProxy = await fetchViaHttpProxy(cleanUrl, proxyPort, 12000)
    if (viaProxy.status < 200 || viaProxy.status >= 300) {
      throw new Error(`HTTP ${viaProxy.status} при загрузке подписки через VPN`)
    }
    body = viaProxy.body
    profileTitleHdr = viaProxy.headers['profile-title']
    userinfoHdr = viaProxy.headers['subscription-userinfo']
    intervalHdr = viaProxy.headers['profile-update-interval']
  } finally {
    clearTimeout(timeout)
  }

  const servers = parseSubscriptionBody(body, subscriptionId)
  if (servers.length === 0) {
    throw new Error(
      'Подписка не вернула поддерживаемых серверов (если это закрытая подписка вроде ZiP, добавьте её через кнопку «JSON»)'
    )
  }
  const title = decodeProfileTitle(profileTitleHdr, fallbackName)
  const traffic = parseSubscriptionUserinfo(userinfoHdr)
  const updateHoursRaw = Number(intervalHdr)
  const autoUpdateHours =
    Number.isFinite(updateHoursRaw) && updateHoursRaw > 0 ? updateHoursRaw : 6

  const meta: SubscriptionMeta = {
    id: subscriptionId,
    name: title,
    url: cleanUrl,
    updatedAt: Date.now(),
    autoUpdateHours,
    traffic
  }
  return { meta, servers }
}
