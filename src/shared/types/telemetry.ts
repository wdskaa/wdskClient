import type { CoreMode } from './config'

export type ConnectionState = 'disconnected' | 'connecting' | 'connected' | 'reloading' | 'error'

export type TunMode = 'off' | 'scoped' | 'full-intercept' | 'full-system'

export interface CoreStatus {
  state: ConnectionState
  mode: CoreMode
  tunActive: boolean
  tunMode?: TunMode
  dnsGuardActive?: boolean
  fallbackProcessNames?: string[]
  happAlive: boolean
  mixedPort: number
  clashApiPort: number
  activeMainServerId: string | null
  activeGameServerId: string | null
  startedAt: number | null
  error?: string
}

export interface TrafficTick {
  upBps: number
  downBps: number
  sessionUpBytes: number
  sessionDownBytes: number
  pingMs: number | null
  jitterMs: number | null
  timestamp: number
}

export interface IpGeoInfo {
  ip: string
  countryCode: string
  city?: string
  asn?: string
  colo?: string
  updatedAt: number
}

export interface UdpTestResult {
  sent: number
  received: number
  lossPercent: number
  avgPingMs: number
  minPingMs: number
  maxPingMs: number
  jitterMs: number
  largePacketPassed: boolean
  largePacketLossPercent: number
}

export interface SpeedtestResult {
  id: string
  timestamp: number
  mode: CoreMode
  serverName: string
  exitIp: string
  countryCode: string
  downloadMbps: number
  uploadMbps: number
  pingMs: number
  jitterMs: number
  udp?: UdpTestResult
}

export interface ZapretProbeStatus {
  strategyFile: string
  youtubeOk: boolean
  discordVoiceOk: boolean
  robloxUdpOk: boolean
  codeMlAiOk: boolean
  score: number
  avgLatencyMs: number
  details?: string
}
