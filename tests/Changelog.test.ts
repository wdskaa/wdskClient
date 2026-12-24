import { describe, expect, it } from 'vitest'
import {
  CHANGELOG_RELEASES,
  formatDisplayVersion,
  shouldShowWhatsNew
} from '../src/shared/changelog'

describe('Changelog & display version helpers', () => {
  it('formats SemVer versions into short vX.Y tags cleanly', () => {
    expect(formatDisplayVersion('1.7.0')).toBe('v1.7')
    expect(formatDisplayVersion('1.7.1')).toBe('v1.7.1')
    expect(formatDisplayVersion('v2.0.0')).toBe('v2.0')
    expect(formatDisplayVersion('1.7.0-rc.1')).toBe('v1.7-rc.1')
    expect(formatDisplayVersion('v1.6')).toBe('v1.6')
    expect(formatDisplayVersion('  ')).toBe('v1.0')
  })

  it('gates WhatsNewModal strictly on ready, visibility, onboarding, and unseen version', () => {
    const base = {
      currentVersion: '1.7.0',
      lastSeenVersion: 'v1.6',
      onboardingCompleted: true,
      onboardingOpen: false,
      windowHidden: false,
      ready: true,
      hasChangelogForCurrent: true
    }

    expect(shouldShowWhatsNew(base)).toBe(true)
    expect(shouldShowWhatsNew({ ...base, lastSeenVersion: null })).toBe(true)
    expect(shouldShowWhatsNew({ ...base, lastSeenVersion: undefined })).toBe(true)

    // Blocked when not ready, hidden in tray (--minimized), or during fresh onboarding
    expect(shouldShowWhatsNew({ ...base, ready: false })).toBe(false)
    expect(shouldShowWhatsNew({ ...base, windowHidden: true })).toBe(false)
    expect(shouldShowWhatsNew({ ...base, onboardingCompleted: false })).toBe(false)
    expect(shouldShowWhatsNew({ ...base, onboardingOpen: true })).toBe(false)
    expect(shouldShowWhatsNew({ ...base, hasChangelogForCurrent: false })).toBe(false)

    // Blocked when current version was already seen (regardless of '1.7.0' vs 'v1.7' formatting)
    expect(shouldShowWhatsNew({ ...base, lastSeenVersion: 'v1.7' })).toBe(false)
    expect(shouldShowWhatsNew({ ...base, lastSeenVersion: '1.7.0' })).toBe(false)
  })

  it('keeps complete unique release history from v3.3.2 back to v1.0', () => {
    const versions = CHANGELOG_RELEASES.map((r) => r.version)
    expect(new Set(versions).size).toBe(versions.length)
    expect(versions[0]).toBe('v3.3.2')
    expect(versions[versions.length - 1]).toBe('v1.0')
    for (const rel of CHANGELOG_RELEASES) {
      const count = (rel.added?.length ?? 0) + (rel.changed?.length ?? 0) + (rel.fixed?.length ?? 0)
      expect(count).toBeGreaterThan(0)
    }
  })
})
