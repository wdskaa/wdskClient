export type DomainAction = 'vpn' | 'direct_zapret' | 'direct' | 'block'
export type DomainMatchType = 'domain_suffix' | 'domain' | 'domain_keyword'
export type AppRoutingAction = 'vpn' | 'direct_zapret'

export interface DomainRule {
  id: string
  pattern: string
  matchType: DomainMatchType
  action: DomainAction
  enabled: boolean
  syncToZapret: boolean
  note?: string
}

export interface AppTunRule {
  id: string
  processName: string
  displayName: string
  action?: AppRoutingAction
  enabled: boolean
  preferredServerId: string | null
  autoActivateTun: boolean
}

export interface GameAppRule {
  id: string
  processName: string
  displayName: string
  enabled: boolean
}
