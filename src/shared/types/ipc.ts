import type { AppConfig, CoreMode, GameHudCorner, HotkeyAction, RoutingMode, ThemeConfig } from './config'
import type { LayoutStateConfig } from './layout'
import type { ServerNode, SubscriptionMeta } from './server'
import type { AppRoutingAction, DomainAction, DomainMatchType, DomainRule, AppTunRule } from './routing'
import type {
  CoreStatus,
  TrafficTick,
  IpGeoInfo,
  SpeedtestResult,
  ZapretProbeStatus
} from './telemetry'

export type NavTabId = 'dashboard' | 'servers' | 'rules' | 'speed' | 'extras' | 'settings'

export interface ClipboardImportResult {
  ok: boolean
  message: string
  addedCount: number
  skippedDuplicates?: number
}

export interface AppNoticePayload {
  level: 'info' | 'warn' | 'error' | 'success'
  title: string
  message: string
}

export interface RuleProbeResult {
  ok: boolean
  latencyMs: number | null
  via: 'proxy' | 'direct' | 'tun'
  target: string
  summary: string
  warnings?: string[]
}

export interface LiveConnectionItem {
  id: string
  host: string
  destinationIP: string
  destinationPort: string
  processName: string
  rule: string
  chains: string[]
  upload: number
  download: number
  start: string
}

export interface HotkeySyncResult {
  registered: Partial<Record<HotkeyAction, boolean>>
  conflicts: Partial<Record<HotkeyAction, string>>
}

export interface PanicResetReport {
  killedProcesses: number
  winInetClean: boolean
  envClean: boolean
  dnsFlushed: boolean
  zapretRestarted: boolean | null
  errors: string[]
}

export interface StartupDiagnosticsReport {
  checkedAt: number
  isAdmin: boolean
  binDir: string
  missingBinaries: string[]
  conflictingDpiProcesses: Array<{ pid: number; name: string; path: string }>
  sanitizedMediaCount: number
}

export interface WdskThemePreset {
  kind: 'wdsk-theme-preset'
  version: 1
  exportedAt: number
  uiScale: number
  theme: ThemeConfig
  layout: LayoutStateConfig
}

export type GameHudKind = 'enter' | 'exit' | 'already-active' | 'auto-connect' | 'update-available'

export interface GameHudPayload {
  id: number
  kind: GameHudKind
  corner: GameHudCorner
  durationMs: number
  titleLine: string
  subtitlePrefix?: string
  serverName: string
  countryCode: string
  latencyMs?: number | null
  badgeText?: string
  accentHex: string
  accentRgb: string
  useBrandGradient: boolean
  isDisconnected?: boolean
}

export type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'available'
  | 'up-to-date'
  | 'downloading'
  | 'verifying'
  | 'installing'
  | 'error'

export interface UpdateReleaseInfo {
  version: string
  displayVersion: string
  publishedAt: string
  releaseUrl: string
  assetName: string
  rawAssetName?: string
  assetUrl: string
  assetSize: number
  assetDigestSha256?: string | null
  checksumAssetUrl?: string | null
  checksumAssetName?: string | null
  checksumAssetKind?: 'sums' | 'single' | null
}

export interface UpdateProgress {
  downloadedBytes: number
  totalBytes: number
  percent: number
  speedBps: number
}

export interface UpdateState {
  phase: UpdatePhase
  currentVersion: string
  latest: UpdateReleaseInfo | null
  progress: UpdateProgress | null
  error: string | null
  isInstalledCopy: boolean
  checkedAt: number | null
}

export interface PushEventMap {
  'core:state': CoreStatus
  'telemetry:tick': TrafficTick
  'telemetry:ip': IpGeoInfo | null
  'config:updated': AppConfig
  'servers:updated': ServerNode[]
  'ui:navigate': NavTabId
  'tray:opened': { resetToMain: boolean; skipSync?: boolean }
  'window:visibility': { hidden: boolean }
  'app:notice': AppNoticePayload
  'diagnostics:updated': StartupDiagnosticsReport
  'server:testProgress': {
    serverId: string
    latencyMs: number | null
    done: number
    total: number
  }
  'speedtest:progress': {
    phase: 'ping' | 'dl' | 'ul' | 'udp'
    currentMbps?: number
    progressPct: number
  }
  'zapret:doctorLog': {
    line: string
    progressPct: number
    currentStrategy?: string
  }
  'process:gameDetected': {
    processName: string
    active: boolean
    tunSwitched: boolean
  }
  'hud:show': GameHudPayload
  'hud:hide': { id: number }
  'updater:state': UpdateState
}

