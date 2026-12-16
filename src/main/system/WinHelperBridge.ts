import { execFile } from 'child_process'
import { promisify } from 'util'

const execFileAsync = promisify(execFile)

export class WinHelperBridge {
  async runPowerShell(script: string, timeoutMs = 10000): Promise<string> {
    const encoded = Buffer.from(script, 'utf16le').toString('base64')
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }
    )
    return stdout.trim()
  }

  async flushWinInetAndBroadcast(): Promise<void> {
    const ps = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class WdskWinNet {
    [DllImport("wininet.dll", SetLastError = true)]
    public static extern bool InternetSetOption(IntPtr hInternet, int dwOption, IntPtr lpBuffer, int dwBufferLength);
    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Auto)]
    public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);
    public static void Flush() {
        InternetSetOption(IntPtr.Zero, 39, IntPtr.Zero, 0);
        InternetSetOption(IntPtr.Zero, 37, IntPtr.Zero, 0);
        UIntPtr res;
        SendMessageTimeout((IntPtr)0xffff, 0x001A, UIntPtr.Zero, "Environment", 2, 1000, out res);
    }
}
"@ -ErrorAction SilentlyContinue
[WdskWinNet]::Flush()
`
    await this.runPowerShell(ps, 6000).catch(() => undefined)
  }

  async listRunningProcessNames(): Promise<Set<string>> {
    try {
      const { stdout } = await execFileAsync('tasklist.exe', ['/FO', 'CSV', '/NH'], {
        windowsHide: true,
        timeout: 4000,
        maxBuffer: 4 * 1024 * 1024
      })
      const names = new Set<string>()
      for (const line of stdout.split(/\r?\n/)) {
        const m = /^"([^"]+)"/.exec(line.trim())
        if (m) names.add(m[1].toLowerCase())
      }
      return names
    } catch {
      return new Set<string>()
    }
  }

  async setTaskSchedulerAutoStart(exePath: string, enabled: boolean): Promise<boolean> {
    const taskName = 'wdskClientAutoStart'
    try {
      if (!enabled) {
        await execFileAsync('schtasks.exe', ['/Delete', '/TN', taskName, '/F'], {
          windowsHide: true,
          timeout: 5000
        }).catch(() => undefined)
        return true
      }
      await execFileAsync(
        'schtasks.exe',
        [
          '/Create',
          '/TN',
          taskName,
          '/TR',
          `"${exePath}" --minimized`,
          '/SC',
          'ONLOGON',
          '/RL',
          'HIGHEST',
          '/F'
        ],
        { windowsHide: true, timeout: 6000 }
      )
      return true
    } catch {
      return false
    }
  }
}
