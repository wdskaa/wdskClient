import fs from 'fs'
import path from 'path'
import type { AppConfig } from '../../shared/types/config'
import { WinHelperBridge, type WinInetProxySpec } from '../system/WinHelperBridge'
import {
  extractForeignPreviousState,
  isWdskOwnedWinInet,
  parsePersistedNetworkGuardState,
  previousStateToProxySpec,
  type PersistedNetworkGuardState
} from './networkGuardUtils'

export interface EnforceOptions {
  force?: boolean
  /** true for PanicReset: always reset strictly to direct without restoring previous foreign settings */
  resetToDirect?: boolean
}

function specToSignature(spec: WinInetProxySpec): string {
  if (spec.mode === 'proxy') return `proxy:${spec.server}:${spec.bypass}`
  if (spec.mode === 'pac') return `pac:${spec.pacUrl}`
  return 'direct'
}

export class NetworkGuardService {
  private timer: NodeJS.Timeout | null = null
  private readonly lockPath: string
  private readonly statePath: string
  private opQueue: Promise<unknown> = Promise.resolve()
  private systemProxyApplied = false
  private hybridPacApplied = false
  private lastAppliedSignature = ''
  private startupReconciled = false
  private startupReconcileAttempts = 0
  private persistedState: PersistedNetworkGuardState | null = null

  constructor(
    dataDir: string,
    private readonly winHelper: WinHelperBridge,
    private readonly getConfig: () => AppConfig,
    private readonly getActiveMixedPort: () => number,
    private readonly isConnected: () => boolean,
    private readonly getPacUrl: () => string | null = () => null
  ) {
    this.lockPath = path.join(dataDir, 'network-guard.lock')
    this.statePath = path.join(dataDir, 'network-guard-state.json')
  }

  start(): void {
    this.stop()
    void this.enforceOnce()
    this.timer = setInterval(() => {
      void this.enforceOnce()
    }, 10000)
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    try {
      if (fs.existsSync(this.lockPath)) fs.unlinkSync(this.lockPath)
    } catch {
      // ignore
    }
    // IMPORTANT: Never delete network-guard-state.json in stop() so crash/taskkill recovery
    // can still recognize and clean up WinINet settings on next startup.
  }

  private loadPersistedStateFromDisk(): {
    fileExists: boolean
    state: PersistedNetworkGuardState | null
  } {
    try {
      if (!fs.existsSync(this.statePath)) {
        return { fileExists: false, state: null }
      }
      const raw = fs.readFileSync(this.statePath, 'utf8')
      const parsed = JSON.parse(raw) as unknown
      return { fileExists: true, state: parsePersistedNetworkGuardState(parsed) }
    } catch {
      return { fileExists: fs.existsSync(this.statePath), state: null }
    }
  }

