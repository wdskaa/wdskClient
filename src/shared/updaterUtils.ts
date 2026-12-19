export interface GithubReleaseAsset {
  name: string
  browser_download_url: string
  size: number
  digest?: string | null
}

export type ChecksumAssetKind = 'sums' | 'single'

export const MAX_CHECKSUM_FILE_BYTES = 65_536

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

/**
 * Validates and normalizes a 64-character SHA-256 hex digest (lowercase).
 */
export function parseSha256Hex(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const s = raw.trim()
  return /^[0-9a-f]{64}$/i.test(s) ? s.toLowerCase() : null
}

/**
 * Parses GitHub Release asset `digest` field (`"sha256:<64-hex>"`).
 */
export function parseGithubAssetDigest(digest: string | null | undefined): string | null {
  if (typeof digest !== 'string') return null
  const trimmed = digest.trim()
  if (!trimmed.toLowerCase().startsWith('sha256:')) return null
  return parseSha256Hex(trimmed.slice(7))
}

/**
 * Finds the checksum asset for a Windows installer in a GitHub Release.
 * Priority: `<installerName>.sha256` -> `SHA256SUMS.txt` -> `checksums.txt`.
 */
export function selectChecksumAsset(
  assets: GithubReleaseAsset[],
  rawInstallerName: string
): { asset: GithubReleaseAsset; kind: ChecksumAssetKind } | null {
  const valid = assets.filter(
    (a) =>
      typeof a.name === 'string' &&
      typeof a.size === 'number' &&
      a.size > 0 &&
      a.size <= MAX_CHECKSUM_FILE_BYTES &&
      isAllowedUpdateUrl(a.browser_download_url)
  )
  const targetSingle = `${rawInstallerName.trim().toLowerCase()}.sha256`
  const single = valid.find((a) => a.name.trim().toLowerCase() === targetSingle)
  if (single) return { asset: single, kind: 'single' }

  const shaSums = valid.find((a) => a.name.trim().toLowerCase() === 'sha256sums.txt')
  if (shaSums) return { asset: shaSums, kind: 'sums' }

  const generic = valid.find((a) => a.name.trim().toLowerCase() === 'checksums.txt')
  if (generic) return { asset: generic, kind: 'sums' }

  return null
}

function extractBasename(rawPath: string): string {
  const cleaned = rawPath.trim().replace(/^\*/, '').replace(/^\.\//, '').replace(/^\.\\/, '')
  const parts = cleaned.split(/[\\/]/)
  return (parts[parts.length - 1] ?? '').trim()
}

function canonicalizeAssetName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '.')
    .replace(/-v(\d)/g, '-$1')
}

/**
 * Linear, ReDoS-safe parser for SHA256SUMS.txt / checksums.txt / `<installer>.sha256`.
 * Fails closed (returns null) if filename does not match or if conflicting hashes exist.
 */
export function parseChecksumFile(
  content: string,
  rawInstallerName: string,
  kind: ChecksumAssetKind
): string | null {
  if (typeof content !== 'string' || !content) return null
  const targetBase = extractBasename(rawInstallerName)
  if (!targetBase) return null
  const targetLower = targetBase.toLowerCase()
  const targetCanonical = canonicalizeAssetName(targetBase)

  const lines = content
    .replace(/^\uFEFF/, '')
    .split('\n')
    .map((l) => l.replace(/\r$/, '').trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'))

  if (lines.length === 0) return null

  // Single-file `.sha256` may contain a bare 64-hex digest on one line
  if (kind === 'single' && lines.length === 1 && !/\s/.test(lines[0])) {
    return parseSha256Hex(lines[0])
  }

  const exactMatches = new Set<string>()
  const canonicalMatches = new Set<string>()

  for (const line of lines) {
    let sepIdx = -1
    for (let i = 0; i < line.length; i++) {
      const ch = line.charCodeAt(i)
      if (ch === 32 || ch === 9) {
        sepIdx = i
        break
      }
    }
    if (sepIdx !== 64) continue
    const hash = parseSha256Hex(line.slice(0, 64))
    if (!hash) continue

    const rest = line.slice(sepIdx).trim()
    if (!rest) continue
    const entryBase = extractBasename(rest)
    if (!entryBase) continue

    if (entryBase.toLowerCase() === targetLower) {
      exactMatches.add(hash)
    } else if (canonicalizeAssetName(entryBase) === targetCanonical) {
      canonicalMatches.add(hash)
    }
  }

  if (exactMatches.size > 0) {
    return exactMatches.size === 1 ? Array.from(exactMatches)[0] : null
  }
  if (canonicalMatches.size > 0) {
    return canonicalMatches.size === 1 ? Array.from(canonicalMatches)[0] : null
  }
  return null
}

export type ResolveExpectedSha256Result =
  | { ok: true; sha256: string }
  | { ok: false; reason: 'missing' | 'conflict' | 'checksum_file_invalid' }

/**
 * Reconciles GitHub Release API `asset.digest` and a checksum file (`SHA256SUMS.txt`).
 * Fail-closed: requires at least one valid SHA-256, rejects invalid checksum files,
 * and rejects any conflict when both sources are present.
 */
export function resolveExpectedSha256(params: {
  digestSha256: string | null
  fileSha256: string | null
  hasChecksumAsset: boolean
}): ResolveExpectedSha256Result {
  const digest = parseSha256Hex(params.digestSha256)
  const fromFile = parseSha256Hex(params.fileSha256)

  if (params.hasChecksumAsset && !fromFile) {
    return { ok: false, reason: 'checksum_file_invalid' }
  }
  if (digest && fromFile) {
    if (digest !== fromFile) {
      return { ok: false, reason: 'conflict' }
    }
    return { ok: true, sha256: digest }
  }
  if (fromFile) {
    return { ok: true, sha256: fromFile }
  }
  if (digest) {
    return { ok: true, sha256: digest }
  }
  return { ok: false, reason: 'missing' }
}
