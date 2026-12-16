import fs from 'fs'
import path from 'path'
import { execFile } from 'child_process'
import { promisify } from 'util'
import type { AppConfig } from '../../shared/types/config'
import type { StartupDiagnosticsReport } from '../../shared/types/ipc'
import { getBundledAssetDir } from '../core/CoreBinaryResolver'

const execFileAsync = promisify(execFile)

const REQUIRED_BINARIES = [
  'sing-box.exe',
  'xray.exe',
  'wintun.dll',
  'geoip.dat',
  'geosite.dat'
] as const

/**
 * Quietly removes non-existent local file paths from wallpaper / connectButton / history
 * (e.g. when moving config to another PC or after deleting a wallpaper file).
 * Returns the number of cleaned paths.
 */
function sanitizeSingleThemeMedia(theme: AppConfig['theme'] | undefined): number {
  if (!theme) return 0
  let cleaned = 0
  const wp = theme.wallpaper
  if (wp) {
    if (wp.localPath && !fs.existsSync(wp.localPath)) {
      wp.localPath = null
      wp.type = 'none'
      cleaned += 1
    }
    if (wp.connectedLocalPath && !fs.existsSync(wp.connectedLocalPath)) {
      wp.connectedLocalPath = null
      wp.connectedType = 'none'
      cleaned += 1
    }
    if (Array.isArray(wp.history)) {
      const before = wp.history.length
      wp.history = wp.history.filter((item) => Boolean(item?.path) && fs.existsSync(item.path))
      cleaned += before - wp.history.length
    }
    if (Array.isArray(wp.connectedHistory)) {
      const before = wp.connectedHistory.length
      wp.connectedHistory = wp.connectedHistory.filter(
        (item) => Boolean(item?.path) && fs.existsSync(item.path)
      )
      cleaned += before - wp.connectedHistory.length
    }
  }

  const cb = theme.connectButton
  if (cb) {
    if (cb.customImagePath && !fs.existsSync(cb.customImagePath)) {
      cb.customImagePath = null
      cleaned += 1
    }
    if (cb.connectedImagePath && !fs.existsSync(cb.connectedImagePath)) {
      cb.connectedImagePath = null
      cleaned += 1
    }
    if (cb.customSvgPath && !fs.existsSync(cb.customSvgPath)) {
      cb.customSvgPath = null
      cleaned += 1
    }
    if (Array.isArray(cb.history)) {
      const before = cb.history.length
      cb.history = cb.history.filter((p) => Boolean(p) && fs.existsSync(p))
      cleaned += before - cb.history.length
    }
    if (Array.isArray(cb.connectedHistory)) {
      const before = cb.connectedHistory.length
      cb.connectedHistory = cb.connectedHistory.filter((p) => Boolean(p) && fs.existsSync(p))
      cleaned += before - cb.connectedHistory.length
    }
  }

  return cleaned
}

export function sanitizeBrokenMediaPaths(config: AppConfig): number {
  let cleaned = sanitizeSingleThemeMedia(config.theme)
  if (Array.isArray(config.layout?.profiles)) {
    for (const prof of config.layout.profiles) {
      if (prof.themeSnapshot) {
        cleaned += sanitizeSingleThemeMedia(prof.themeSnapshot)
      }
    }
  }
  return cleaned
}

export class StartupDiagnosticsService {
  private lastReport: StartupDiagnosticsReport | null = null
  private sanitizedMediaCount = 0

  setSanitizedMediaCount(count: number): void {
    this.sanitizedMediaCount = count
  }

  getLastReport(): StartupDiagnosticsReport | null {
    return this.lastReport ? { ...this.lastReport } : null
  }

  async run(config: AppConfig): Promise<StartupDiagnosticsReport> {
    const binDir = getBundledAssetDir()
    const missingBinaries: string[] = []
    for (const file of REQUIRED_BINARIES) {
      if (!fs.existsSync(path.join(binDir, file))) {
        missingBinaries.push(file)
      }
    }

    const { isAdmin, dpiProcesses } = await this.probeWindowsEnv(config.zapret.rootDir)

    const report: StartupDiagnosticsReport = {
      checkedAt: Date.now(),
      isAdmin,
      binDir,
      missingBinaries,
      conflictingDpiProcesses: dpiProcesses,
      sanitizedMediaCount: this.sanitizedMediaCount
    }
    this.lastReport = report
    return report
  }

  private normalizeWinPath(targetPath: string): string {
    if (!targetPath) return ''
    try {
      return fs.realpathSync.native(targetPath).replace(/^\\\\\?\\/, '').toLowerCase()
    } catch {
      return path.resolve(targetPath).toLowerCase()
    }
  }

  private async probeWindowsEnv(
    zapretRootDir: string
  ): Promise<{ isAdmin: boolean; dpiProcesses: Array<{ pid: number; name: string; path: string }> }> {
    const rawRoot = this.normalizeWinPath(zapretRootDir)
    const normZapretPrefix = rawRoot
      ? rawRoot.endsWith(path.sep)
        ? rawRoot
        : `${rawRoot}${path.sep}`
      : ''
    try {
      const script = [
        '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
        '$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
        '$procs = @(Get-CimInstance Win32_Process -Filter "Name=\'goodbyedpi.exe\' OR Name=\'winws.exe\'" -ErrorAction SilentlyContinue | ForEach-Object { @{ pid = $_.ProcessId; name = $_.Name; path = [string]$_.ExecutablePath } })',
        '@{ isAdmin = $isAdmin; procs = $procs } | ConvertTo-Json -Compress -Depth 4'
      ].join('; ')

      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script],
        { windowsHide: true, timeout: 6000 }
      )
      const parsed = JSON.parse(stdout.trim() || '{}') as {
        isAdmin?: boolean
        procs?:
          | Array<{ pid?: number; name?: string; path?: string }>
          | { pid?: number; name?: string; path?: string }
      }
      const rawList = Array.isArray(parsed.procs)
        ? parsed.procs
        : parsed.procs
          ? [parsed.procs]
          : []

      const conflicting: Array<{ pid: number; name: string; path: string }> = []
      for (const p of rawList) {
        const name = String(p.name ?? '')
        const exePath = String(p.path ?? '')
        const pid = Number(p.pid ?? 0)
        if (!name || !pid) continue

        if (name.toLowerCase() === 'goodbyedpi.exe') {
          conflicting.push({ pid, name, path: exePath })
          continue
        }
        // Foreign winws.exe (running outside user's configured Zapret folder; resolve 8.3 short paths!)
        if (name.toLowerCase() === 'winws.exe' && normZapretPrefix && exePath) {
          const resolvedExe = this.normalizeWinPath(exePath)
          if (!resolvedExe.startsWith(normZapretPrefix)) {
            conflicting.push({ pid, name, path: exePath })
          }
        }
      }

      return { isAdmin: Boolean(parsed.isAdmin), dpiProcesses: conflicting }
    } catch {
      return { isAdmin: false, dpiProcesses: [] }
    }
  }
}