  private writePersistedState(state: PersistedNetworkGuardState): void {
    let tmp: string | null = null
    try {
      fs.mkdirSync(path.dirname(this.statePath), { recursive: true })
      tmp = `${this.statePath}.${process.pid}.${Date.now()}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8')
      fs.renameSync(tmp, this.statePath)
      tmp = null
    } catch {
      if (tmp) {
        try {
          fs.unlinkSync(tmp)
        } catch {
          // ignore cleanup failure
        }
      }
    }
    this.persistedState = state
  }

  private clearPersistedState(): void {
    this.persistedState = null
    try {
      if (fs.existsSync(this.statePath)) fs.unlinkSync(this.statePath)
    } catch {
      // ignore
    }
  }

  async enforceOnce(forceOrOpts: boolean | EnforceOptions = false): Promise<{
    winInetClean: boolean
    envClean: boolean
    legacyGuardKilled: boolean
  }> {
    const force = typeof forceOrOpts === 'boolean' ? forceOrOpts : Boolean(forceOrOpts.force)
    const resetToDirect =
      typeof forceOrOpts === 'object' && forceOrOpts !== null ? Boolean(forceOrOpts.resetToDirect) : false

    const run = async (): Promise<{
      winInetClean: boolean
      envClean: boolean
      legacyGuardKilled: boolean
    }> => {
      const cfg = this.getConfig()
      const proxyActive = this.isConnected()
      const routingMode = cfg.network.routingMode ?? 'system-proxy'
      const pacUrl = this.getPacUrl()

      const wantSystemProxy = proxyActive && routingMode === 'system-proxy'
      const wantHybridPac = proxyActive && routingMode === 'hybrid' && Boolean(pacUrl)

      const rawActivePort = Number(this.getActiveMixedPort())
      const rawCfgPort = Number(cfg.network.mixedPort)
      const configuredPort =
        Number.isInteger(rawCfgPort) && rawCfgPort >= 1 && rawCfgPort <= 65535 ? rawCfgPort : 12080
      const port =
        Number.isInteger(rawActivePort) && rawActivePort >= 1 && rawActivePort <= 65535
          ? rawActivePort
          : configuredPort

      let winInetAlreadyHandled = false
      let startupWinInetOk = true

      // One-time startup reconciliation inside opQueue (runs BEFORE early return for coexist/disabled
      // so stale proxy/PAC left behind after crash or taskkill /F is always cleaned up).
      if (!this.startupReconciled) {
        const disk = this.loadPersistedStateFromDisk()

        if (wantSystemProxy || wantHybridPac) {
          // VPN already connected before the first enforceOnce (e.g. fast autoConnectOnLaunch).
          // Preserve any persisted `previous` foreign settings from a crashed run so we don't overwrite them.
          if (disk.state) {
            this.persistedState = disk.state
          }
          this.startupReconciled = true
        } else {
          const reg = await this.winHelper.readWinInetProxyState()
          if (reg === null) {
            // Transient PowerShell/registry read failure: do NOT touch WinINet and do NOT delete state file.
            // Keep this.persistedState null so later idle ticks never overwrite WinINet blindly without verifying ownership.
            this.startupReconcileAttempts += 1
            if (this.startupReconcileAttempts >= 2) {
              this.startupReconciled = true
            }
            if (!force && cfg.network.guardMode !== 'takeover') {
              return { winInetClean: false, envClean: true, legacyGuardKilled: false }
            }
          } else {
            this.startupReconciled = true
            const ownedByWdsk = isWdskOwnedWinInet(reg, disk.state, configuredPort)
            if (ownedByWdsk) {
              const restoreSpec: WinInetProxySpec = resetToDirect
                ? { mode: 'direct' }
                : previousStateToProxySpec(disk.state?.previous, configuredPort)
              const ok = await this.winHelper.applyWinInetProxy(restoreSpec)
              startupWinInetOk = ok
              winInetAlreadyHandled = true
              if (ok) {
                this.clearPersistedState()
                this.lastAppliedSignature = specToSignature(restoreSpec)
                this.systemProxyApplied = false
                this.hybridPacApplied = false
              } else if (disk.state) {
                this.persistedState = disk.state
              }
              if (!force && cfg.network.guardMode !== 'takeover') {
                return { winInetClean: ok, envClean: true, legacyGuardKilled: false }
              }
            } else {
              // Windows currently has either direct or foreign user settings — never touch them!
              if (disk.fileExists) {
                this.clearPersistedState()
              }
              if (!force && cfg.network.guardMode !== 'takeover') {
                return { winInetClean: true, envClean: true, legacyGuardKilled: false }
              }
            }
          }
        }
      }

      // Idle fast-path: zero PowerShell spawns on 10s timer ticks when VPN is off in coexist/disabled mode.
      if (
        !force &&
        cfg.network.guardMode !== 'takeover' &&
        !wantSystemProxy &&
        !wantHybridPac &&
        !this.systemProxyApplied &&
        !this.hybridPacApplied &&
        !this.persistedState
      ) {
        return { winInetClean: true, envClean: true, legacyGuardKilled: false }
      }

      try {
        fs.writeFileSync(this.lockPath, String(process.pid), 'utf8')
      } catch {
        // ignore
      }

      const syncChrome = Boolean(cfg.network.syncChromePolicies) && cfg.network.guardMode === 'takeover'
      const cleanEnvAndLegacy = cfg.network.guardMode === 'takeover' || force

      const customDirects = cfg.domainRules
        .filter((r) => r.enabled && (r.action === 'direct' || r.action === 'direct_zapret'))
        .flatMap((r) => {
          const clean = r.pattern.trim().replace(/^\*\./, '')
          if (!clean) return []
          return r.matchType === 'domain_keyword' ? [`*${clean}*`] : [clean, `*.${clean}`]
        })
      const baseBypass = [
        'localhost',
        '127.0.0.1',
        '<local>',
        '*.ru',
        '*.su',
        '*.xn--p1ai',
        '*.discord.gg',
        '*.discord.com',
        '*.discordapp.com',
        '*.discord.media',
        '*.youtube.com',
        '*.googlevideo.com',
        '*.medal.tv',
        'medal.tv',
        '*.roblox.com',
        '*.rbxcdn.com',
        '*.steampowered.com',
        '*.steamcontent.com',
        '*.riotgames.com',
        ...customDirects
      ]
      const bypassString = Array.from(new Set(baseBypass))
        .join(';')
        .replace(/['"`$]/g, '')

