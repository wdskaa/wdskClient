import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync } from 'child_process'
import { describe, expect, it } from 'vitest'
import { DEFAULT_CONFIG, DEFAULT_SINGBOX_PATH } from '../src/shared/constants'
import { generateSingBoxConfig } from '../src/main/core/SingBoxConfigGen'
import type { ServerNode } from '../src/shared/types/server'

const MAIN_HY2: ServerNode = {
  id: 'nl-hy2',
  subscriptionId: 'sub-1',
  name: 'NL Hysteria2',
  protocol: 'hysteria2',
  address: 'nl.example.com',
  port: 443,
  countryCode: 'NL',
  udpGameSafe: false,
  outboundSpec: {
    type: 'hysteria2',
    server: 'nl.example.com',
    server_port: 443,
    password: 'secret',
    tls: { enabled: true, server_name: 'nl.example.com', insecure: false }
  }
}

const GAME_VLESS: ServerNode = {
  id: 'de-vless',
  subscriptionId: 'sub-1',
  name: 'DE VLESS',
  protocol: 'vless',
  address: 'de.example.com',
  port: 443,
  countryCode: 'DE',
  udpGameSafe: true,
  outboundSpec: {
    type: 'vless',
    server: 'de.example.com',
    server_port: 443,
    uuid: '11111111-1111-4111-8111-111111111111',
    tls: { enabled: true, server_name: 'github.com', utls: { enabled: true, fingerprint: 'chrome' } }
  }
}

