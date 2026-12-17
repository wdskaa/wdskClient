import fs from 'fs'
import path from 'path'
import { app } from 'electron'
import type { AppConfig } from '../../shared/types/config'
import type { ServerNode } from '../../shared/types/server'
import type { SpeedtestResult } from '../../shared/types/telemetry'
import type { DeepPartial } from '../../shared/types/ipc'
import { DEFAULT_CONFIG, DEFAULT_GAME_HUD_CONFIG, DEFAULT_HOTKEYS_CONFIG } from '../../shared/constants'
import { CURRENT_LAYOUT_VERSION, migrateLayoutConfig } from '../../shared/layoutPresets'
import { sanitizeBrokenMediaPaths } from '../system/StartupDiagnosticsService'

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function deepMerge<T>(target: T, patch: DeepPartial<T>): T {
  if (!isPlainObject(target) || !isPlainObject(patch)) {
    return (patch as T) ?? target
  }
  const out: Record<string, unknown> = { ...target }
  for (const key of Object.keys(patch)) {
    const patchVal = (patch as Record<string, unknown>)[key]
    if (patchVal === undefined) continue
    const targetVal = out[key]
    if (isPlainObject(targetVal) && isPlainObject(patchVal)) {
      out[key] = deepMerge(targetVal, patchVal)
    } else {
      out[key] = patchVal
    }
  }
  return out as T
}

export function atomicWriteJson(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  const payload = JSON.stringify(data, null, 2)
  fs.writeFileSync(tmpPath, payload, { encoding: 'utf8' })
  fs.renameSync(tmpPath, filePath)
}

export class ConfigStore {
  private readonly baseDir: string
  private readonly configPath: string
  private readonly serversPath: string
  private readonly historyPath: string
  private config: AppConfig
  private servers: ServerNode[]
  private history: SpeedtestResult[]
  private sanitizedMediaCount = 0
  private configSaveTimer: NodeJS.Timeout | null = null
  private configDirty = false
  private writeQueue: Promise<void> = Promise.resolve()

  constructor(customBaseDir?: string) {
    this.baseDir = customBaseDir ?? path.join(app.getPath('appData'), 'wdskClient')
    fs.mkdirSync(this.baseDir, { recursive: true })
    this.configPath = path.join(this.baseDir, 'config.json')
    this.serversPath = path.join(this.baseDir, 'servers.json')
    this.historyPath = path.join(this.baseDir, 'speedtest-history.json')

    this.servers = this.loadJson<ServerNode[]>(this.serversPath, [])
    this.config = this.loadConfig()
    this.history = this.loadJson<SpeedtestResult[]>(this.historyPath, [])
  }

  getSanitizedMediaCount(): number {
    return this.sanitizedMediaCount
  }

  getDataDir(): string {
    return this.baseDir
  }

  private loadJson<T>(filePath: string, fallback: T): T {
    try {
      if (!fs.existsSync(filePath)) return fallback
      const raw = fs.readFileSync(filePath, 'utf8')
      return JSON.parse(raw) as T
    } catch {
      return fallback
    }
  }

