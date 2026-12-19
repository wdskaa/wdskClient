import type { WinInetProxySpec } from '../system/WinHelperBridge'

export interface WinInetRegistryState {
  proxyEnable: boolean
  proxyServer: string | null
  proxyOverride: string | null
  autoConfigUrl: string | null
  /** true if Connections\DefaultConnectionSettings[8] has bit 0x04 set (or blob missing and URL is non-empty) */
  autoConfigEnabled: boolean
}

export interface PersistedNetworkGuardState {
  version: 1
  mode: 'proxy' | 'pac'
  server?: string
  pacUrl?: string
  bypass?: string
  appliedAt: number
  previous: WinInetRegistryState | null
}

const WDSK_PAC_REGEX = /^http:\/\/127\.0\.0\.1:\d+\/proxy\.pac(?:\?v=\d+)?$/i

function matchesProxyEndpoint(proxyServer: string, expectedEndpoint: string): boolean {
  const trimmed = proxyServer.trim().toLowerCase()
  const target = expectedEndpoint.trim().toLowerCase()
  if (!trimmed || !target) return false
  if (trimmed === target) return true

  // Handle per-protocol WinINet ProxyServer syntax like "http=127.0.0.1:12080;https=127.0.0.1:12080"
  const segments = trimmed.split(';')
  for (const seg of segments) {
    const part = seg.trim()
    if (!part) continue
    const eqIdx = part.indexOf('=')
    const endpoint = eqIdx >= 0 ? part.slice(eqIdx + 1).trim() : part
    if (endpoint === target) return true
  }
  return false
}

/**
 * Determines whether the current Windows WinINet settings belong to wdskClient.
 * Matches either the persisted state file (handles mixedPort changes after crash)
 * or explicit wdskClient local endpoints, without touching foreign proxies (e.g. Happ, Clash, corp).
 */
export function isWdskOwnedWinInet(
  reg: WinInetRegistryState,
  persisted: PersistedNetworkGuardState | null,
  configuredMixedPort: number
): boolean {
  const srv = reg.proxyServer?.trim() ?? ''
  const pac = reg.autoConfigUrl?.trim() ?? ''

  // 1. Exact match against persisted state file (catches mixedPort changes or dynamic PAC port)
  if (persisted) {
    if (
      persisted.mode === 'proxy' &&
      reg.proxyEnable &&
      persisted.server &&
      matchesProxyEndpoint(srv, persisted.server)
    ) {
      return true
    }
    if (
      persisted.mode === 'pac' &&
      persisted.pacUrl &&
      (reg.autoConfigEnabled || !reg.proxyEnable) &&
      pac.toLowerCase() === persisted.pacUrl.trim().toLowerCase()
    ) {
      return true
    }
  }

  // 2. Fallback heuristic when state file is absent (upgrade from older version or lost file)
  if (reg.autoConfigEnabled && pac && WDSK_PAC_REGEX.test(pac)) {
    return true
  }
  if (
    reg.proxyEnable &&
    srv &&
    Number.isInteger(configuredMixedPort) &&
    configuredMixedPort >= 1 &&
    configuredMixedPort <= 65535
  ) {
    if (matchesProxyEndpoint(srv, `127.0.0.1:${configuredMixedPort}`)) {
      return true
    }
  }

  return false
}

/**
 * Returns the user's pre-existing WinINet settings only if they are actually active
 * and do NOT belong to wdskClient.
 */
export function extractForeignPreviousState(
  reg: WinInetRegistryState | null,
  configuredMixedPort: number
): WinInetRegistryState | null {
  if (!reg) return null
  if (isWdskOwnedWinInet(reg, null, configuredMixedPort)) return null

  const hasForeignProxy = Boolean(reg.proxyEnable && reg.proxyServer?.trim())
  const hasForeignPac = Boolean(reg.autoConfigEnabled && reg.autoConfigUrl?.trim())
  if (!hasForeignProxy && !hasForeignPac) return null

  return {
    proxyEnable: hasForeignProxy,
    proxyServer: hasForeignProxy ? reg.proxyServer!.trim() : null,
    proxyOverride: hasForeignProxy ? (reg.proxyOverride?.trim() || null) : null,
    autoConfigUrl: hasForeignPac ? reg.autoConfigUrl!.trim() : null,
    autoConfigEnabled: hasForeignPac
  }
}

/**
 * Converts a saved foreign WinInetRegistryState into a WinInetProxySpec for safe restoration.
 * If both ProxyServer and AutoConfigURL were active, manual ProxyServer takes precedence.
 */
export function previousStateToProxySpec(
  prev: WinInetRegistryState | null | undefined,
  configuredMixedPort: number
): WinInetProxySpec {
  const valid = extractForeignPreviousState(prev ?? null, configuredMixedPort)
  if (!valid) return { mode: 'direct' }

  if (valid.proxyEnable && valid.proxyServer) {
    return {
      mode: 'proxy',
      server: valid.proxyServer,
      bypass: valid.proxyOverride ?? '<local>'
    }
  }
  if (valid.autoConfigEnabled && valid.autoConfigUrl) {
    return {
      mode: 'pac',
      pacUrl: valid.autoConfigUrl
    }
  }
  return { mode: 'direct' }
}

function parseRegistryState(raw: unknown): WinInetRegistryState | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  if (typeof obj.proxyEnable !== 'boolean') return null
  const proxyServer = typeof obj.proxyServer === 'string' && obj.proxyServer.trim() ? obj.proxyServer.trim() : null
  const proxyOverride =
    typeof obj.proxyOverride === 'string' && obj.proxyOverride.trim() ? obj.proxyOverride.trim() : null
  const autoConfigUrl =
    typeof obj.autoConfigUrl === 'string' && obj.autoConfigUrl.trim() ? obj.autoConfigUrl.trim() : null
  const autoConfigEnabled =
    typeof obj.autoConfigEnabled === 'boolean' ? obj.autoConfigEnabled : Boolean(autoConfigUrl)

  return {
    proxyEnable: obj.proxyEnable,
    proxyServer,
    proxyOverride,
    autoConfigUrl,
    autoConfigEnabled
  }
}

export function parsePersistedNetworkGuardState(raw: unknown): PersistedNetworkGuardState | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  if (obj.version !== 1) return null
  if (obj.mode !== 'proxy' && obj.mode !== 'pac') return null

  const server = typeof obj.server === 'string' && obj.server.trim() ? obj.server.trim() : undefined
  const pacUrl = typeof obj.pacUrl === 'string' && obj.pacUrl.trim() ? obj.pacUrl.trim() : undefined
  const bypass = typeof obj.bypass === 'string' ? obj.bypass : undefined
  const appliedAt = typeof obj.appliedAt === 'number' && Number.isFinite(obj.appliedAt) ? obj.appliedAt : 0

  if (obj.mode === 'proxy' && !server) return null
  if (obj.mode === 'pac' && !pacUrl) return null

  const previous = obj.previous ? parseRegistryState(obj.previous) : null

  return {
    version: 1,
    mode: obj.mode,
    ...(server ? { server } : {}),
    ...(pacUrl ? { pacUrl } : {}),
    ...(bypass !== undefined ? { bypass } : {}),
    appliedAt,
    previous
  }
}
