import { execFile } from 'child_process'
import { promisify } from 'util'
import type { PanicResetReport } from '../../shared/types/ipc'
import type { SingBoxManager } from '../core/SingBoxManager'
import type { TelemetryService } from './TelemetryService'
import type { NetworkGuardService } from './NetworkGuardService'
import type { ZapretDoctorService } from '../system/ZapretDoctorService'

const execFileAsync = promisify(execFile)

export class PanicResetService {
  constructor(
    private readonly dataDir: string,
    private readonly singBox: SingBoxManager,
    private readonly telemetry: TelemetryService,
    private readonly networkGuard: NetworkGuardService,
    private readonly zapretDoctor: ZapretDoctorService,
    private readonly getZapretServiceName: () => string
  ) {}

  async runPanicReset(): Promise<PanicResetReport> {
    const errors: string[] = []
    let killedProcesses = 0

    // 1) Stop telemetry & managed cores cleanly
    this.telemetry.stop()
    try {
      await this.singBox.stop()
    } catch (err) {
      errors.push(`stop core: ${err instanceof Error ? err.message : String(err)}`)
    }

    // 2) Kill any stuck sing-box.exe / xray.exe spawned from our wdskClient dataDir or bin dir (never touch Happ.exe)
    try {
      const psDataDir = this.dataDir.replace(/'/g, "''")
      const ps = [
        '$count = 0',
        `$dataDir = '${psDataDir}'`,
        '$cmp = [System.StringComparison]::OrdinalIgnoreCase',
        `Get-CimInstance Win32_Process -Filter "Name='sing-box.exe' OR Name='xray.exe'" -ErrorAction SilentlyContinue | ForEach-Object {`,
        `  $cmd = [string]$_.CommandLine; $exe = [string]$_.ExecutablePath`,
        `  $isOurs = ($dataDir.Length -gt 0 -and $cmd.IndexOf($dataDir, $cmp) -ge 0) -or ($cmd.IndexOf('runtime-singbox.json', $cmp) -ge 0) -or ($cmd.IndexOf('runtime-xray.json', $cmp) -ge 0) -or ($exe.IndexOf('wdskClient', $cmp) -ge 0)`,
        `  if ($isOurs) {`,
        `    Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue; $count++`,
        `  }`,
        `}`,
        'Write-Output $count'
      ].join('\n')
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps],
        { windowsHide: true, timeout: 6000 }
      )
      const n = Number(stdout.trim())
      if (Number.isFinite(n) && n > 0) killedProcesses = n
    } catch (err) {
      errors.push(`kill stuck cores: ${err instanceof Error ? err.message : String(err)}`)
    }

    // 3) Clean WinINet proxy (including AutoConfigURL & DefaultConnectionSettings) & Env vars
    let winInetClean = false
    let envClean = false
    try {
      const guard = await this.networkGuard.enforceOnce({ force: true, resetToDirect: true })
      winInetClean = guard.winInetClean
      envClean = guard.envClean
    } catch (err) {
      errors.push(`network guard: ${err instanceof Error ? err.message : String(err)}`)
    }

    // 4) Flush Windows DNS cache
    let dnsFlushed = false
    try {
      await execFileAsync('ipconfig.exe', ['/flushdns'], { windowsHide: true, timeout: 5000 })
      dnsFlushed = true
    } catch (err) {
      errors.push(`flushdns: ${err instanceof Error ? err.message : String(err)}`)
    }

    // 5) Restart Zapret service if it was installed and running
    let zapretRestarted: boolean | null = null
    try {
      const svcName = this.getZapretServiceName() || 'zapret'
      const st = await this.zapretDoctor.getServiceStatus(svcName)
      if (st.installed && st.running) {
        await execFileAsync('sc.exe', ['stop', svcName], { windowsHide: true, timeout: 5000 }).catch(
          () => undefined
        )
        for (let i = 0; i < 6; i++) {
          await new Promise((r) => setTimeout(r, 450))
          const cur = await this.zapretDoctor.getServiceStatus(svcName).catch(() => null)
          if (cur && !cur.running) break
        }
        await execFileAsync('sc.exe', ['start', svcName], { windowsHide: true, timeout: 6000 })
        zapretRestarted = true
      }
    } catch (err) {
      zapretRestarted = false
      errors.push(`zapret restart: ${err instanceof Error ? err.message : String(err)}`)
    }

    return {
      killedProcesses,
      winInetClean,
      envClean,
      dnsFlushed,
      zapretRestarted,
      errors
    }
  }
}
