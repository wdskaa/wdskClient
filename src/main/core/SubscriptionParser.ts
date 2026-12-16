import crypto from 'crypto'
import type { ProxyProtocol, ServerNode, SubscriptionMeta, SubscriptionTraffic } from '../../shared/types/server'

const COUNTRY_HINTS: Array<[RegExp, string]> = [
  [/🇳🇱|нидерланд|netherland|\bnl\b|amsterdam/i, 'NL'],
  [/🇩🇪|герман|german|\bde\b|frankfurt|nuremberg|munich/i, 'DE'],
  [/🇵🇱|польш|poland|\bpl\b|warsaw|gdansk/i, 'PL'],
  [/🇫🇮|финлянд|finland|\bfi\b|helsinki/i, 'FI'],
  [/🇬🇧|британ|великобрит|\bgb\b|\buk\b|london|manchester/i, 'GB'],
  [/🇺🇸|сша|америк|\bus\b|\busa\b|new york|kansas|dallas/i, 'US'],
  [/🇷🇺|росси|russia|\bru\b|moscow/i, 'RU'],
  [/🇫🇷|франц|france|\bfr\b|paris/i, 'FR'],
  [/🇸🇪|швец|sweden|\bse\b|stockholm/i, 'SE'],
  [/🇨🇭|швейцар|switzerland|\bch\b|zurich/i, 'CH'],
  [/🇹🇷|турц|turkey|\btr\b|istanbul/i, 'TR'],
  [/🇸🇬|сингапур|singapore|\bsg\b/i, 'SG'],
  [/🇯🇵|япон|japan|\bjp\b|tokyo/i, 'JP']
]

export function detectCountryCode(name: string, address: string): string {
  const hay = `${name} ${address}`
  for (const [regex, code] of COUNTRY_HINTS) {
    if (regex.test(hay)) return code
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

export async function fetchSubscription(
  url: string,
  subscriptionId: string,
  fallbackName: string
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
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 12000)

  try {
    const res = await fetch(cleanUrl, {
      method: 'GET',
      headers: {
        // Use neutral v2ray-compatible User-Agent so providers return standard URI base64 lists
        'User-Agent': 'v2rayN/7.10'
      },
      signal: controller.signal
    })
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} при загрузке подписки`)
    }
    const body = await res.text()
    const servers = parseSubscriptionBody(body, subscriptionId)
    if (servers.length === 0) {
      throw new Error(
        'Подписка не вернула поддерживаемых серверов (если это закрытая подписка вроде ZiP, используйте режим «Мост к Happ»)'
      )
    }
    const title = decodeProfileTitle(res.headers.get('profile-title'), fallbackName)
    const traffic = parseSubscriptionUserinfo(res.headers.get('subscription-userinfo'))
    const updateHoursRaw = Number(res.headers.get('profile-update-interval'))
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
  } finally {
    clearTimeout(timeout)
  }
}