describe('SingBoxConfigGen', () => {
  it('generates valid dual-outbound sing-box 1.12.12 config with strict WinINet isolation', () => {
    const cfg = generateSingBoxConfig({
      config: { ...DEFAULT_CONFIG, mode: 'core' },
      mainServer: MAIN_HY2,
      gameServer: GAME_VLESS,
      tunActive: true,
      clashSecret: 'test-secret'
    })

    const inbounds = cfg.inbounds as Array<Record<string, unknown>>
    const mixed = inbounds.find((i) => i.tag === 'mixed-in')!
    expect(mixed.set_system_proxy).toBe(false)
    expect(mixed.listen_port).toBe(12080)

    const tun = inbounds.find((i) => i.tag === 'tun-in')!
    expect(inbounds[0].tag).toBe('tun-in')
    expect(tun.interface_name).toBe('wdsk-tun')
    expect(tun.mtu).toBe(1280)
    expect(tun.strict_route).toBe(false)
    expect(tun.address).toEqual(['172.19.0.1/30'])

    const outbounds = cfg.outbounds as Array<Record<string, unknown>>
    expect(outbounds.some((o) => o.tag === 'node-nl-hy2' && o.udp_fragment === true)).toBe(true)
    expect(outbounds.some((o) => o.tag === 'node-de-vless' && o.type === 'vless')).toBe(true)
    const mainSel = outbounds.find((o) => o.tag === 'proxy-main')!
    const gameSel = outbounds.find((o) => o.tag === 'proxy-game')!
    expect(mainSel.type).toBe('selector')
    expect(mainSel.default).toBe('node-nl-hy2')
    expect(mainSel.interrupt_exist_connections).toBe(true)
    expect(gameSel.type).toBe('selector')
    expect(gameSel.default).toBe('node-de-vless')

    // Validate against real sing-box.exe binary if installed on this machine
    if (fs.existsSync(DEFAULT_SINGBOX_PATH)) {
      const tmpFile = path.join(os.tmpdir(), `wdsk-test-core-${Date.now()}.json`)
      fs.writeFileSync(tmpFile, JSON.stringify(cfg, null, 2), 'utf8')
      try {
        execFileSync(DEFAULT_SINGBOX_PATH, ['check', '-c', tmpFile], { windowsHide: true })
      } finally {
        fs.unlinkSync(tmpFile)
      }
    }
  })

  it('generates valid happ-bridge config pointing to 127.0.0.1:10808 without port conflict', () => {
    const cfg = generateSingBoxConfig({
      config: { ...DEFAULT_CONFIG, mode: 'happ-bridge' },
      mainServer: null,
      gameServer: null,
      tunActive: false,
      clashSecret: 'bridge-secret'
    })

    const outbounds = cfg.outbounds as Array<Record<string, unknown>>
    const main = outbounds.find((o) => o.tag === 'proxy-main')!
    expect(main.type).toBe('socks')
    expect(main.server).toBe('127.0.0.1')
    expect(main.server_port).toBe(10808)

    if (fs.existsSync(DEFAULT_SINGBOX_PATH)) {
      const tmpFile = path.join(os.tmpdir(), `wdsk-test-bridge-${Date.now()}.json`)
      fs.writeFileSync(tmpFile, JSON.stringify(cfg, null, 2), 'utf8')
      try {
        execFileSync(DEFAULT_SINGBOX_PATH, ['check', '-c', tmpFile], { windowsHide: true })
      } finally {
        fs.unlinkSync(tmpFile)
      }
    }
  })

  it('supports full TUN mode while bypassing direct_zapret processes (e.g. Discord.exe)', () => {
    const cfg = generateSingBoxConfig({
      config: {
        ...DEFAULT_CONFIG,
        mode: 'core',
        network: { ...DEFAULT_CONFIG.network, routingMode: 'tun', tunEnabled: true },
        appTunRules: [
          ...DEFAULT_CONFIG.appTunRules,
          {
            id: 'app-discord',
            processName: 'Discord.exe',
            displayName: 'Discord',
            action: 'direct_zapret',
            enabled: true,
            preferredServerId: null,
            autoActivateTun: false
          }
        ]
      },
      mainServer: MAIN_HY2,
      gameServer: GAME_VLESS,
      tunActive: true,
      clashSecret: 'tun-secret'
    })

    const route = cfg.route as { rules: Array<Record<string, unknown>> }
    const directBypass = route.rules.find(
      (r) =>
        r.outbound === 'direct' &&
        Array.isArray(r.process_path_regex) &&
        (r.process_path_regex as string[]).some((rx) => rx.includes('Discord\\.exe'))
    )
    expect(directBypass).toBeTruthy()
    const fullTunFallback = route.rules.find(
      (r) => r.outbound === 'proxy-main' && Array.isArray(r.inbound) && r.inbound.includes('tun-in')
    )
    expect(fullTunFallback).toBeTruthy()

    if (fs.existsSync(DEFAULT_SINGBOX_PATH)) {
      const tmpFile = path.join(os.tmpdir(), `wdsk-test-tun-${Date.now()}.json`)
      fs.writeFileSync(tmpFile, JSON.stringify(cfg, null, 2), 'utf8')
      try {
        execFileSync(DEFAULT_SINGBOX_PATH, ['check', '-c', tmpFile], { windowsHide: true })
      } finally {
        fs.unlinkSync(tmpFile)
      }
    }
  })

  it('routes regular VPN apps via proxy-main and dedicated games via proxy-game separately', () => {
    const cfg = generateSingBoxConfig({
      config: {
        ...DEFAULT_CONFIG,
        mode: 'core',
        appTunRules: [
          {
            id: 'app-tg',
            processName: 'Telegram.exe',
            displayName: 'Telegram',
            action: 'vpn',
            enabled: true,
            preferredServerId: null,
            autoActivateTun: true
          }
        ],
        gameRules: [
          {
            id: 'game-rl',
            processName: 'RocketLeague.exe',
            displayName: 'Rocket League',
            enabled: true
          }
        ]
      },
      mainServer: MAIN_HY2,
      gameServer: GAME_VLESS,
      tunActive: true,
      clashSecret: 'split-secret'
    })

    const route = cfg.route as { rules: Array<Record<string, unknown>> }
    const gameRule = route.rules.find(
      (r) =>
        r.outbound === 'proxy-game' &&
        Array.isArray(r.process_path_regex) &&
        (r.process_path_regex as string[]).some((rx) => rx.includes('RocketLeague\\.exe'))
    )
    const appRule = route.rules.find(
      (r) =>
        r.outbound === 'proxy-main' &&
        Array.isArray(r.process_path_regex) &&
        (r.process_path_regex as string[]).some((rx) => rx.includes('Telegram\\.exe'))
    )
    const tgCidrRule = route.rules.find(
      (r) =>
        r.outbound === 'proxy-main' &&
        Array.isArray(r.ip_cidr) &&
        (r.ip_cidr as string[]).includes('149.154.160.0/20')
    )
    expect(gameRule).toBeTruthy()
    expect(appRule).toBeTruthy()
    expect(tgCidrRule).toBeTruthy()

    if (fs.existsSync(DEFAULT_SINGBOX_PATH)) {
      const tmpFile = path.join(os.tmpdir(), `wdsk-test-split-${Date.now()}.json`)
      fs.writeFileSync(tmpFile, JSON.stringify(cfg, null, 2), 'utf8')
      try {
        execFileSync(DEFAULT_SINGBOX_PATH, ['check', '-c', tmpFile], { windowsHide: true })
      } finally {
        fs.unlinkSync(tmpFile)
      }
    }
  })

  it('normalizes missing .exe, puts app VPN rules above direct domain rules, and adds remote DNS for Telegram/Discord', () => {
    const cfg = generateSingBoxConfig({
      config: {
        ...DEFAULT_CONFIG,
        mode: 'core',
        domainRules: [
          {
            id: 'd1',
            pattern: 'discord.com',
            matchType: 'domain_suffix',
            action: 'direct_zapret',
            enabled: true,
            syncToZapret: true
          }
        ],
        appTunRules: [
          {
            id: 'app-tg',
            processName: 'Telegram',
            displayName: 'Telegram',
            action: 'vpn',
            enabled: true,
            preferredServerId: null,
            autoActivateTun: true
          },
          {
            id: 'app-dc',
            processName: 'Discord',
            displayName: 'Discord',
            action: 'vpn',
            enabled: true,
            preferredServerId: null,
            autoActivateTun: true
          }
        ]
      },
      mainServer: MAIN_HY2,
      gameServer: GAME_VLESS,
      tunActive: true,
      clashSecret: 'dns-prio-secret'
    })

    const route = cfg.route as { rules: Array<Record<string, unknown>> }
    const appVpnIdx = route.rules.findIndex(
      (r) =>
        r.outbound === 'proxy-main' &&
        Array.isArray(r.process_path_regex) &&
        (r.process_path_regex as string[]).some((rx) => rx.includes('Telegram\\.exe'))
    )
    const directDomainIdx = route.rules.findIndex(
      (r) =>
        r.outbound === 'direct' &&
        Array.isArray(r.domain_suffix) &&
        (r.domain_suffix as string[]).includes('discord.com')
    )
    expect(appVpnIdx).toBeGreaterThan(-1)
    expect(directDomainIdx).toBeGreaterThan(-1)
    expect(appVpnIdx).toBeLessThan(directDomainIdx)

    const dns = cfg.dns as { rules: Array<Record<string, unknown>> }
    const appDnsRule = dns.rules.find(
      (r) =>
        r.server === 'dns-remote' &&
        Array.isArray(r.domain_suffix) &&
        (r.domain_suffix as string[]).includes('telegram.org')
    )
    expect(appDnsRule).toBeTruthy()
    // Explicit direct domain rule (discord.com) should not be duplicated into dns-remote
    expect(appDnsRule!.domain_suffix as string[]).not.toContain('discord.com')

    if (fs.existsSync(DEFAULT_SINGBOX_PATH)) {
      const tmpFile = path.join(os.tmpdir(), `wdsk-test-prio-${Date.now()}.json`)
      fs.writeFileSync(tmpFile, JSON.stringify(cfg, null, 2), 'utf8')
      try {
        execFileSync(DEFAULT_SINGBOX_PATH, ['check', '-c', tmpFile], { windowsHide: true })
      } finally {
        fs.unlinkSync(tmpFile)
      }
    }
  })

  it('routes direct_zapret apps (e.g. Yandex Music) directly across ALL inbounds including mixed-in even when TUN is off', () => {
    const cfg = generateSingBoxConfig({
      config: {
        ...DEFAULT_CONFIG,
        mode: 'core',
        network: { ...DEFAULT_CONFIG.network, routingMode: 'system-proxy', tunEnabled: false },
        appTunRules: [
          {
            id: 'app-ym',
            processName: 'Яндекс Музыка.exe',
            displayName: 'Яндекс Музыка',
            action: 'direct_zapret',
            enabled: true,
            preferredServerId: null,
            autoActivateTun: false
          }
        ]
      },
      mainServer: MAIN_HY2,
      gameServer: null,
      tunActive: false,
      clashSecret: 'direct-app-secret'
    })

    const route = cfg.route as { rules: Array<Record<string, unknown>> }
    const directAppIdx = route.rules.findIndex(
      (r) =>
        r.outbound === 'direct' &&
        r.inbound === undefined &&
        Array.isArray(r.process_path_regex) &&
        (r.process_path_regex as string[]).some((rx) => rx.includes('Яндекс Музыка\\.exe'))
    )
    const mixedProxyIdx = route.rules.findIndex(
      (r) => r.outbound === 'proxy-main' && Array.isArray(r.inbound) && (r.inbound as string[]).includes('mixed-in')
    )
    expect(directAppIdx).toBeGreaterThan(-1)
    expect(mixedProxyIdx).toBeGreaterThan(-1)
    expect(directAppIdx).toBeLessThan(mixedProxyIdx)

    if (fs.existsSync(DEFAULT_SINGBOX_PATH)) {
      const tmpFile = path.join(os.tmpdir(), `wdsk-test-direct-app-${Date.now()}.json`)
      fs.writeFileSync(tmpFile, JSON.stringify(cfg, null, 2), 'utf8')
      try {
        execFileSync(DEFAULT_SINGBOX_PATH, ['check', '-c', tmpFile], { windowsHide: true })
      } finally {
        fs.unlinkSync(tmpFile)
      }
    }
  })
})