      let targetSpec: WinInetProxySpec
      let signature: string

      if (wantSystemProxy) {
        targetSpec = { mode: 'proxy', server: `127.0.0.1:${port}`, bypass: bypassString }
        signature = specToSignature(targetSpec)
      } else if (wantHybridPac && pacUrl) {
        targetSpec = { mode: 'pac', pacUrl }
        signature = specToSignature(targetSpec)
      } else {
        targetSpec = resetToDirect
          ? { mode: 'direct' }
          : previousStateToProxySpec(this.persistedState?.previous, configuredPort)
        signature = specToSignature(targetSpec)
      }

      try {
        let winInetOk = startupWinInetOk
        if (!winInetAlreadyHandled) {
          const hasWdskWinInetState =
            this.systemProxyApplied || this.hybridPacApplied || this.persistedState !== null
          const allowWinInetOffReset =
            resetToDirect || cfg.network.guardMode === 'takeover' || hasWdskWinInetState

          const needsApply =
            wantSystemProxy || wantHybridPac
              ? force || signature !== this.lastAppliedSignature
              : allowWinInetOffReset &&
                (force || signature !== this.lastAppliedSignature || this.persistedState !== null)

          if (needsApply) {
            if (wantSystemProxy || wantHybridPac) {
              const prevPersisted = this.persistedState ?? this.loadPersistedStateFromDisk().state
              let previousForeign = prevPersisted?.previous ?? null
              if (!prevPersisted) {
                const currentReg = await this.winHelper.readWinInetProxyState()
                previousForeign = extractForeignPreviousState(currentReg, configuredPort)
              }

              const nextState: PersistedNetworkGuardState =
                targetSpec.mode === 'proxy'
                  ? {
                      version: 1,
                      mode: 'proxy',
                      server: targetSpec.server,
                      bypass: targetSpec.bypass,
                      appliedAt: Date.now(),
                      previous: previousForeign
                    }
                  : {
                      version: 1,
                      mode: 'pac',
                      pacUrl: targetSpec.mode === 'pac' ? targetSpec.pacUrl : '',
                      appliedAt: Date.now(),
                      previous: previousForeign
                    }

              // Write-Ahead: persist state BEFORE applying WinINet so a crash mid-apply still recovers.
              this.writePersistedState(nextState)
              winInetOk = await this.winHelper.applyWinInetProxy(targetSpec)
              if (winInetOk) {
                this.lastAppliedSignature = signature
              } else if (prevPersisted) {
                this.writePersistedState(prevPersisted)
              } else if (!this.systemProxyApplied && !this.hybridPacApplied) {
                this.clearPersistedState()
              }
            } else {
              winInetOk = await this.winHelper.applyWinInetProxy(targetSpec)
              if (winInetOk) {
                this.lastAppliedSignature = signature
                this.clearPersistedState()
              }
            }
          }
        }

        let legacyKilled = false
        if (cleanEnvAndLegacy || syncChrome) {
          const safePac = (pacUrl ?? '').replace(/'/g, "''")
          const ps = `
$ErrorActionPreference = 'SilentlyContinue'
$legacyKilled = $false
$needBroadcast = $false
if (${cleanEnvAndLegacy ? '$true' : '$false'}) {
  $procs = Get-CimInstance Win32_Process -Filter "Name='powershell.exe' OR Name='pwsh.exe'"
  foreach ($p in $procs) {
    if ($p.CommandLine -match 'proxy-guard\\.ps1') {
      Stop-Process -Id $p.ProcessId -Force
      $legacyKilled = $true
    }
  }
  $envPath = 'HKCU:\\Environment'
  foreach ($v in @('HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY')) {
    if ((Get-ItemProperty -Path $envPath -Name $v)) {
      Remove-ItemProperty -Path $envPath -Name $v
      $needBroadcast = $true
    }
  }
}

if (${syncChrome ? '$true' : '$false'}) {
  $rf = [string]([char]0x0440) + [string]([char]0x0444)
  $bypass = "*.ru;*.su;*.$rf;*.xn--p1ai;localhost;127.0.0.1;<local>"
  foreach ($root in @('HKLM:\\SOFTWARE\\Policies\\Google\\Chrome', 'HKCU:\\SOFTWARE\\Policies\\Google\\Chrome')) {
    if (-not (Test-Path $root)) { New-Item -Path $root -Force | Out-Null }
    Set-ItemProperty -Path $root -Name QuicAllowed -Value 0 -Type DWord
    if (${wantSystemProxy ? '$true' : '$false'}) {
      Set-ItemProperty -Path $root -Name ProxyMode -Value 'fixed_servers' -Type String
      Set-ItemProperty -Path $root -Name ProxyServer -Value "127.0.0.1:${port}" -Type String
      Set-ItemProperty -Path $root -Name ProxyBypassList -Value $bypass -Type String
      Remove-ItemProperty -Path $root -Name ProxyPacUrl
    } elseif (${wantHybridPac ? '$true' : '$false'}) {
      Set-ItemProperty -Path $root -Name ProxyMode -Value 'pac_script' -Type String
      Set-ItemProperty -Path $root -Name ProxyPacUrl -Value '${safePac}' -Type String
      Remove-ItemProperty -Path $root -Name ProxyServer
      Remove-ItemProperty -Path $root -Name ProxyBypassList
    } else {
      Remove-ItemProperty -Path $root -Name ProxyMode
      Remove-ItemProperty -Path $root -Name ProxyServer
      Remove-ItemProperty -Path $root -Name ProxyBypassList
      Remove-ItemProperty -Path $root -Name ProxyPacUrl
    }
  }
}

[PSCustomObject]@{ legacyGuardKilled = $legacyKilled; needBroadcast = $needBroadcast } | ConvertTo-Json -Compress
`
          const out = await this.winHelper.runPowerShell(ps, 8000)
          const parsed = JSON.parse(out || '{}') as {
            legacyGuardKilled?: boolean
            needBroadcast?: boolean
          }
          legacyKilled = Boolean(parsed.legacyGuardKilled)
          if (parsed.needBroadcast) {
            await this.winHelper.flushWinInetAndBroadcast()
          }
        }

        if (winInetOk) {
          this.systemProxyApplied = wantSystemProxy
          this.hybridPacApplied = wantHybridPac
        }
        return {
          winInetClean: winInetOk,
          envClean: true,
          legacyGuardKilled: legacyKilled
        }
      } catch {
        return { winInetClean: false, envClean: false, legacyGuardKilled: false }
      }
    }

    const next = this.opQueue.then(run, run)
    this.opQueue = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }
}
