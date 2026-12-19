import fs from 'fs'
import path from 'path'
import { app } from 'electron'
import type { AppConfig } from '../../shared/types/config'
import type { ServerNode } from '../../shared/types/server'
import type { SpeedtestResult } from '../../shared/types/telemetry'
import type { DeepPartial } from '../../shared/types/ipc'
import { DEFAULT_CONFIG, DEFAULT_GAME_HUD_CONFIG, DEFAULT_HOTKEYS_CONFIG } from '../../shared/constants'
import { CURRENT_LAYOUT_VERSION, migrateLayoutConfig } from '../../shared/layoutPresets'
import {
  FORBIDDEN_OBJECT_KEYS,
  sanitizeConfigWithSchema
} from '../../shared/schemas/configSchema'
import { sanitizeBrokenMediaPaths } from '../system/StartupDiagnosticsService'

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

export function deepMerge<T>(target: T, patch: DeepPartial<T>): T {
  if (!isPlainObject(target) || !isPlainObject(patch)) {
    return (patch as T) ?? target
  }
  const out: Record<string, unknown> = Object.assign({}, target)
  for (const key of Object.keys(patch)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) continue
    if (!Object.prototype.hasOwnProperty.call(patch, key)) continue
    const patchVal = (patch as Record<string, unknown>)[key]
    if (patchVal === undefined) continue
    const targetVal = out[key]
    if (isPlainObject(targetVal) && isPlainObject(patchVal)) {
      out[key] = deepMerge(targetVal, patchVal)
    } else if (isPlainObject(patchVal)) {
      out[key] = deepMerge({}, patchVal)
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
  try {
    fs.writeFileSync(tmpPath, payload, { encoding: 'utf8' })
    fs.renameSync(tmpPath, filePath)
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath)
    } catch {
      // ignore cleanup error
    }
    throw err
  }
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

    this.servers = this.loadJsonArray<ServerNode>(this.serversPath)
    this.config = this.loadConfig()
    this.history = this.loadJsonArray<SpeedtestResult>(this.historyPath)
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

  private loadJsonArray<T>(filePath: string): T[] {
    const parsed = this.loadJson<unknown>(filePath, [])
    return Array.isArray(parsed) ? (parsed as T[]) : []
  }

  private prepareAndMigrateConfig(
    loaded: DeepPartial<AppConfig>,
    opts: { isImport: boolean }
  ): { config: AppConfig; changed: boolean; cleanedMedia: number } {
    const merged = deepMerge(structuredClone(DEFAULT_CONFIG), loaded)
    if (!isPlainObject(merged.network)) {
      merged.network = structuredClone(DEFAULT_CONFIG.network)
    }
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
    if (!merged.serverCustomizations || !isPlainObject(merged.serverCustomizations)) {
      merged.serverCustomizations = {}
    }

    // Migrate legacy connectButton.customSvgPath -> customImagePath & shape === 'custom' -> 'circle'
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
    const rawLoadedTheme = isPlainObject(loaded.theme)
      ? (loaded.theme as { animations?: unknown; surface?: { animations?: boolean } })
      : undefined
    if (
      !rawLoadedTheme?.animations &&
      typeof rawLoadedTheme?.surface?.animations === 'boolean' &&
      isPlainObject(merged.theme) &&
      isPlainObject(merged.theme.animations)
    ) {
      merged.theme.animations.enabled = rawLoadedTheme.surface.animations
      buttonMigrated = true
    }

    // Ensure hotkeys and gameHud are always populated cleanly
    if (!isPlainObject(merged.hotkeys) || !isPlainObject(merged.hotkeys.bindings)) {
      merged.hotkeys = structuredClone(DEFAULT_HOTKEYS_CONFIG)
      buttonMigrated = true
    }
    if (!isPlainObject(merged.gameHud)) {
      merged.gameHud = { ...DEFAULT_GAME_HUD_CONFIG }
      buttonMigrated = true
    }

    // Existing configs / imported backups created before onboardingCompleted existed should not auto-pop onboarding;
    // fresh installs (!loaded in loadConfig) get DEFAULT_CONFIG.onboardingCompleted === false.
    if (loaded.onboardingCompleted === undefined) {
      merged.onboardingCompleted = opts.isImport ? (this.config?.onboardingCompleted ?? true) : true
      buttonMigrated = true
    }

    // Soft per-field Zod sanitization: repairs invalid fields back to DEFAULT_CONFIG
    // without discarding unrelated valid user data (subscriptions, rules, layouts, themes).
    const defaultsWithPac = structuredClone(DEFAULT_CONFIG)
    defaultsWithPac.network.pacFilePath = path.join(this.baseDir, 'proxy.pac')
    const { config: sanitized, repairedPaths } = sanitizeConfigWithSchema(merged, defaultsWithPac)
    if (!sanitized.network.pacFilePath) {
      sanitized.network.pacFilePath = path.join(this.baseDir, 'proxy.pac')
    }

    // Quietly sanitize broken local media paths (e.g. deleted wallpapers or moved config)
    const cleanedMedia = sanitizeBrokenMediaPaths(sanitized)
    const changed = migrated || buttonMigrated || repairedPaths.length > 0 || cleanedMedia > 0
    return { config: sanitized, changed, cleanedMedia }
  }

  private loadConfig(): AppConfig {
    const rawLoaded = this.loadJson<unknown>(this.configPath, null)
    if (!isPlainObject(rawLoaded)) {
      const fresh = structuredClone(DEFAULT_CONFIG)
      if (!fresh.network.pacFilePath) {
        fresh.network.pacFilePath = path.join(this.baseDir, 'proxy.pac')
      }
      atomicWriteJson(this.configPath, fresh)
      return fresh
    }

    const { config, changed, cleanedMedia } = this.prepareAndMigrateConfig(
      rawLoaded as DeepPartial<AppConfig>,
      { isImport: false }
    )
    this.sanitizedMediaCount = cleanedMedia
    if (changed) {
      atomicWriteJson(this.configPath, config)
    }
    return config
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
    if (partial.serverCustomizations !== undefined && isPlainObject(partial.serverCustomizations)) {
      this.config.serverCustomizations = deepMerge(
        {},
        partial.serverCustomizations as DeepPartial<AppConfig['serverCustomizations']>
      ) as AppConfig['serverCustomizations']
    }
    this.scheduleConfigSave()
    return this.getConfig()
  }

  importConfig(parsed: DeepPartial<AppConfig>): AppConfig {
    const { config, cleanedMedia } = this.prepareAndMigrateConfig(parsed, { isImport: true })
    this.sanitizedMediaCount = cleanedMedia
    this.config = config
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
