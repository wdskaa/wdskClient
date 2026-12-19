import type { AppConfig } from '../../shared/types/config'
import type { ServerNode } from '../../shared/types/server'
import { normalizeProcessName, processNameKey } from '../../shared/processUtils'
import { expandWithCompanionDomains } from '../network/RoutingSyncService'

export const MAX_HOT_SWAP_SERVERS = 64

/**
 * Windows DNS lookups originate from svchost.exe (Dnscache), not the app's own PID.
 * Routing known VPN-app service domains through dns-remote prevents poisoned/blocked
 * local DNS results in hybrid Per-App TUN mode without altering browser PAC rules.
 */
const APP_DNS_DOMAINS: Record<string, string[]> = {
  'telegram.exe': ['telegram.org', 't.me', 'cdn-telegram.org', 'telesco.pe', 'tdesktop.com'],
  'ayugram.exe': ['telegram.org', 't.me', 'cdn-telegram.org', 'telesco.pe'],
  'unigram.exe': ['telegram.org', 't.me', 'cdn-telegram.org', 'telesco.pe'],
  'discord.exe': ['discord.com', 'discord.gg', 'discordapp.com', 'discordapp.net', 'discord.media'],
  'discordptb.exe': ['discord.com', 'discord.gg', 'discordapp.com', 'discordapp.net', 'discord.media'],
  'discordcanary.exe': ['discord.com', 'discord.gg', 'discordapp.com', 'discordapp.net', 'discord.media'],
  'spotify.exe': ['spotify.com', 'scdn.co', 'spotifycdn.com'],
  'robloxplayerbeta.exe': ['roblox.com', 'rbxcdn.com']
}

export function serverOutboundTag(serverId: string): string {
  return `node-${serverId}`
}

export interface GeneratedSingBoxInput {
  config: AppConfig
  mainServer: ServerNode | null
  gameServer: ServerNode | null
  allServers?: ServerNode[]
  tunActive: boolean
  enableTunIpv6?: boolean
  tunStackOverride?: 'mixed' | 'system' | 'gvisor'
  tunInterfaceName?: string
  clashSecret: string
  mixedPortOverride?: number
  clashApiPortOverride?: number
  compatSocksPort?: number | null
  compatHttpPort?: number | null
}

