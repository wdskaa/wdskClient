export type ProxyProtocol =
  | 'vless'
  | 'hysteria2'
  | 'trojan'
  | 'shadowsocks'
  | 'xray-json'
  | 'socks'
  | 'http'
export type ServerGroupIcon = 'folder' | 'gamepad' | 'zap' | 'globe' | 'shield' | 'star' | 'rocket' | 'lock'

export interface ServerGroup {
  id: string
  name: string
  color: string
  icon: ServerGroupIcon
  collapsed: boolean
  serverIds: string[]
  order: number
  subscriptionId?: string
}

export interface SubscriptionTraffic {
  uploadBytes: number
  downloadBytes: number
  totalBytes: number
  expireTimestamp?: number
}

export interface SubscriptionMeta {
  id: string
  name: string
  url: string
  updatedAt: number
  autoUpdateHours: number
  traffic?: SubscriptionTraffic
}

export interface ServerNode {
  id: string
  subscriptionId: string
  name: string
  protocol: ProxyProtocol
  address: string
  port: number
  countryCode: string
  outboundSpec: Record<string, unknown>
  xrayOutbound?: Record<string, unknown>
  rawJson?: string
  udpGameSafe: boolean
  lastLatencyMs?: number | null
  lastSpeedMbps?: number | null
}

export function formatProtocolLabel(
  server: Pick<ServerNode, 'protocol' | 'outboundSpec'>
): string {
  if (server.protocol === 'xray-json') return 'JSON'
  if (server.protocol === 'socks') {
    const ver = String(server.outboundSpec?.version ?? '5').toLowerCase()
    if (ver === '4') return 'SOCKS4'
    if (ver === '4a') return 'SOCKS4A'
    return 'SOCKS5'
  }
  if (server.protocol === 'http') {
    const tls = server.outboundSpec?.tls as { enabled?: boolean } | undefined
    return tls?.enabled ? 'HTTPS' : 'HTTP'
  }
  return server.protocol
}
