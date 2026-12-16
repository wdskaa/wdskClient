import fs from 'fs'
import path from 'path'
import type { AppConfig } from '../../shared/types/config'
import { WinHelperBridge } from '../system/WinHelperBridge'

export class NetworkGuardService {
  private timer: NodeJS.Timeout | null = null
  private readonly lockPath: string
  private opQueue: Promise<unknown> = Promise.resolve()
  private systemProxyApplied = false

  constructor(
    dataDir: string,
    private readonly winHelper: WinHelperBridge,
    private readonly getConfig: () => AppConfig,
    private readonly getActiveMixedPort: () => number,
    private readonly isConnected: () => boolean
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

  async enforceOnce(): Promise<{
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
      const routingMode = cfg.network.routingMode ?? 'hybrid'
      const wantSystemProxy = proxyActive && routingMode === 'system-proxy'

      // Even when guardMode !== 'takeover', we STILL manage WinINet system-proxy transitions cleanly
      // and always clean up if we previously applied a system proxy!
      if (cfg.network.guardMode !== 'takeover' && routingMode !== 'system-proxy' && !this.systemProxyApplied) {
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
      const cleanEnvAndLegacy = cfg.network.guardMode === 'takeover'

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

    const ps = `
$ErrorActionPreference = 'SilentlyContinue'
$legacyKilled = $false
if (${cleanEnvAndLegacy ? '$true' : '$false'}) {
  $procs = Get-CimInstance Win32_Process -Filter "Name='powershell.exe' OR Name='pwsh.exe'"
  foreach ($p in $procs) {
    if ($p.CommandLine -match 'proxy-guard\\.ps1') {
      Stop-Process -Id $p.ProcessId -Force
      $legacyKilled = $true
    }
  }
}

$inet = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
$needFlush = $false
if (${wantSystemProxy ? '$true' : '$false'}) {
  $desiredServer = "127.0.0.1:${port}"
  $desiredOverride = '${bypassString}'
  $curEnable = (Get-ItemProperty -Path $inet -Name ProxyEnable).ProxyEnable
  $curServer = (Get-ItemProperty -Path $inet -Name ProxyServer).ProxyServer
  $curOverride = (Get-ItemProperty -Path $inet -Name ProxyOverride).ProxyOverride
  if ($curEnable -ne 1 -or $curServer -ne $desiredServer -or $curOverride -ne $desiredOverride) {
    Set-ItemProperty -Path $inet -Name ProxyEnable -Value 1 -Type DWord
    Set-ItemProperty -Path $inet -Name ProxyServer -Value $desiredServer -Type String
    Set-ItemProperty -Path $inet -Name ProxyOverride -Value $desiredOverride -Type String
    Remove-ItemProperty -Path $inet -Name AutoConfigURL
    $needFlush = $true
  }
} else {
  $curEnable = (Get-ItemProperty -Path $inet -Name ProxyEnable).ProxyEnable
  if ($curEnable -ne 0) {
    Set-ItemProperty -Path $inet -Name ProxyEnable -Value 0 -Type DWord
    $needFlush = $true
  }
  foreach ($prop in @('ProxyServer', 'AutoConfigURL')) {
    if ((Get-ItemProperty -Path $inet -Name $prop)) {
      Remove-ItemProperty -Path $inet -Name $prop
      $needFlush = $true
    }
  }
}

if (${cleanEnvAndLegacy ? '$true' : '$false'}) {
  $envPath = 'HKCU:\\Environment'
  foreach ($v in @('HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY')) {
    if ((Get-ItemProperty -Path $envPath -Name $v)) {
      Remove-ItemProperty -Path $envPath -Name $v
      $needFlush = $true
    }
  }
}

if (${syncChrome ? '$true' : '$false'}) {
  $rf = [string]([char]0x0440) + [string]([char]0x0444)
  $bypass = "*.ru;*.su;*.$rf;*.xn--p1ai;localhost;127.0.0.1;<local>"
  foreach ($root in @('HKLM:\\SOFTWARE\\Policies\\Google\\Chrome', 'HKCU:\\SOFTWARE\\Policies\\Google\\Chrome')) {
    if (-not (Test-Path $root)) { New-Item -Path $root -Force | Out-Null }
    Set-ItemProperty -Path $root -Name QuicAllowed -Value 0 -Type DWord
    if (${proxyActive ? '$true' : '$false'}) {
      Set-ItemProperty -Path $root -Name ProxyMode -Value 'fixed_servers' -Type String
      Set-ItemProperty -Path $root -Name ProxyServer -Value "127.0.0.1:${port}" -Type String
      Set-ItemProperty -Path $root -Name ProxyBypassList -Value $bypass -Type String
    } else {
      Set-ItemProperty -Path $root -Name ProxyMode -Value 'direct' -Type String
      Remove-ItemProperty -Path $root -Name ProxyServer
    }
  }
}

[PSCustomObject]@{
  winInetClean = $true
  envClean = $true
  legacyGuardKilled = $legacyKilled
  needFlush = $needFlush
} | ConvertTo-Json -Compress
`

    try {
      const out = await this.winHelper.runPowerShell(ps, 8000)
      const parsed = JSON.parse(out || '{}') as {
        winInetClean?: boolean
        envClean?: boolean
        legacyGuardKilled?: boolean
        needFlush?: boolean
      }
      if (parsed.needFlush) {
        await this.winHelper.flushWinInetAndBroadcast()
      }
      this.systemProxyApplied = wantSystemProxy
      return {
        winInetClean: Boolean(parsed.winInetClean),
        envClean: Boolean(parsed.envClean),
        legacyGuardKilled: Boolean(parsed.legacyGuardKilled)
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