export interface WdskApi {
  config: {
    get(): Promise<AppConfig>
    patch(partial: DeepPartial<AppConfig>): Promise<AppConfig>
    exportToFile(): Promise<string | null>
    importFromFile(): Promise<AppConfig | null>
    exportTheme(): Promise<string | null>
    importTheme(): Promise<AppConfig | null>
    pickMediaFile(kind: 'wallpaper' | 'svg' | 'exe'): Promise<string | null>
    setAutoStart(enabled: boolean): Promise<boolean>
    openDataDir(): Promise<void>
  }
  core: {
    connect(): Promise<CoreStatus>
    disconnect(): Promise<CoreStatus>
    setMode(mode: CoreMode): Promise<CoreStatus>
    setRoutingMode(mode: RoutingMode): Promise<CoreStatus>
    selectServer(serverId: string, role: 'main' | 'game'): Promise<CoreStatus>
    getStatus(): Promise<CoreStatus>
    launchHappMinimized(): Promise<boolean>
  }
  servers: {
    list(): Promise<ServerNode[]>
    addSubscription(url: string, customName?: string): Promise<{ meta: SubscriptionMeta; servers: ServerNode[] }>
    upsertJsonServer(payload: { id?: string; name?: string; rawJson: string }): Promise<ServerNode[]>
    deleteServer(id: string): Promise<ServerNode[]>
    removeSubscription(id: string): Promise<void>
    refreshSubscriptions(id?: string): Promise<ServerNode[]>
    autoTestAll(): Promise<ServerNode[]>
    cancelAutoTest(): Promise<void>
  }
  routing: {
    upsertDomainRule(rule: Omit<DomainRule, 'id'> & { id?: string }): Promise<DomainRule[]>
    deleteDomainRule(id: string): Promise<DomainRule[]>
    upsertAppRule(rule: Omit<AppTunRule, 'id'> & { id?: string }): Promise<AppTunRule[]>
    deleteAppRule(id: string): Promise<AppTunRule[]>
    forceSyncAll(): Promise<{ pac: boolean; singBox: boolean; zapretList: boolean; chromePolicy: boolean }>
    getLiveConnections(): Promise<LiveConnectionItem[]>
    probeDomain(payload: {
      pattern: string
      matchType?: DomainMatchType
      action: DomainAction
    }): Promise<RuleProbeResult>
    probeApp(payload: { processName: string; action: AppRoutingAction }): Promise<RuleProbeResult>
  }
  speedtest: {
    runFull(options: { includeUdp: boolean }): Promise<SpeedtestResult>
    cancel(): Promise<void>
    getHistory(): Promise<SpeedtestResult[]>
    clearHistory(): Promise<void>
  }
  extras: {
    checkZapretHealth(): Promise<ZapretProbeStatus>
    getZapretServiceStatus(): Promise<{ installed: boolean; running: boolean; detectedRootDir: string | null }>
    toggleZapretService(): Promise<{ installed: boolean; running: boolean; detectedRootDir: string | null; error?: string }>
    detectOrPickZapretDir(mode: 'auto' | 'pick'): Promise<{ rootDir: string | null; userListPath: string | null }>
    runZapretDoctor(applyBest: boolean): Promise<{ appliedStrategy: string | null; results: ZapretProbeStatus[] }>
    cancelZapretDoctor(): Promise<void>
    rollbackZapret(): Promise<boolean>
    enforceWinGuardNow(): Promise<{ winInetClean: boolean; envClean: boolean; legacyGuardKilled: boolean }>
    panicResetNetwork(): Promise<PanicResetReport>
    launchAiApp(profileId: 'antigravity' | 'claude' | 'gemini'): Promise<{ ok: boolean; error?: string }>
  }
  hotkeys: {
    getStatus(): Promise<HotkeySyncResult>
    setRecordingPaused(paused: boolean): Promise<void>
    resetDefaults(): Promise<{ config: AppConfig; status: HotkeySyncResult }>
  }
  diagnostics: {
    getReport(): Promise<StartupDiagnosticsReport>
    runCheck(): Promise<StartupDiagnosticsReport>
    openBinDir(): Promise<void>
    openLogs(): Promise<void>
  }
  window: {
    minimize(): void
    toggleMaximize(): void
    closeToTray(): void
    quit(): void
  }
  tray: {
    hide(): void
    resize(height: number): void
    openTab(tab: NavTabId): Promise<void>
    importClipboard(): Promise<ClipboardImportResult>
    copyText(text: string): void
    getLastTelemetry(): Promise<{ tick: TrafficTick | null; ip: IpGeoInfo | null }>
  }
  hud: {
    test(kind?: GameHudKind): Promise<void>
    ready(): Promise<GameHudPayload | null>
  }
  theme: {
    syncLiveAccent(hex: string, rgb: string): void
  }
  updater: {
    getState(): Promise<UpdateState>
    check(manual?: boolean): Promise<UpdateState>
    downloadAndInstall(): Promise<void>
    cancel(): Promise<void>
    openReleasePage(): Promise<void>
    openRepoPage(): Promise<void>
  }
  onEvent: <K extends keyof PushEventMap>(
    channel: K,
    cb: (payload: PushEventMap[K]) => void
  ) => () => void
}

export type DeepPartial<T> = {
  [P in keyof T]?: T[P] extends Array<infer U>
    ? Array<U>
    : T[P] extends object
      ? DeepPartial<T[P]>
      : T[P]
}