  private loadConfig(): AppConfig {
    const loaded = this.loadJson<DeepPartial<AppConfig> | null>(this.configPath, null)
    if (!loaded) {
      const fresh = structuredClone(DEFAULT_CONFIG)
      if (!fresh.network.pacFilePath) {
        fresh.network.pacFilePath = path.join(this.baseDir, 'proxy.pac')
      }
      atomicWriteJson(this.configPath, fresh)
      return fresh
    }
    const merged = deepMerge(structuredClone(DEFAULT_CONFIG), loaded)
    if (!merged.network.pacFilePath) {
      merged.network.pacFilePath = path.join(this.baseDir, 'proxy.pac')
    }
    const loadedLayoutVersion = (loaded.layout as { layoutVersion?: number } | undefined)?.layoutVersion
    const layoutForMigration =
      loadedLayoutVersion === CURRENT_LAYOUT_VERSION
        ? merged.layout
        : { ...merged.layout, layoutVersion: loadedLayoutVersion as unknown as typeof CURRENT_LAYOUT_VERSION }
    const { layout, migrated } = migrateLayoutConfig(layoutForMigration)
    merged.layout = layout
    if (!merged.serverCustomizations) merged.serverCustomizations = {}
    // Migrate legacy connectButton.customSvgPath -> customImagePath
    let buttonMigrated = false
    if (merged.theme?.connectButton) {
      const cb = merged.theme.connectButton
      if (!cb.customImagePath && cb.customSvgPath) {
        cb.customImagePath = cb.customSvgPath
        buttonMigrated = true
      }
      if (cb.shape === 'custom') {
        cb.shape = 'circle'
        buttonMigrated = true
      }
      if (typeof cb.customImagePulseAutoColor !== 'boolean') {
        cb.customImagePulseAutoColor = true
        buttonMigrated = true
      }
    }
    // Migrate legacy surface.animations -> theme.animations.enabled on first v2 animation load
    const rawLoadedTheme = loaded.theme as { animations?: unknown; surface?: { animations?: boolean } } | undefined
    if (!rawLoadedTheme?.animations && typeof rawLoadedTheme?.surface?.animations === 'boolean') {
      merged.theme.animations.enabled = rawLoadedTheme.surface.animations
      buttonMigrated = true
    }
    // Ensure hotkeys config is always populated cleanly
    if (!merged.hotkeys || !merged.hotkeys.bindings) {
      merged.hotkeys = structuredClone(DEFAULT_HOTKEYS_CONFIG)
      buttonMigrated = true
    }
    if (!merged.gameHud) {
      merged.gameHud = { ...DEFAULT_GAME_HUD_CONFIG }
      buttonMigrated = true
    }
    // Existing configs created before onboardingCompleted existed should not auto-pop on upgrade;
    // fresh installs (!loaded above) get DEFAULT_CONFIG.onboardingCompleted === false.
    if (loaded.onboardingCompleted === undefined) {
      merged.onboardingCompleted = true
      buttonMigrated = true
    }
    // Quietly sanitize broken local media paths (e.g. deleted wallpapers or moved config)
    const cleaned = sanitizeBrokenMediaPaths(merged)
    this.sanitizedMediaCount = cleaned
    if (migrated || buttonMigrated || cleaned > 0) {
      atomicWriteJson(this.configPath, merged)
    }
    return merged
  }

  private scheduleConfigSave(): void {
    this.configDirty = true
    if (this.configSaveTimer) {
      clearTimeout(this.configSaveTimer)
    }
    this.configSaveTimer = setTimeout(() => {
      this.configSaveTimer = null
      const snapshot = structuredClone(this.config)
      this.configDirty = false
      const dir = path.dirname(this.configPath)
      const tmpPath = `${this.configPath}.${process.pid}.${Date.now()}.tmp`
      const payload = JSON.stringify(snapshot, null, 2)
      this.writeQueue = this.writeQueue
        .then(async () => {
          await fs.promises.mkdir(dir, { recursive: true })
          await fs.promises.writeFile(tmpPath, payload, { encoding: 'utf8' })
          await fs.promises.rename(tmpPath, this.configPath)
        })
        .catch(() => {
          try {
            if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath)
          } catch {
            // ignore
          }
        })
    }, 80)
  }

  flushSync(): void {
    if (this.configSaveTimer) {
      clearTimeout(this.configSaveTimer)
      this.configSaveTimer = null
    }
    if (this.configDirty) {
      this.configDirty = false
      try {
        atomicWriteJson(this.configPath, this.config)
      } catch {
        // ignore shutdown flush failure
      }
    }
  }

  getConfig(): AppConfig {
    return structuredClone(this.config)
  }

  patchConfig(partial: DeepPartial<AppConfig>): AppConfig {
    this.config = deepMerge(this.config, partial)
    if (partial.serverCustomizations !== undefined) {
      this.config.serverCustomizations = structuredClone(
        partial.serverCustomizations as AppConfig['serverCustomizations']
      )
    }
    this.scheduleConfigSave()
    return this.getConfig()
  }

  replaceConfig(next: AppConfig): AppConfig {
    this.config = deepMerge(structuredClone(DEFAULT_CONFIG), next)
    this.scheduleConfigSave()
    return this.getConfig()
  }

  getServers(): ServerNode[] {
    return structuredClone(this.servers)
  }

  setServers(nodes: ServerNode[]): ServerNode[] {
    this.servers = structuredClone(nodes)
    atomicWriteJson(this.serversPath, this.servers)
    return this.getServers()
  }

  getSpeedHistory(): SpeedtestResult[] {
    return structuredClone(this.history)
  }

  appendSpeedResult(res: SpeedtestResult): SpeedtestResult[] {
    this.history = [res, ...this.history].slice(0, 100)
    atomicWriteJson(this.historyPath, this.history)
    return this.getSpeedHistory()
  }

  clearSpeedHistory(): void {
    this.history = []
    atomicWriteJson(this.historyPath, this.history)
  }
}