export function generateSingBoxConfig(input: GeneratedSingBoxInput): Record<string, unknown> {
  const { config, mainServer, gameServer, allServers, tunActive, clashSecret } = input
  const mixedPort = input.mixedPortOverride ?? config.network.mixedPort
  const clashApiPort = input.clashApiPortOverride ?? config.network.clashApiPort

  const outbounds: Record<string, unknown>[] = []
  let gameOutboundTag = 'proxy-main'

  if (config.mode === 'happ-bridge') {
    outbounds.push({
      type: 'socks',
      tag: 'proxy-main',
      server: '127.0.0.1',
      server_port: config.network.happSocksPort,
      version: '5',
      udp_fragment: true
    })
  } else {
    // Collect unique mountable servers: mainServer & gameServer first, then remaining nodes up to cap
    const mountedNodes: ServerNode[] = []
    const seenIds = new Set<string>()
    const tryAddNode = (srv: ServerNode | null | undefined): void => {
      if (!srv || !srv.id || seenIds.has(srv.id)) return
      if (!srv.outboundSpec || typeof srv.outboundSpec !== 'object') return
      const specType = (srv.outboundSpec as Record<string, unknown>).type
      if (typeof specType !== 'string' || !specType) return
      seenIds.add(srv.id)
      mountedNodes.push(srv)
    }

    tryAddNode(mainServer)
    tryAddNode(gameServer)
    if (Array.isArray(allServers)) {
      for (const srv of allServers) {
        if (mountedNodes.length >= MAX_HOT_SWAP_SERVERS) break
        tryAddNode(srv)
      }
    }

    if (mountedNodes.length > 0) {
      const nodeTags: string[] = []
      for (const srv of mountedNodes) {
        const tag = serverOutboundTag(srv.id)
        nodeTags.push(tag)
        outbounds.push({
          ...srv.outboundSpec,
          tag,
          udp_fragment: true
        })
      }

      const defaultMainTag =
        mainServer && seenIds.has(mainServer.id) ? serverOutboundTag(mainServer.id) : nodeTags[0]
      const defaultGameTag =
        gameServer && seenIds.has(gameServer.id) ? serverOutboundTag(gameServer.id) : defaultMainTag

      outbounds.push({
        type: 'selector',
        tag: 'proxy-main',
        outbounds: nodeTags,
        default: defaultMainTag,
        interrupt_exist_connections: true
      })

      outbounds.push({
        type: 'selector',
        tag: 'proxy-game',
        outbounds: nodeTags,
        default: defaultGameTag,
        interrupt_exist_connections: true
      })

      gameOutboundTag = 'proxy-game'
    } else {
      outbounds.push({
        type: 'direct',
        tag: 'proxy-main',
        udp_fragment: true
      })
    }
  }

  outbounds.push({ type: 'direct', tag: 'direct', udp_fragment: true })

  const routingMode = config.network.routingMode ?? 'hybrid'
  const fullTunMode = tunActive && routingMode === 'tun'

  // Put tun-in FIRST in inbounds so sing-box only opens mixed-in / Clash API AFTER wdsk-tun succeeds
  const inbounds: Record<string, unknown>[] = []
  if (tunActive) {
    inbounds.push({
      type: 'tun',
      tag: 'tun-in',
      interface_name: input.tunInterfaceName || 'wdsk-tun',
      address: input.enableTunIpv6
        ? ['172.19.0.1/30', 'fdfe:dcba:9876::1/126']
        : ['172.19.0.1/30'],
      mtu: config.network.tunMtu,
      auto_route: true,
      strict_route: fullTunMode,
      stack: input.tunStackOverride ?? config.network.tunStack,
      udp_timeout: '5m'
    })
  }

  inbounds.push({
    type: 'mixed',
    tag: 'mixed-in',
    listen: '127.0.0.1',
    listen_port: mixedPort,
    set_system_proxy: false
  })

  // Drop-in compatibility ports (10808 SOCKS5 / 10809 HTTP) when Happ is not running,
  // so Antigravity, Chrome, Claude, and Zen Browser work seamlessly without reconfiguration
  if (input.compatSocksPort) {
    inbounds.push({
      type: 'socks',
      tag: 'compat-socks-in',
      listen: '127.0.0.1',
      listen_port: input.compatSocksPort
    })
  }
  if (input.compatHttpPort) {
    inbounds.push({
      type: 'http',
      tag: 'compat-http-in',
      listen: '127.0.0.1',
      listen_port: input.compatHttpPort,
      set_system_proxy: false
    })
  }

  const vpnSuffixes = expandWithCompanionDomains(
    config.domainRules
      .filter((r) => r.enabled && r.action === 'vpn' && r.matchType === 'domain_suffix')
      .map((r) => r.pattern)
  )
  const vpnExact = config.domainRules
    .filter((r) => r.enabled && r.action === 'vpn' && r.matchType === 'domain')
    .map((r) => r.pattern)
  const vpnKeywords = config.domainRules
    .filter((r) => r.enabled && r.action === 'vpn' && r.matchType === 'domain_keyword')
    .map((r) => r.pattern)

  const directSuffixes = config.domainRules
    .filter(
      (r) =>
        r.enabled &&
        (r.action === 'direct' || r.action === 'direct_zapret') &&
        r.matchType === 'domain_suffix'
    )
    .map((r) => r.pattern)
  const directExact = config.domainRules
    .filter(
      (r) =>
        r.enabled &&
        (r.action === 'direct' || r.action === 'direct_zapret') &&
        r.matchType === 'domain'
    )
    .map((r) => r.pattern)
  const directKeywords = config.domainRules
    .filter(
      (r) =>
        r.enabled &&
        (r.action === 'direct' || r.action === 'direct_zapret') &&
        r.matchType === 'domain_keyword'
    )
    .map((r) => r.pattern)

  const blockSuffixes = config.domainRules
    .filter((r) => r.enabled && r.action === 'block' && r.matchType === 'domain_suffix')
    .map((r) => r.pattern)
  const blockExact = config.domainRules
    .filter((r) => r.enabled && r.action === 'block' && r.matchType === 'domain')
    .map((r) => r.pattern)
  const blockKeywords = config.domainRules
    .filter((r) => r.enabled && r.action === 'block' && r.matchType === 'domain_keyword')
    .map((r) => r.pattern)

  // (routingMode & fullTunMode computed above for tun-in strict_route)

  const expandGameProcess = (name: string): string[] => {
    const norm = normalizeProcessName(name)
    if (!norm) return []
    if (norm.toLowerCase() === 'rocketleague.exe') {
      return [
        'RocketLeague.exe',
        'EOSOverlayRenderer-Win64-Shipping.exe',
        'EpicOnlineServicesUserHelper.exe'
      ]
    }
    return [norm]
  }

  const toWinProcessRegex = (name: string): string => {
    const norm = normalizeProcessName(name)
    const escaped = norm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return `(?i)(?:^|[\\\\/])${escaped}$`
  }

  const uniqueRegexes = (names: string[]): string[] =>
    Array.from(
      new Set(
        names
          .map((n) => normalizeProcessName(n))
          .filter((n) => n.length > 0)
          .map((n) => toWinProcessRegex(n))
      )
    )

  // Выделенные игры (список в блоке «Игровой сервер») -> идут через игровой сервер (proxy-game)
  const gameProcessNames = (config.gameRules ?? [])
    .filter((r) => r.enabled)
    .flatMap((r) => expandGameProcess(r.processName))

  // Обычные приложения (список «Приложения») -> идут через основной выбранный VPN-сервер (proxy-main)
  const appVpnProcessNames = config.appTunRules
    .filter((r) => r.enabled && (r.action ?? 'vpn') === 'vpn')
    .flatMap((r) => expandGameProcess(r.processName))

  const directProcessNames = config.appTunRules
    .filter((r) => r.enabled && r.action === 'direct_zapret')
    .map((r) => r.processName)

  const rules: Record<string, unknown>[] = [
    { action: 'sniff' },
    { protocol: 'dns', action: 'hijack-dns' },
    // Loop prevention ONLY for TUN inbound — NEVER bypass proxy for wdskClient.exe on mixed-in!
    ...(tunActive
      ? [
          {
            inbound: ['tun-in'],
            process_path_regex: uniqueRegexes([
              'Happ.exe',
              'xray.exe',
              'sing-box.exe',
              'winws.exe',
              'wdskClient.exe'
            ]),
            outbound: 'direct'
          }
        ]
      : []),
    // User-configured direct / Zapret apps MUST bypass VPN across ALL inbounds (TUN, System Proxy, Hybrid PAC)
    ...(directProcessNames.length > 0
      ? [
          {
            process_path_regex: uniqueRegexes(directProcessNames),
            outbound: 'direct'
          }
        ]
      : []),
    { ip_is_private: true, outbound: 'direct' }
  ]

  if (blockSuffixes.length > 0) rules.push({ domain_suffix: blockSuffixes, action: 'reject' })
  if (blockExact.length > 0) rules.push({ domain: blockExact, action: 'reject' })
  if (blockKeywords.length > 0) rules.push({ domain_keyword: blockKeywords, action: 'reject' })

  // Explicit per-app & per-game TUN rules MUST sit above domain direct rules so adding an app
  // (e.g. Discord.exe or Telegram.exe) to VPN is never shadowed by a general domain direct/Zapret rule.
  if (tunActive && gameProcessNames.length > 0) {
    rules.push({
      inbound: ['tun-in'],
      process_path_regex: uniqueRegexes(gameProcessNames),
      outbound: gameOutboundTag
    })
  }
  if (tunActive && appVpnProcessNames.length > 0) {
    rules.push({
      inbound: ['tun-in'],
      process_path_regex: uniqueRegexes(appVpnProcessNames),
      outbound: 'proxy-main'
    })
    const hasTelegramApp = appVpnProcessNames.some((n) => /telegram|ayugram|unigram/i.test(n))
    if (hasTelegramApp) {
      // Safety-net CIDR rule for official Telegram DC ranges in case Windows PID lookup misses an initial packet
      rules.push({
        inbound: ['tun-in'],
        ip_cidr: [
          '149.154.160.0/20',
          '91.108.4.0/22',
          '91.108.8.0/22',
          '91.108.12.0/22',
          '91.108.16.0/22',
          '91.108.20.0/22',
          '91.108.56.0/22',
          '95.161.64.0/20',
          '2001:b28:f23d::/48',
          '2001:b28:f23f::/48',
          '2001:67c:4e8::/48'
        ],
        outbound: 'proxy-main'
      })
    }
  }

  if (directSuffixes.length > 0) rules.push({ domain_suffix: directSuffixes, outbound: 'direct' })
  if (directExact.length > 0) rules.push({ domain: directExact, outbound: 'direct' })
  if (directKeywords.length > 0) rules.push({ domain_keyword: directKeywords, outbound: 'direct' })
  if (vpnSuffixes.length > 0) {
    rules.push({ domain_suffix: vpnSuffixes, outbound: 'proxy-main' })
  }
  if (vpnExact.length > 0) {
    rules.push({ domain: vpnExact, outbound: 'proxy-main' })
  }
  if (vpnKeywords.length > 0) {
    rules.push({ domain_keyword: vpnKeywords, outbound: 'proxy-main' })
  }

  // All proxied inbound traffic (Zen PAC, Chrome Policy, System Proxy, Antigravity, Claude, Speedtest) -> proxy-main
  const proxyInboundTags = ['mixed-in']
  if (input.compatSocksPort) proxyInboundTags.push('compat-socks-in')
  if (input.compatHttpPort) proxyInboundTags.push('compat-http-in')
  rules.push({ inbound: proxyInboundTags, outbound: 'proxy-main' })

  // In full TUN mode ("Весь ПК (TUN)"), route all remaining TUN traffic via proxy-main
  if (fullTunMode) {
    rules.push({ inbound: ['tun-in'], outbound: 'proxy-main' })
  }

  const dnsRules: Record<string, unknown>[] = []
  if (directProcessNames.length > 0) {
    dnsRules.push({ process_path_regex: uniqueRegexes(directProcessNames), server: 'dns-local' })
  }
  const allTunRemoteDnsProcesses = Array.from(new Set([...gameProcessNames, ...appVpnProcessNames]))
  if (tunActive && allTunRemoteDnsProcesses.length > 0) {
    dnsRules.push({
      process_path_regex: uniqueRegexes(allTunRemoteDnsProcesses),
      server: 'dns-remote'
    })
  }
  if (directSuffixes.length > 0) dnsRules.push({ domain_suffix: directSuffixes, server: 'dns-local' })
  if (directExact.length > 0) dnsRules.push({ domain: directExact, server: 'dns-local' })
  if (vpnSuffixes.length > 0) dnsRules.push({ domain_suffix: vpnSuffixes, server: 'dns-remote' })
  if (vpnExact.length > 0) dnsRules.push({ domain: vpnExact, server: 'dns-remote' })
  if (vpnKeywords.length > 0) dnsRules.push({ domain_keyword: vpnKeywords, server: 'dns-remote' })
  if (tunActive && appVpnProcessNames.length > 0) {
    const directDomainSet = new Set(
      [...directSuffixes, ...directExact].map((d) => d.trim().toLowerCase().replace(/^\.+/, ''))
    )
    const appDnsDomains = Array.from(
      new Set(
        appVpnProcessNames.flatMap((name) => APP_DNS_DOMAINS[processNameKey(name)] ?? [])
      )
    ).filter((d) => !directDomainSet.has(d))
    if (appDnsDomains.length > 0) {
      dnsRules.push({ domain_suffix: appDnsDomains, server: 'dns-remote' })
    }
  }
  if (fullTunMode) {
    dnsRules.push({ inbound: ['tun-in'], server: 'dns-remote' })
  }

  return {
    log: { level: 'warn', timestamp: true },
    dns: {
      servers: [
        { tag: 'dns-remote', type: 'https', server: '1.1.1.1', detour: 'proxy-main' },
        { tag: 'dns-local', type: 'udp', server: '77.88.8.8' }
      ],
      rules: dnsRules,
      final: 'dns-local',
      strategy: 'ipv4_only'
    },
    inbounds,
    outbounds,
    route: {
      auto_detect_interface: true,
      default_domain_resolver: 'dns-local',
      rules,
      final: 'direct'
    },
    experimental: {
      clash_api: {
        external_controller: `127.0.0.1:${clashApiPort}`,
        secret: clashSecret
      }
    }
  }
}
