import fs from 'fs'
import os from 'os'
import path from 'path'
import { spawn } from 'child_process'
import { WinHelperBridge } from './WinHelperBridge'

export class AiLauncherService {
  constructor(private readonly winHelper: WinHelperBridge) {}

  async launch(
    profileId: 'antigravity' | 'claude' | 'gemini',
    mixedPort: number
  ): Promise<{ ok: boolean; error?: string }> {
    const safePort =
      Number.isInteger(mixedPort) && mixedPort >= 1 && mixedPort <= 65535 ? mixedPort : 12080
    const proxyUrl = `http://127.0.0.1:${safePort}`
    const localAppData = process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local')

    try {
      if (profileId === 'claude') {
        // Claude is an MSIX package — must launch with Invoke-CommandInDesktopPackage
        const ps = `
$pkg = Get-AppxPackage *Claude* | Sort-Object Version -Descending | Select-Object -First 1
if (-not $pkg) { throw "Claude MSIX package not found" }
$manifest = [xml](Get-Content "$($pkg.InstallLocation)\\AppxManifest.xml")
$appId = $manifest.Package.Applications.Application.Id
if ($appId -is [array]) { $appId = $appId[0] }
$env:HTTP_PROXY = "${proxyUrl}"
$env:HTTPS_PROXY = "${proxyUrl}"
$env:ALL_PROXY = "${proxyUrl}"
$env:NO_PROXY = "localhost,127.0.0.1"
Invoke-CommandInDesktopPackage -PackageFamilyName $pkg.PackageFamilyName -AppId $appId -Command "$($pkg.InstallLocation)\\app\\claude.exe" -Args "--proxy-server=${proxyUrl}"
`
        await this.winHelper.runPowerShell(ps, 10000)
        return { ok: true }
      }

      const candidates =
        profileId === 'antigravity'
          ? [path.join(localAppData, 'Programs', 'antigravity', 'Antigravity.exe')]
          : [
              path.join(localAppData, 'Programs', 'Gemini', 'Gemini.exe'),
              path.join(localAppData, 'Gemini', 'Gemini.exe')
            ]

      const exe = candidates.find((p) => fs.existsSync(p))
      if (!exe) {
        return { ok: false, error: `Исполняемый файл для ${profileId} не найден` }
      }

      const child = spawn(exe, [`--proxy-server=${proxyUrl}`], {
        detached: true,
        stdio: 'ignore',
        env: {
          ...process.env,
          HTTP_PROXY: proxyUrl,
          HTTPS_PROXY: proxyUrl,
          ALL_PROXY: proxyUrl,
          NO_PROXY: 'localhost,127.0.0.1'
        }
      })
      child.on('error', () => {
        // Prevent uncaught spawn error
      })
      child.unref()
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }
}
