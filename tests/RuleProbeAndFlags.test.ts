import { describe, expect, it } from 'vitest'
import { detectCountryCode } from '../src/main/core/SubscriptionParser'
import { normalizeProbeHost, resolveAppProbeTargets } from '../src/main/network/RuleProbeService'

describe('Country flag detection and RuleProbe helpers', () => {
  it('prioritizes server display name over relay hostname and matches NL1 / CZ', () => {
    expect(detectCountryCode('🇳🇱 Нидерланды', 'de-relay.example.com')).toBe('NL')
    expect(detectCountryCode('NL1 Fast', 'de.provider.net')).toBe('NL')
    expect(detectCountryCode('Чехия | TCP', 'cz01.provider.net')).toBe('CZ')
    expect(detectCountryCode('Server 1', 'nl02.example.com')).toBe('NL')
  })

  it('maps Telegram, Discord, Rocket League to real HTTPS endpoints and normalizes probe hosts', () => {
    const tg = resolveAppProbeTargets('telegram.exe')
    expect(tg.some((e) => e.host === 'api.telegram.org' && e.httpPath === '/bot0/getMe')).toBe(true)
    expect(tg.some((e) => e.host === 'zws2.web.telegram.org')).toBe(true)
    expect(tg.every((e) => e.httpPath !== null)).toBe(true)

    const dc = resolveAppProbeTargets('Discord.exe')
    expect(dc[0]?.host).toBe('discord.com')

    expect(normalizeProbeHost('https://*.DeviantArt.com/art/123')).toBe('deviantart.com')
  })
})
