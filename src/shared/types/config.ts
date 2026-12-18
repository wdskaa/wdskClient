import type { SubscriptionMeta, ServerGroup } from './server'
import type { DomainRule, AppTunRule, GameAppRule } from './routing'
import type { LayoutStateConfig, ServerCustomization } from './layout'

export type CoreMode = 'core' | 'happ-bridge'
export type RoutingMode = 'hybrid' | 'system-proxy' | 'tun'
export type GameHudCorner = 'top-right' | 'top-left' | 'bottom-right' | 'bottom-left'

export interface GameHudConfig {
  enabled: boolean
  syncAccentColor: boolean
  corner: GameHudCorner
  durationMs: number
  showOnAutoConnect?: boolean
}
export type HotkeyAction =
  | 'toggleConnect'
  | 'nextServer'
  | 'cycleRoutingMode'
  | 'toggleWindow'
  | 'toggleZapret'

export interface HotkeysConfig {
  enabled: boolean
  bindings: Record<HotkeyAction, string>
}
export type ConnectButtonShape =
  | 'circle'
  | 'heart'
  | 'star'
  | 'shield'
  | 'crystal'
  | 'hexagon'
  | 'custom'

export type WallpaperType = 'none' | 'image' | 'gif' | 'video'
export type GuardMode = 'takeover' | 'coexist' | 'disabled'

export type TabTransitionMode = 'fade' | 'slide' | 'zoom' | 'blur-fade' | 'none'
export type PulseMode = 'ripple' | 'breathe' | 'double-wave' | 'heartbeat' | 'off'
export type AnimationPresetId = 'soft' | 'dynamic' | 'energetic' | 'minimal' | 'custom'

export type CursorEffectType =
  | 'antigravity'
  | 'orb-follow'
  | 'particles-trail'
  | 'ribbon'
  | 'constellation'
  | 'gravity-grid'
  | 'hearts'
  | 'sparkles'

export type CursorColorMode = 'accent' | 'antigravity' | 'rainbow'
export type CursorLayerMode = 'behind-ui' | 'over-ui'

export interface CursorEffectsConfig {
  enabled: boolean
  effect: CursorEffectType
  colorMode: CursorColorMode
  layer: CursorLayerMode
  intensity: number // 20..100 (%)
  radius: number // 80..360 (px)
  speed: number // 0.3..2.5 (x)
  size: number // 0.5..2.0 (x)
  clickBurst: boolean
}

export interface AnimationConfig {
  enabled: boolean
  preset: AnimationPresetId
  tabTransition: TabTransitionMode
  tabDurationMs: number
  pulseMode: PulseMode
  pulseSpeedSec: number
  pulseIntensity: number
  pulseWhenDisconnected: boolean
  microInteractions: boolean
  ambientOrbs: boolean
  speedMultiplier: number
}

export interface MediaHistoryItem {
  path: string
  type: Exclude<WallpaperType, 'none'>
  addedAt: number
}

export interface ThemeConfig {
  wallpaper: {
    type: WallpaperType
    localPath: string | null
    dualModeEnabled: boolean
    connectedType: WallpaperType
    connectedLocalPath: string | null
    history: MediaHistoryItem[]
    connectedHistory: MediaHistoryItem[]
    dimOpacity: number
    blurPx: number
    pauseWhenHidden: boolean
  }
  ambilight: {
    enabled: boolean
    intervalMs: number
    smoothingAlpha: number
    manualAccentHex: string
    lastLiveAccentHex?: string | null
  }
  connectButton: {
    shape: ConnectButtonShape
    customSvgPath: string | null
    customImagePath: string | null
    dualModeEnabled: boolean
    connectedImagePath: string | null
    history: string[]
    connectedHistory: string[]
    customImagePulseAutoColor: boolean
    neonGlow: boolean
    pulseRing: boolean
  }
  surface: {
    cleanMode: boolean
    cardOpacity: number
    glassBlur: boolean
    lightEffects: boolean
    animations: boolean
    glowStrength: number
  }
  animations: AnimationConfig
  cursorEffects: CursorEffectsConfig
}

export interface NetworkConfig {
  routingMode: RoutingMode
  autoFailoverEnabled: boolean
  mixedPort: number
  clashApiPort: number
  happSocksPort: number
  happExePath: string
  happAutoStartMinimized: boolean
  singBoxPath: string
  pacFilePath: string
  tunEnabled: boolean
  tunStack: 'mixed' | 'gvisor' | 'system'
  tunMtu: number
  guardMode: GuardMode
  syncChromePolicies: boolean
}

export interface ZapretConfig {
  rootDir: string
  serviceName: string
  userListPath: string
  preserveGameFilterPorts: string
  activeStrategyFile: string | null
}

export interface AppConfig {
  schemaVersion: 1
  mode: CoreMode
  activeMainServerId: string | null
  defaultGameServerId: string | null
  autoSwitchGameServer?: boolean
  gameHud: GameHudConfig
  autoStartMinimized: boolean
  autoConnectOnLaunch: boolean
  minimizeToTrayOnClose: boolean
  onboardingCompleted?: boolean
  lastSeenChangelogVersion?: string | null
  hotkeys: HotkeysConfig
  uiScale: number
  layout: LayoutStateConfig
  serverGroups: ServerGroup[]
  ungroupedServersCollapsed?: boolean
  serverCustomizations: Record<string, ServerCustomization>
  network: NetworkConfig
  zapret: ZapretConfig
  theme: ThemeConfig
  subscriptions: SubscriptionMeta[]
  domainRules: DomainRule[]
  appTunRules: AppTunRule[]
  gameRules: GameAppRule[]
}
