import { describe, expect, it } from 'vitest'
import {
  decodeProfileTitle,
  parseSubscriptionBody,
  parseSubscriptionUserinfo
} from '../src/main/core/SubscriptionParser'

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
})
