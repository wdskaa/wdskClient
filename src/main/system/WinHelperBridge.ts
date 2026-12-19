import { execFile } from 'child_process'
import { promisify } from 'util'
import { normalizeProcessName } from '../../shared/processUtils'
import type { WinInetRegistryState } from '../network/networkGuardUtils'

const execFileAsync = promisify(execFile)

export type WinInetProxySpec =
  | { mode: 'direct' }
  | { mode: 'pac'; pacUrl: string }
  | { mode: 'proxy'; server: string; bypass: string }

function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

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

  /**
   * Atomically applies Windows WinINet proxy / PAC settings via native InternetSetOptionW(75).
   * Updates BOTH HKCU Internet Settings AND binary Connections\DefaultConnectionSettings so
   * Vivaldi, Chrome, Edge, Opera, Brave, Yandex, and Firefox pick up PAC/Proxy immediately without restart.
   */
  async applyWinInetProxy(spec: WinInetProxySpec): Promise<boolean> {
    const flags = spec.mode === 'pac' ? 5 : spec.mode === 'proxy' ? 3 : 1
    const serverArg = spec.mode === 'proxy' ? psQuote(spec.server) : '$null'
    const bypassArg = spec.mode === 'proxy' ? psQuote(spec.bypass) : '$null'
    const pacArg = spec.mode === 'pac' ? psQuote(spec.pacUrl) : '$null'

    const ps = `
$ErrorActionPreference = 'SilentlyContinue'
$ok = $false
try {
  Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class WdskWinInet {
    private const int INTERNET_OPTION_REFRESH = 37;
    private const int INTERNET_OPTION_SETTINGS_CHANGED = 39;
    private const int INTERNET_OPTION_PER_CONNECTION_OPTION = 75;

    private const int INTERNET_PER_CONNECTION_FLAGS = 1;
    private const int INTERNET_PER_CONNECTION_PROXY_SERVER = 2;
    private const int INTERNET_PER_CONNECTION_PROXY_BYPASS = 3;
    private const int INTERNET_PER_CONNECTION_AUTOCONFIG_URL = 4;

    [StructLayout(LayoutKind.Explicit)]
    private struct OptionValue {
        [FieldOffset(0)] public uint dwValue;
        [FieldOffset(0)] public IntPtr pszValue;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct INTERNET_PER_CONNECTION_OPTION {
        public uint dwOption;
        public OptionValue Value;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct INTERNET_PER_CONNECTION_OPTION_LIST {
        public uint dwSize;
        public IntPtr pszConnection;
        public uint dwOptionCount;
        public uint dwOptionError;
        public IntPtr pOptions;
    }

    [DllImport("wininet.dll", EntryPoint = "InternetSetOptionW", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool InternetSetOptionW(IntPtr hInternet, int dwOption, IntPtr lpBuffer, int dwBufferLength);

    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Auto)]
    private static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);

    public static bool Apply(uint flags, string server, string bypass, string pacUrl) {
        IntPtr pServer = IntPtr.Zero;
        IntPtr pBypass = IntPtr.Zero;
        IntPtr pPac = IntPtr.Zero;
        IntPtr pOptions = IntPtr.Zero;
        IntPtr pList = IntPtr.Zero;
        try {
            if (!string.IsNullOrEmpty(server)) pServer = Marshal.StringToHGlobalUni(server);
            if (!string.IsNullOrEmpty(bypass)) pBypass = Marshal.StringToHGlobalUni(bypass);
            if (!string.IsNullOrEmpty(pacUrl)) pPac = Marshal.StringToHGlobalUni(pacUrl);

            var options = new INTERNET_PER_CONNECTION_OPTION[4];
            options[0].dwOption = INTERNET_PER_CONNECTION_FLAGS;
            options[0].Value.dwValue = flags;

            options[1].dwOption = INTERNET_PER_CONNECTION_PROXY_SERVER;
            options[1].Value.pszValue = pServer;

            options[2].dwOption = INTERNET_PER_CONNECTION_PROXY_BYPASS;
            options[2].Value.pszValue = pBypass;

            options[3].dwOption = INTERNET_PER_CONNECTION_AUTOCONFIG_URL;
            options[3].Value.pszValue = pPac;

            int optSize = Marshal.SizeOf(typeof(INTERNET_PER_CONNECTION_OPTION));
            pOptions = Marshal.AllocHGlobal(optSize * options.Length);
            for (int i = 0; i < options.Length; i++) {
                Marshal.StructureToPtr(options[i], IntPtr.Add(pOptions, i * optSize), false);
            }

            int listSize = Marshal.SizeOf(typeof(INTERNET_PER_CONNECTION_OPTION_LIST));
            var list = new INTERNET_PER_CONNECTION_OPTION_LIST {
                dwSize = (uint)listSize,
                pszConnection = IntPtr.Zero,
                dwOptionCount = (uint)options.Length,
                dwOptionError = 0,
                pOptions = pOptions
            };

            pList = Marshal.AllocHGlobal(listSize);
            Marshal.StructureToPtr(list, pList, false);

            bool ok = InternetSetOptionW(IntPtr.Zero, INTERNET_OPTION_PER_CONNECTION_OPTION, pList, listSize);
            InternetSetOptionW(IntPtr.Zero, INTERNET_OPTION_SETTINGS_CHANGED, IntPtr.Zero, 0);
            InternetSetOptionW(IntPtr.Zero, INTERNET_OPTION_REFRESH, IntPtr.Zero, 0);

            UIntPtr res;
            SendMessageTimeout((IntPtr)0xffff, 0x001A, UIntPtr.Zero, "Environment", 2, 1000, out res);
            return ok;
        } finally {
            if (pList != IntPtr.Zero) Marshal.FreeHGlobal(pList);
            if (pOptions != IntPtr.Zero) Marshal.FreeHGlobal(pOptions);
            if (pServer != IntPtr.Zero) Marshal.FreeHGlobal(pServer);
            if (pBypass != IntPtr.Zero) Marshal.FreeHGlobal(pBypass);
            if (pPac != IntPtr.Zero) Marshal.FreeHGlobal(pPac);
        }
    }
}
"@
  $ok = [WdskWinInet]::Apply(${flags}, ${serverArg}, ${bypassArg}, ${pacArg})
} catch {
  $ok = $false
}

$inet = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
if (-not $ok) {
  # Fallback when csc.exe / Add-Type is blocked or delayed by AV: update Registry + DefaultConnectionSettings directly
  if (${flags} -eq 5) {
    Set-ItemProperty -Path $inet -Name ProxyEnable -Value 0 -Type DWord
    Set-ItemProperty -Path $inet -Name AutoConfigURL -Value ${pacArg} -Type String
    Remove-ItemProperty -Path $inet -Name ProxyServer -ErrorAction SilentlyContinue
  } elseif (${flags} -eq 3) {
    Set-ItemProperty -Path $inet -Name ProxyEnable -Value 1 -Type DWord
    Set-ItemProperty -Path $inet -Name ProxyServer -Value ${serverArg} -Type String
    Set-ItemProperty -Path $inet -Name ProxyOverride -Value ${bypassArg} -Type String
    Remove-ItemProperty -Path $inet -Name AutoConfigURL -ErrorAction SilentlyContinue
  } else {
    Set-ItemProperty -Path $inet -Name ProxyEnable -Value 0 -Type DWord
    Remove-ItemProperty -Path $inet -Name ProxyServer -ErrorAction SilentlyContinue
    Remove-ItemProperty -Path $inet -Name AutoConfigURL -ErrorAction SilentlyContinue
  }
  $connPath = "$inet\\Connections"
  $raw = (Get-ItemProperty -Path $connPath -Name DefaultConnectionSettings -ErrorAction SilentlyContinue).DefaultConnectionSettings
  if ($raw -and $raw.Length -ge 12) {
    [byte[]]$buf = $raw
    $buf[4] = [byte](($buf[4] + 1) % 256)
    $buf[8] = [byte]${flags}
    Set-ItemProperty -Path $connPath -Name DefaultConnectionSettings -Value $buf -Type Binary
  }
  $ok = $true
} else {
  if (${flags} -eq 1) {
    Remove-ItemProperty -Path $inet -Name ProxyServer -ErrorAction SilentlyContinue
    Remove-ItemProperty -Path $inet -Name AutoConfigURL -ErrorAction SilentlyContinue
  } elseif (${flags} -eq 5) {
    Remove-ItemProperty -Path $inet -Name ProxyServer -ErrorAction SilentlyContinue
  } elseif (${flags} -eq 3) {
    Remove-ItemProperty -Path $inet -Name AutoConfigURL -ErrorAction SilentlyContinue
  }
}
if ($ok) { 'OK' } else { 'FAIL' }
`
    try {
      const out = await this.runPowerShell(ps, 15000)
      return out === 'OK'
    } catch {
      return false
    }
  }

  /**
   * Reads actual Windows WinINet proxy/PAC state from HKCU Internet Settings
   * and Connections\DefaultConnectionSettings[8] (bit 0x04 = AutoConfig enabled).
   * Never throws when keys are absent; returns null only if PowerShell/JSON reading fails.
   */
  async readWinInetProxyState(): Promise<WinInetRegistryState | null> {
    const ps = `
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$inet = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
$props = Get-ItemProperty -Path $inet -ErrorAction SilentlyContinue
$proxyEnable = $false
$proxyServer = $null
$proxyOverride = $null
$autoConfigUrl = $null
if ($null -ne $props) {
  if ($null -ne $props.ProxyEnable) { $proxyEnable = ([int]$props.ProxyEnable) -ne 0 }
  if ($null -ne $props.ProxyServer -and [string]$props.ProxyServer -ne '') { $proxyServer = [string]$props.ProxyServer }
  if ($null -ne $props.ProxyOverride -and [string]$props.ProxyOverride -ne '') { $proxyOverride = [string]$props.ProxyOverride }
  if ($null -ne $props.AutoConfigURL -and [string]$props.AutoConfigURL -ne '') { $autoConfigUrl = [string]$props.AutoConfigURL }
}
$connPath = "$inet\\Connections"
$raw = (Get-ItemProperty -Path $connPath -Name DefaultConnectionSettings -ErrorAction SilentlyContinue).DefaultConnectionSettings
if ($raw -is [byte[]] -and $raw.Length -ge 9) {
  $autoConfigEnabled = (([int]$raw[8]) -band 4) -ne 0
} else {
  $autoConfigEnabled = [bool]$autoConfigUrl
}
[PSCustomObject]@{
  proxyEnable = $proxyEnable
  proxyServer = $proxyServer
  proxyOverride = $proxyOverride
  autoConfigUrl = $autoConfigUrl
  autoConfigEnabled = $autoConfigEnabled
} | ConvertTo-Json -Compress
`
    try {
      const out = await this.runPowerShell(ps, 6000)
      if (!out) return null
      const parsed = JSON.parse(out) as Record<string, unknown>
      if (!parsed || typeof parsed !== 'object') return null
      const proxyServer =
        typeof parsed.proxyServer === 'string' && parsed.proxyServer.trim()
          ? parsed.proxyServer.trim()
          : null
      const proxyOverride =
        typeof parsed.proxyOverride === 'string' && parsed.proxyOverride.trim()
          ? parsed.proxyOverride.trim()
          : null
      const autoConfigUrl =
        typeof parsed.autoConfigUrl === 'string' && parsed.autoConfigUrl.trim()
          ? parsed.autoConfigUrl.trim()
          : null
      const autoConfigEnabled =
        typeof parsed.autoConfigEnabled === 'boolean'
          ? parsed.autoConfigEnabled
          : Boolean(autoConfigUrl)
      return {
        proxyEnable: Boolean(parsed.proxyEnable),
        proxyServer,
        proxyOverride,
        autoConfigUrl,
        autoConfigEnabled
      }
    } catch {
      return null
    }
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

  /**
   * Detects if a running process (e.g. Telegram.exe) is stuck in SynSent trying to connect
   * to a dead local proxy on 127.0.0.1 / ::1 (outside wdskClient's own listening ports).
   */
  async detectDeadLoopbackProxy(
    processName: string,
    allowedPorts: number[] = []
  ): Promise<number | null> {
    const base = normalizeProcessName(processName)
      .replace(/\.exe$/i, '')
      .replace(/[^a-zA-Z0-9 _.-]/g, '')
    if (!base) return null
    const safeAllowed = allowedPorts.filter((p) => Number.isInteger(p) && p > 0).join(',')
    const ps = `
$pids = @(Get-Process -Name '${base.replace(/'/g, "''")}' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id)
if ($pids.Count -gt 0) {
  $allow = @(${safeAllowed})
  $hit = Get-NetTCPConnection -OwningProcess $pids -ErrorAction SilentlyContinue |
    Where-Object {
      ($_.RemoteAddress -eq '127.0.0.1' -or $_.RemoteAddress -eq '::1') -and
      $_.State -eq 'SynSent' -and
      $_.RemotePort -gt 0 -and
      ($allow -notcontains $_.RemotePort)
    } | Select-Object -First 1 -ExpandProperty RemotePort
  if ($hit) { [string]$hit }
}
`
    try {
      const out = await this.runPowerShell(ps, 3500)
      const port = Number(out.trim())
      return Number.isInteger(port) && port > 0 ? port : null
    } catch {
      return null
    }
  }

  /**
   * Hot-pickup helper: cleanly terminates stale direct Established IPv4 TCP sockets
   * belonging to the given process(es) via Win32 SetTcpEntry(MIB_TCP_STATE_DELETE_TCB)
   * so already-running apps reconnect immediately through wdsk-tun without a restart.
   * Never touches loopback, RFC1918 private/LAN, link-local, multicast, or already-TUN (172.19.0.*) sockets.
   */
  async resetExternalTcpConnections(processNames: string[], flushDns = true): Promise<number> {
    const bases = Array.from(
      new Set(
        processNames
          .map((p) =>
            normalizeProcessName(p)
              .replace(/\.exe$/i, '')
              .replace(/[^a-zA-Z0-9 _.-]/g, '')
          )
          .filter(Boolean)
      )
    )
    if (bases.length === 0) return 0
    const nameLiterals = bases.map((b) => psQuote(b)).join(', ')

    const ps = `
$ErrorActionPreference = 'SilentlyContinue'
if (${flushDns ? '$true' : '$false'}) {
  Clear-DnsClientCache -ErrorAction SilentlyContinue | Out-Null
}
$targetPids = @(Get-Process -Name @(${nameLiterals}) -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id)
if ($targetPids.Count -eq 0) { '0'; exit 0 }
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class WdskTcpReset {
    private const int AF_INET = 2;
    private const int TCP_TABLE_OWNER_PID_CONNECTIONS = 4;
    private const uint MIB_TCP_STATE_ESTAB = 5;
    private const uint MIB_TCP_STATE_DELETE_TCB = 12;

    [StructLayout(LayoutKind.Sequential)]
    private struct MIB_TCPROW_OWNER_PID {
        public uint dwState;
        public uint dwLocalAddr;
        public uint dwLocalPort;
        public uint dwRemoteAddr;
        public uint dwRemotePort;
        public uint dwOwningPid;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MIB_TCPROW {
        public uint dwState;
        public uint dwLocalAddr;
        public uint dwLocalPort;
        public uint dwRemoteAddr;
        public uint dwRemotePort;
    }

    [DllImport("iphlpapi.dll", SetLastError = true)]
    private static extern uint GetExtendedTcpTable(IntPtr pTcpTable, ref int dwOutBufLen, bool sort, int ipVersion, int tblClass, uint reserved);

    [DllImport("iphlpapi.dll", SetLastError = true)]
    private static extern uint SetTcpEntry(ref MIB_TCPROW pTcpRow);

    private static bool IsPrivateOrLocal(uint addr) {
        byte b0 = (byte)(addr & 0xFF);
        byte b1 = (byte)((addr >> 8) & 0xFF);
        if (b0 == 0 || b0 == 10 || b0 == 127 || b0 >= 224) return true;
        if (b0 == 100 && b1 >= 64 && b1 <= 127) return true;
        if (b0 == 169 && b1 == 254) return true;
        if (b0 == 172 && b1 >= 16 && b1 <= 31) return true;
        if (b0 == 192 && b1 == 168) return true;
        return false;
    }

    private static bool IsWdskTunLocal(uint addr) {
        byte b0 = (byte)(addr & 0xFF);
        byte b1 = (byte)((addr >> 8) & 0xFF);
        byte b2 = (byte)((addr >> 16) & 0xFF);
        return b0 == 172 && b1 == 19 && b2 == 0;
    }

    public static int ResetForPids(int[] pids) {
        var pidSet = new HashSet<uint>();
        foreach (int p in pids) {
            if (p > 0) pidSet.Add((uint)p);
        }
        if (pidSet.Count == 0) return 0;

        int bufSize = 0;
        GetExtendedTcpTable(IntPtr.Zero, ref bufSize, false, AF_INET, TCP_TABLE_OWNER_PID_CONNECTIONS, 0);
        if (bufSize <= 0) return 0;
        bufSize += 4096;

        int closed = 0;
        for (int attempt = 0; attempt < 3; attempt++) {
            IntPtr buffer = Marshal.AllocHGlobal(bufSize);
            try {
                uint ret = GetExtendedTcpTable(buffer, ref bufSize, false, AF_INET, TCP_TABLE_OWNER_PID_CONNECTIONS, 0);
                if (ret == 122) {
                    bufSize += 4096;
                    continue;
                }
                if (ret != 0) return 0;

                int numEntries = Marshal.ReadInt32(buffer);
                IntPtr rowPtr = IntPtr.Add(buffer, 4);
                int rowSize = Marshal.SizeOf(typeof(MIB_TCPROW_OWNER_PID));
                for (int i = 0; i < numEntries; i++) {
                    var row = (MIB_TCPROW_OWNER_PID)Marshal.PtrToStructure(rowPtr, typeof(MIB_TCPROW_OWNER_PID));
                    rowPtr = IntPtr.Add(rowPtr, rowSize);
                    if (row.dwState != MIB_TCP_STATE_ESTAB) continue;
                    if (!pidSet.Contains(row.dwOwningPid)) continue;
                    if (IsPrivateOrLocal(row.dwRemoteAddr)) continue;
                    if (IsWdskTunLocal(row.dwLocalAddr)) continue;
                    var del = new MIB_TCPROW {
                        dwState = MIB_TCP_STATE_DELETE_TCB,
                        dwLocalAddr = row.dwLocalAddr,
                        dwLocalPort = row.dwLocalPort,
                        dwRemoteAddr = row.dwRemoteAddr,
                        dwRemotePort = row.dwRemotePort
                    };
                    if (SetTcpEntry(ref del) == 0) {
                        closed++;
                    }
                }
                return closed;
            } finally {
                Marshal.FreeHGlobal(buffer);
            }
        }
        return closed;
    }
}
"@
[string]([WdskTcpReset]::ResetForPids([int[]]$targetPids))
`
    try {
      const out = await this.runPowerShell(ps, 6000)
      const n = Number(out.trim())
      return Number.isInteger(n) && n >= 0 ? n : 0
    } catch {
      return 0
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
