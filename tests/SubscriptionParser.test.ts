import { describe, expect, it } from 'vitest'
import {
  decodeProfileTitle,
  parseSubscriptionBody,
  parseSubscriptionUserinfo,
  reconcileConfigAfterServerRefresh
} from '../src/main/core/SubscriptionParser'
import { DEFAULT_CONFIG } from '../src/shared/constants'
import type { ServerNode } from '../src/shared/types/server'

describe('SubscriptionParser', () => {
  it('parses base64 subscription with VLESS REALITY and Hysteria2', () => {
    const rawLines = [
      'vless://11111111-1111-4111-8111-111111111111@nl.example.com:443?security=reality&encryption=none&flow=xtls-rprx-vision&type=tcp&fp=firefox&sni=github.com&pbk=FakeRealityPublicKeyForUnitTestsOnly0000000&sid=0123456789abcdef#NL%20VLESS',
      'hysteria2://user:pass@nl.example.com:443/?sni=nl.example.com&obfs=salamander&obfs-password=secret#NL%20Hysteria2',
      'vless://00000000-0000-0000-0000-000000000000@0.0.0.0:1?encryption=none#UnsupportedStub',
      'invalid://broken-line'
    ].join('\n')

    // Strip padding to test normalizeBase64
    const b64 = Buffer.from(rawLines, 'utf8').toString('base64').replace(/=+$/, '')
    const nodes = parseSubscriptionBody(b64, 'sub-1')

    expect(nodes).toHaveLength(2)

    const vless = nodes.find((n) => n.protocol === 'vless')!
    expect(vless.name).toBe('NL VLESS')
    expect(vless.countryCode).toBe('NL')
    expect(vless.udpGameSafe).toBe(true)
    expect(vless.outboundSpec.type).toBe('vless')
    expect(vless.outboundSpec.flow).toBe('xtls-rprx-vision')

    const hy2 = nodes.find((n) => n.protocol === 'hysteria2')!
    expect(hy2.name).toBe('NL Hysteria2')
    expect(hy2.udpGameSafe).toBe(false)
    expect(hy2.outboundSpec.type).toBe('hysteria2')
    expect(hy2.outboundSpec.password).toBe('user:pass')
  })

  it('decodes base64 profile-title and parses subscription-userinfo', () => {
    expect(decodeProfileTitle('base64:VGVzdCBWUE4=', 'Fallback')).toBe('Test VPN')
    const info = parseSubscriptionUserinfo('upload=100; download=250; total=1000; expire=1800000000')
    expect(info).toEqual({
      uploadBytes: 100,
      downloadBytes: 250,
      totalBytes: 1000,
      expireTimestamp: 1800000000
    })
  })

  it('parses sing-box JSON outbounds directly', () => {
    const rawJson = JSON.stringify({
      outbounds: [
        {
          type: 'vless',
          tag: 'DE Nuremberg VLESS',
          server: 'de.example.com',
          server_port: 443,
          uuid: '11111111-1111-4111-8111-111111111111'
        },
        { type: 'direct', tag: 'direct' }
      ]
    })
    const nodes = parseSubscriptionBody(rawJson, 'sub-json')
    expect(nodes).toHaveLength(1)
    expect(nodes[0].countryCode).toBe('DE')
    expect(nodes[0].udpGameSafe).toBe(true)
  })

  it('parses Xray JSON (VLESS + XHTTP + REALITY) with remarks and country detection', () => {
    const xrayJson = JSON.stringify({
      remarks: '🇩🇪 Германия',
      outbounds: [
        {
          protocol: 'vless',
          tag: 'proxy',
          settings: {
            vnext: [
              {
                address: 'de-xhttp.example.com',
                port: 443,
                users: [{ encryption: 'none', flow: '', id: '22222222-2222-4222-8222-222222222222' }]
              }
            ]
          },
          streamSettings: {
            network: 'xhttp',
            security: 'reality',
            realitySettings: {
              fingerprint: 'firefox',
              publicKey: 'FakeRealityPublicKeyForUnitTestsOnly1111111',
              serverName: 'de-xhttp.example.com',
              shortId: 'fedcba9876543210'
            }
          }
        },
        { protocol: 'freedom', tag: 'direct' }
      ]
    })

    const nodes = parseSubscriptionBody(xrayJson, 'sub-xray')
    expect(nodes).toHaveLength(1)
    expect(nodes[0].name).toBe('🇩🇪 Германия')
    expect(nodes[0].protocol).toBe('xray-json')
    expect(nodes[0].countryCode).toBe('DE')
    expect(nodes[0].udpGameSafe).toBe(true)
    expect(nodes[0].xrayOutbound).toBeDefined()
  })

  it('remaps group membership, customizations, and active server IDs when URI hashes change on refresh', () => {
    const oldNl: ServerNode = {
      id: 'old-nl-hash',
      subscriptionId: 'sub-1',
      name: 'NL Fast',
      protocol: 'vless',
      address: 'nl.example.com',
      port: 443,
      countryCode: 'NL',
      udpGameSafe: true,
      outboundSpec: { type: 'vless' }
    }
    const newNl: ServerNode = { ...oldNl, id: 'new-nl-hash' }
    const addedDe: ServerNode = {
      id: 'new-de-hash',
      subscriptionId: 'sub-1',
      name: 'DE New',
      protocol: 'vless',
      address: 'de.example.com',
      port: 443,
      countryCode: 'DE',
      udpGameSafe: true,
      outboundSpec: { type: 'vless' }
    }

    const cfg = {
      ...DEFAULT_CONFIG,
      activeMainServerId: 'old-nl-hash',
      defaultGameServerId: 'old-nl-hash',
      serverCustomizations: { 'old-nl-hash': { customName: 'My NL' } },
      serverGroups: [
        {
          id: 'g1',
          name: 'Games',
          color: '#22d3ee',
          icon: 'gamepad' as const,
          collapsed: false,
          serverIds: ['old-nl-hash', 'dead-removed-id'],
          order: 0
        }
      ]
    }

    const res = reconcileConfigAfterServerRefresh(cfg, [oldNl], [newNl, addedDe], new Set(['sub-1']))
    expect(res.activeMainServerId).toBe('new-nl-hash')
    expect(res.defaultGameServerId).toBe('new-nl-hash')
    expect(res.serverGroups[0]?.serverIds).toEqual(['new-nl-hash'])
    expect(res.serverCustomizations['new-nl-hash']).toEqual({ customName: 'My NL' })
    expect(res.serverCustomizations['old-nl-hash']).toBeUndefined()
  })
})
