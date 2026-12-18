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

  it('has valid v1.10, v1.9, v1.8, and v1.7 release entries ready for display', () => {
    const v110 = CHANGELOG_RELEASES.find((r) => r.version === 'v1.10')
    const v19 = CHANGELOG_RELEASES.find((r) => r.version === 'v1.9')
    const v18 = CHANGELOG_RELEASES.find((r) => r.version === 'v1.8')
    const v17 = CHANGELOG_RELEASES.find((r) => r.version === 'v1.7')
    expect(v110).toBeDefined()
    expect(v19).toBeDefined()
    expect(v18).toBeDefined()
    expect(v17).toBeDefined()
    expect((v110?.added?.length ?? 0) + (v110?.changed?.length ?? 0)).toBeGreaterThan(0)
    expect((v19?.added?.length ?? 0) + (v19?.changed?.length ?? 0)).toBeGreaterThan(0)
    expect((v18?.added?.length ?? 0) + (v18?.changed?.length ?? 0)).toBeGreaterThan(0)
    expect((v17?.added?.length ?? 0) + (v17?.changed?.length ?? 0)).toBeGreaterThan(0)
  })
})
