import type { AppConfig, CursorEffectsConfig, GameHudConfig, HotkeysConfig } from './types/config'
import { DEFAULT_LAYOUT_CONFIG } from './layoutPresets'
import { DEFAULT_ANIMATION_CONFIG } from './animationPresets'

export const DEFAULT_GAME_HUD_CONFIG: GameHudConfig = {
  enabled: true,
  syncAccentColor: true,
  corner: 'top-right',
  durationMs: 4200,
  showOnAutoConnect: true
}

export const DEFAULT_CURSOR_EFFECTS: CursorEffectsConfig = {
  enabled: true,
  effect: 'antigravity',
  colorMode: 'antigravity',
  layer: 'over-ui',
  intensity: 65,
  radius: 200,
  speed: 1.0,
  size: 1.0,
  clickBurst: true
}

export const DEFAULT_HOTKEYS_CONFIG: HotkeysConfig = {
  enabled: true,
  bindings: {
    toggleConnect: 'CommandOrControl+Alt+V',
    nextServer: 'CommandOrControl+Alt+N',
    cycleRoutingMode: 'CommandOrControl+Alt+M',
    toggleWindow: 'CommandOrControl+Alt+W',
    toggleZapret: 'CommandOrControl+Alt+Z'
  }
}

export const DEFAULT_MIXED_PORT = 12080
export const DEFAULT_CLASH_API_PORT = 19090
export const DEFAULT_HAPP_SOCKS_PORT = 10808
export const IGNORED_HAPP_PORTS = [11111]

export const DEFAULT_SINGBOX_PATH = 'C:\\Program Files\\FlyFrogLLC\\Happ\\tun\\sing-box.exe'
export const DEFAULT_XRAY_PATH = 'C:\\Program Files\\FlyFrogLLC\\Happ\\core\\xray.exe'
export const DEFAULT_HAPP_EXE_PATH = 'C:\\Program Files\\FlyFrogLLC\\Happ\\Happ.exe'
export const DEFAULT_PAC_PATH = ''
export const DEFAULT_ZAPRET_ROOT = ''
export const DEFAULT_ZAPRET_USER_LIST = ''

export const DEFAULT_CONFIG: AppConfig = {
  schemaVersion: 1,
  mode: 'core',
  activeMainServerId: null,
  defaultGameServerId: null,
  autoSwitchGameServer: false,
  gameHud: { ...DEFAULT_GAME_HUD_CONFIG },
  autoStartMinimized: false,
  autoConnectOnLaunch: false,
  minimizeToTrayOnClose: true,
  onboardingCompleted: false,
  lastSeenChangelogVersion: null,
  hotkeys: {
    enabled: DEFAULT_HOTKEYS_CONFIG.enabled,
    bindings: { ...DEFAULT_HOTKEYS_CONFIG.bindings }
  },
  uiScale: 1,
  layout: DEFAULT_LAYOUT_CONFIG,
  serverGroups: [],
  ungroupedServersCollapsed: false,
  serverCustomizations: {},
  network: {
    routingMode: 'system-proxy',
    autoFailoverEnabled: true,
    mixedPort: DEFAULT_MIXED_PORT,
    clashApiPort: DEFAULT_CLASH_API_PORT,
    happSocksPort: DEFAULT_HAPP_SOCKS_PORT,
    happExePath: DEFAULT_HAPP_EXE_PATH,
    happAutoStartMinimized: true,
    singBoxPath: DEFAULT_SINGBOX_PATH,
    pacFilePath: DEFAULT_PAC_PATH,
    tunEnabled: false,
    tunStack: 'mixed',
    tunMtu: 1280,
    guardMode: 'coexist',
    syncChromePolicies: true
  },
  zapret: {
    rootDir: DEFAULT_ZAPRET_ROOT,
    serviceName: 'zapret',
    userListPath: DEFAULT_ZAPRET_USER_LIST,
    preserveGameFilterPorts: '49152-65535',
    activeStrategyFile: 'general (ALT11).bat'
  },
  theme: {
    wallpaper: {
      type: 'none',
      localPath: null,
      dualModeEnabled: false,
      connectedType: 'none',
      connectedLocalPath: null,
      history: [],
      connectedHistory: [],
      dimOpacity: 0.56,
      blurPx: 0,
      pauseWhenHidden: true
    },
    ambilight: {
      enabled: false,
      intervalMs: 400,
      smoothingAlpha: 0.18,
      manualAccentHex: '#7c5cff',
      lastLiveAccentHex: null
    },
    connectButton: {
      shape: 'circle',
      customSvgPath: null,
      customImagePath: null,
      dualModeEnabled: false,
      connectedImagePath: null,
      history: [],
      connectedHistory: [],
      customImagePulseAutoColor: true,
      neonGlow: true,
      pulseRing: true
    },
    surface: {
      cleanMode: false,
      cardOpacity: 62,
      glassBlur: true,
      lightEffects: true,
      animations: true,
      glowStrength: 62
    },
    animations: { ...DEFAULT_ANIMATION_CONFIG },
    cursorEffects: { ...DEFAULT_CURSOR_EFFECTS }
  },
  subscriptions: [],
  domainRules: [],
  appTunRules: [],
  gameRules: []
}
