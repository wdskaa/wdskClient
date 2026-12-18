import { describe, expect, it } from 'vitest'
import {
  compareVersions,
  formatBytesCompact,
  isAllowedReleasePageUrl,
  isAllowedUpdateUrl,
  isNewerVersion,
  parseSemverTuple,
  sanitizeInstallerFilename,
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
})
