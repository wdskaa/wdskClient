export interface GithubReleaseAsset {
  name: string
  browser_download_url: string
  size: number
}

export const GITHUB_REPO_OWNER = 'wdskaa'
export const GITHUB_REPO_NAME = 'wdskClient'
export const GITHUB_REPO_URL = `https://github.com/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}`
export const GITHUB_RELEASES_PAGE_URL = `${GITHUB_REPO_URL}/releases`
export const GITHUB_LATEST_RELEASE_URL = `https://api.github.com/repos/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/releases/latest`

export const ALLOWED_UPDATE_HOSTS: ReadonlySet<string> = new Set([
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com'
])

export function isAllowedUpdateUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl)
    return u.protocol === 'https:' && ALLOWED_UPDATE_HOSTS.has(u.hostname.toLowerCase())
  } catch {
    return false
  }
}

export function isAllowedReleasePageUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl)
    return (
      u.protocol === 'https:' &&
      u.hostname.toLowerCase() === 'github.com' &&
      u.pathname.toLowerCase().startsWith(`/${GITHUB_REPO_OWNER.toLowerCase()}/${GITHUB_REPO_NAME.toLowerCase()}/releases`)
    )
  } catch {
    return false
  }
}

/**
 * Parses short or full version tags into numeric [major, minor, patch] tuples:
 * 'v1.10' -> [1, 10, 0], '1.9.2-beta.1' -> [1, 9, 2]
 */
export function parseSemverTuple(raw: string): [number, number, number] | null {
  const clean = raw.trim().replace(/^v/i, '').split('-', 1)[0]
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?$/.exec(clean)
  if (!m) return null
  return [Number(m[1]), Number(m[2]), Number(m[3] ?? '0')]
}

/**
 * Numeric SemVer comparison: 1.10 > 1.9, 1.9.1 > 1.9.0, 'v1.8' === '1.8.0'
 */
export function compareVersions(a: string, b: string): -1 | 0 | 1 {
  const pa = parseSemverTuple(a)
  const pb = parseSemverTuple(b)
  if (!pa || !pb) return 0
  for (let i = 0; i < 3; i++) {
    if (pa[i] > pb[i]) return 1
    if (pa[i] < pb[i]) return -1
  }
  return 0
}

export function isNewerVersion(candidate: string, current: string): boolean {
  return compareVersions(candidate, current) === 1
}

export function selectWindowsInstallerAsset(
  assets: GithubReleaseAsset[]
): GithubReleaseAsset | null {
  const valid = assets.filter(
    (a) =>
      typeof a.name === 'string' &&
      a.name.toLowerCase().endsWith('.exe') &&
      !/uninstall/i.test(a.name) &&
      typeof a.size === 'number' &&
      a.size >= 1_000_000 &&
      isAllowedUpdateUrl(a.browser_download_url)
  )
  return valid.find((a) => /^wdskClient-Setup-.*\.exe$/i.test(a.name)) ?? valid[0] ?? null
}

export function sanitizeInstallerFilename(rawName: string): string {
  const base = rawName.split(/[\\/]/).pop() ?? 'wdskClient-Setup.exe'
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_')
  return cleaned.toLowerCase().endsWith('.exe') ? cleaned : `${cleaned}.exe`
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 МБ'
  const mb = bytes / (1024 * 1024)
  if (mb >= 100) return `${mb.toFixed(0)} МБ`
  if (mb >= 10) return `${mb.toFixed(1)} МБ`
  return `${mb.toFixed(2)} МБ`
}

/**
 * Pure check gating stale background update re-checks (e.g. when restoring window from tray).
 */
export function shouldTriggerStaleUpdateCheck(params: {
  phase: string
  checkedAt: number | null
  now: number
  cooldownMs: number
}): boolean {
  const { phase, checkedAt, now, cooldownMs } = params
  if (phase === 'checking' || phase === 'downloading' || phase === 'verifying' || phase === 'installing') {
    return false
  }
  if (checkedAt !== null && now - checkedAt < cooldownMs) {
    return false
  }
  return true
}

/**
 * Pure gate ensuring an auto-discovered update notifies at most once per version
 * and skips duplicate desktop HUD alerts during manual checks.
 */
export function shouldNotifyDiscoveredUpdate(
  prevNotifiedVersion: string | null,
  discoveredDisplayVersion: string,
  manual: boolean
): boolean {
  if (manual) return false
  return prevNotifiedVersion !== discoveredDisplayVersion
}
