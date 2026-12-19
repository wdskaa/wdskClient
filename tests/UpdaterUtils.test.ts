import { describe, expect, it } from 'vitest'
import {
  compareVersions,
  formatBytesCompact,
  isAllowedReleasePageUrl,
  isAllowedUpdateUrl,
  isNewerVersion,
  parseChecksumFile,
  parseGithubAssetDigest,
  parseSha256Hex,
  parseSemverTuple,
  resolveExpectedSha256,
  sanitizeInstallerFilename,
  selectChecksumAsset,
  selectWindowsInstallerAsset,
  shouldNotifyDiscoveredUpdate,
  shouldTriggerStaleUpdateCheck
} from '../src/shared/updaterUtils'

describe('Auto-Updater pure utilities', () => {
  it('parses and compares short and full SemVer tags numerically', () => {
    expect(parseSemverTuple('v1.8')).toEqual([1, 8, 0])
    expect(parseSemverTuple('1.10.0')).toEqual([1, 10, 0])
    expect(parseSemverTuple('v1.9.2-beta.1')).toEqual([1, 9, 2])
    expect(parseSemverTuple('not-a-ver')).toBeNull()

    expect(compareVersions('1.10', '1.9')).toBe(1)
    expect(compareVersions('v1.9.1', '1.9.0')).toBe(1)
    expect(compareVersions('1.8.0', 'v1.8')).toBe(0)
    expect(compareVersions('1.8.0', '1.9.0')).toBe(-1)

    expect(isNewerVersion('v1.9', '1.8.0')).toBe(true)
    expect(isNewerVersion('v1.10', 'v1.9')).toBe(true)
    expect(isNewerVersion('v1.8', '1.8.0')).toBe(false)
    expect(isNewerVersion('v1.7', '1.8.0')).toBe(false)
  })

  it('enforces strict HTTPS GitHub host allowlist for downloads and release pages', () => {
    expect(isAllowedUpdateUrl('https://api.github.com/repos/wdskaa/wdskClient/releases/latest')).toBe(true)
    expect(isAllowedUpdateUrl('https://github.com/wdskaa/wdskClient/releases/download/v1.9/wdskClient-Setup-v1.9.exe')).toBe(true)
    expect(isAllowedUpdateUrl('https://objects.githubusercontent.com/github-production-release-asset/123')).toBe(true)
    expect(isAllowedUpdateUrl('https://release-assets.githubusercontent.com/file.exe')).toBe(true)

    expect(isAllowedUpdateUrl('http://github.com/wdskaa/wdskClient/releases/download/v1.9/a.exe')).toBe(false)
    expect(isAllowedUpdateUrl('https://evil.com/wdskClient-Setup-v1.9.exe')).toBe(false)
    expect(isAllowedUpdateUrl('https://github.com.evil.com/a.exe')).toBe(false)
    expect(isAllowedUpdateUrl('file:///C:/evil.exe')).toBe(false)

    expect(isAllowedReleasePageUrl('https://github.com/wdskaa/wdskClient/releases/tag/v1.9')).toBe(true)
    expect(isAllowedReleasePageUrl('https://github.com/other/repo/releases/tag/v1.9')).toBe(false)
  })

  it('selects the official NSIS setup .exe and ignores blockmaps, zips, uninstallers, and tiny files', () => {
    const picked = selectWindowsInstallerAsset([
      {
        name: 'wdskClient-v1.9-source.zip',
        browser_download_url: 'https://github.com/wdskaa/wdskClient/releases/download/v1.9/wdskClient-v1.9-source.zip',
        size: 5_000_000
      },
      {
        name: 'Uninstall wdskClient.exe',
        browser_download_url: 'https://github.com/wdskaa/wdskClient/releases/download/v1.9/Uninstall.exe',
        size: 10_000_000
      },
      {
        name: 'wdskClient-Setup-v1.9.exe.blockmap',
        browser_download_url: 'https://github.com/wdskaa/wdskClient/releases/download/v1.9/wdskClient-Setup-v1.9.exe.blockmap',
        size: 100_000
      },
      {
        name: 'wdskClient-Setup-v1.9.exe',
        browser_download_url: 'https://github.com/wdskaa/wdskClient/releases/download/v1.9/wdskClient-Setup-v1.9.exe',
        size: 105_000_000
      }
    ])
    expect(picked?.name).toBe('wdskClient-Setup-v1.9.exe')

    // Rejects untrusted host or tiny file
    expect(
      selectWindowsInstallerAsset([
        {
          name: 'wdskClient-Setup-v1.9.exe',
          browser_download_url: 'https://evil.example/wdskClient-Setup-v1.9.exe',
          size: 105_000_000
        },
        {
          name: 'wdskClient-Setup-v1.9.exe',
          browser_download_url: 'https://github.com/wdskaa/wdskClient/releases/download/v1.9/tiny.exe',
          size: 12_000
        }
      ])
    ).toBeNull()
  })

  it('sanitizes installer filenames against path traversal and formats byte sizes cleanly', () => {
    expect(sanitizeInstallerFilename('..\\..\\evil\\setup.exe')).toBe('setup.exe')
    expect(sanitizeInstallerFilename('wdskClient Setup (v1.9).exe')).toBe('wdskClient_Setup__v1.9_.exe')
    expect(formatBytesCompact(105 * 1024 * 1024)).toBe('105 МБ')
    expect(formatBytesCompact(12.4 * 1024 * 1024)).toBe('12.4 МБ')
  })

  it('gates stale window-restore checks by phase and cooldown', () => {
    const cooldown = 3 * 60 * 1000
    expect(
      shouldTriggerStaleUpdateCheck({
        phase: 'idle',
        checkedAt: null,
        now: 10_000,
        cooldownMs: cooldown
      })
    ).toBe(true)
    expect(
      shouldTriggerStaleUpdateCheck({
        phase: 'idle',
        checkedAt: 100_000,
        now: 100_000 + 60_000,
        cooldownMs: cooldown
      })
    ).toBe(false)
    expect(
      shouldTriggerStaleUpdateCheck({
        phase: 'up-to-date',
        checkedAt: 100_000,
        now: 100_000 + cooldown + 1,
        cooldownMs: cooldown
      })
    ).toBe(true)
    expect(
      shouldTriggerStaleUpdateCheck({
        phase: 'downloading',
        checkedAt: 0,
        now: 999_999_999,
        cooldownMs: cooldown
      })
    ).toBe(false)
  })

  it('notifies once per discovered version for background checks and skips manual checks', () => {
    expect(shouldNotifyDiscoveredUpdate(null, 'v1.10', false)).toBe(true)
    expect(shouldNotifyDiscoveredUpdate('v1.10', 'v1.10', false)).toBe(false)
    expect(shouldNotifyDiscoveredUpdate('v1.10', 'v1.11', false)).toBe(true)
    expect(shouldNotifyDiscoveredUpdate(null, 'v1.10', true)).toBe(false)
  })

  it('parses SHA-256 hex digests, GitHub asset.digest, and SHA256SUMS.txt variants safely', () => {
    const hashA = 'a'.repeat(64)
    const hashB = 'B'.repeat(64)

    expect(parseSha256Hex(hashB)).toBe('b'.repeat(64))
    expect(parseSha256Hex('abc')).toBeNull()
    expect(parseSha256Hex('g'.repeat(64))).toBeNull()

    expect(parseGithubAssetDigest(`sha256:${hashB}`)).toBe('b'.repeat(64))
    expect(parseGithubAssetDigest(`SHA256:${hashA}`)).toBe(hashA)
    expect(parseGithubAssetDigest(`md5:${hashA}`)).toBeNull()
    expect(parseGithubAssetDigest(null)).toBeNull()

    // Multi-file SHA256SUMS.txt with BOM, CRLF, *binary marker, and comments
    const sums = `\uFEFF# Release checksums\r\n${hashA}  wdskClient-v2.6.1-source.zip\r\n${hashB} *./dist/wdskClient-Setup-v2.6.1.exe\r\n`
    expect(parseChecksumFile(sums, 'wdskClient-Setup-v2.6.1.exe', 'sums')).toBe('b'.repeat(64))
    // Canonical match handles Setup-2.6.1.exe vs Setup-v2.6.1.exe
    expect(parseChecksumFile(`${hashA}  wdskClient-Setup-2.6.1.exe\n`, 'wdskClient-Setup-v2.6.1.exe', 'sums')).toBe(
      hashA
    )
    // Non-matching filename -> null
    expect(parseChecksumFile(`${hashA}  other-app.exe\n`, 'wdskClient-Setup-v2.6.1.exe', 'sums')).toBeNull()
    // Bare 64-hex allowed only for single `.sha256` file
    expect(parseChecksumFile(`${hashA}\n`, 'wdskClient-Setup-v2.6.1.exe', 'single')).toBe(hashA)
    expect(parseChecksumFile(`${hashA}\n`, 'wdskClient-Setup-v2.6.1.exe', 'sums')).toBeNull()
    // Conflicting duplicate entries for the same file -> fail-closed null
    expect(
      parseChecksumFile(
        `${hashA}  wdskClient-Setup-v2.6.1.exe\n${hashB}  wdskClient-Setup-v2.6.1.exe\n`,
        'wdskClient-Setup-v2.6.1.exe',
        'sums'
      )
    ).toBeNull()

    // selectChecksumAsset priority & size/host guard
    const selected = selectChecksumAsset(
      [
        {
          name: 'SHA256SUMS.txt',
          browser_download_url: 'https://github.com/wdskaa/wdskClient/releases/download/v2.6.1/SHA256SUMS.txt',
          size: 120
        },
        {
          name: 'wdskClient-Setup-v2.6.1.exe.sha256',
          browser_download_url: 'https://github.com/wdskaa/wdskClient/releases/download/v2.6.1/wdskClient-Setup-v2.6.1.exe.sha256',
          size: 100
        }
      ],
      'wdskClient-Setup-v2.6.1.exe'
    )
    expect(selected?.kind).toBe('single')

    // resolveExpectedSha256 reconciliation
    expect(resolveExpectedSha256({ digestSha256: hashA, fileSha256: hashA, hasChecksumAsset: true })).toEqual({
      ok: true,
      sha256: hashA
    })
    expect(resolveExpectedSha256({ digestSha256: hashA, fileSha256: hashB, hasChecksumAsset: true })).toEqual({
      ok: false,
      reason: 'conflict'
    })
    expect(resolveExpectedSha256({ digestSha256: null, fileSha256: null, hasChecksumAsset: false })).toEqual({
      ok: false,
      reason: 'missing'
    })
    expect(resolveExpectedSha256({ digestSha256: hashA, fileSha256: null, hasChecksumAsset: true })).toEqual({
      ok: false,
      reason: 'checksum_file_invalid'
    })
  })
})
