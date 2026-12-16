import fs from 'fs'
import path from 'path'
import type { AppConfig } from '../../shared/types/config'
import { WinHelperBridge, type WinInetProxySpec } from '../system/WinHelperBridge'

export class NetworkGuardService {
  private timer: NodeJS.Timeout | null = null
  private readonly lockPath: string
  private opQueue: Promise<unknown> = Promise.resolve()
  private systemProxyApplied = false
  private hybridPacApplied = false
  private lastAppliedSignature = ''

  constructor(
    dataDir: string,
    private readonly winHelper: WinHelperBridge,
    private readonly getConfig: () => AppConfig,
    private readonly getActiveMixedPort: () => number,
    private readonly isConnected: () => boolean,
    private readonly getPacUrl: () => string | null = () => null
  ) {
    this.lockPath = path.join(dataDir, 'network-guard.lock')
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
  }

  async enforceOnce(force = false): Promise<{
    winInetClean: boolean
    envClean: boolean
    legacyGuardKilled: boolean
  }> {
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

      // Even when guardMode !== 'takeover', we STILL manage WinINet transitions cleanly for both
      // system-proxy and hybrid PAC, and always clean up on disconnect or forced reset!
      if (
        !force &&
        cfg.network.guardMode !== 'takeover' &&
        !wantSystemProxy &&
        !wantHybridPac &&
        !this.systemProxyApplied &&
        !this.hybridPacApplied
      ) {
        return { winInetClean: true, envClean: true, legacyGuardKilled: false }
      }

      try {
        fs.writeFileSync(this.lockPath, String(process.pid), 'utf8')
      } catch {
        // ignore
      }

      const rawPort = Number(this.getActiveMixedPort())
      const port = Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : 12080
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
        signature = `proxy:${port}:${bypassString}`
      } else if (wantHybridPac && pacUrl) {
        targetSpec = { mode: 'pac', pacUrl }
        signature = `pac:${pacUrl}`
      } else {
        targetSpec = { mode: 'direct' }
        signature = 'direct'
      }

      try {
        let winInetOk = true
        if (force || signature !== this.lastAppliedSignature) {
          winInetOk = await this.winHelper.applyWinInetProxy(targetSpec)
          if (winInetOk) {
            this.lastAppliedSignature = signature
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

        this.systemProxyApplied = wantSystemProxy
        this.hybridPacApplied = wantHybridPac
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
