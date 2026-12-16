export type ProxyProtocol = 'vless' | 'hysteria2' | 'trojan' | 'shadowsocks' | 'xray-json'
export type ServerGroupIcon = 'folder' | 'gamepad' | 'zap' | 'globe' | 'shield' | 'star' | 'rocket' | 'lock'

export interface ServerGroup {
  id: string
  name: string
  color: string
  icon: ServerGroupIcon
  collapsed: boolean
  serverIds: string[]
  order: number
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
