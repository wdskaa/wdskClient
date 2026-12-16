import net from 'net'
import fs from 'fs'
import { spawn } from 'child_process'
import { IGNORED_HAPP_PORTS } from '../../shared/constants'

export class HappBridgeManager {
  async isPortAlive(port: number, timeoutMs = 500): Promise<boolean> {
    if (IGNORED_HAPP_PORTS.includes(port)) return false
    return new Promise((resolve) => {
      const sock = new net.Socket()
      let settled = false
      const done = (ok: boolean): void => {
        if (settled) return
        settled = true
        sock.destroy()
        resolve(ok)
      }
      sock.setTimeout(timeoutMs)
      sock.once('connect', () => done(true))
      sock.once('timeout', () => done(false))
      sock.once('error', () => done(false))
      sock.connect(port, '127.0.0.1')
    })
  }

  async launchHappMinimized(happExePath: string, socksPort: number): Promise<boolean> {
    if (await this.isPortAlive(socksPort, 400)) {
      return true
    }
    if (!fs.existsSync(happExePath)) {
      return false
    }

    try {
      // Launch Happ detached and minimized via PowerShell Start-Process -WindowStyle Minimized
      const escaped = happExePath.replace(/'/g, "''")
      const ps = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-WindowStyle',
          'Hidden',
          '-Command',
          `Start-Process -FilePath '${escaped}' -WindowStyle Minimized`
        ],
        { windowsHide: true, detached: true, stdio: 'ignore' }
      )
      ps.unref()
    } catch {
      return false
    }

    // Wait up to 8s for Happ SOCKS5 port to come up
    const deadline = Date.now() + 8000
    while (Date.now() < deadline) {
      if (await this.isPortAlive(socksPort, 400)) {
        return true
      }
      await new Promise((r) => setTimeout(r, 500))
    }
    return false
  }
}
