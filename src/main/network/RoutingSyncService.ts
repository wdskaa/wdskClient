import fs from 'fs'
import http from 'http'
import type { AddressInfo } from 'net'
import path from 'path'
import type { AppConfig } from '../../shared/types/config'

const COMPANION_DOMAINS: Record<string, string[]> = {
  'aistudio.google.com': [
    'accounts.google.com',
    'ogs.google.com',
    'ai.google.dev',
    'googleapis.com',
    'alkalimakersuite-pa.clients6.google.com',
    'clients6.google.com',
    'generativelanguage.googleapis.com',
    'makersuite.google.com',
    'aisandbox-pa.googleapis.com',
    'proactivebackend-pa.googleapis.com',
    'geller-pa.googleapis.com',
    'apis.google.com',
    'deepmind.google',
    'labs.google'
  ],
  'gemini.google.com': [
    'generativelanguage.googleapis.com',
    'clients6.google.com',
    'proactivebackend-pa.googleapis.com',
    'notebooklm.google.com',
    'bard.google.com',
    'deepmind.google'
  ],
  'chatgpt.com': ['oaistatic.com', 'oaiusercontent.com', 'openai.com', 'auth0.openai.com'],
  'openai.com': ['chatgpt.com', 'oaistatic.com', 'oaiusercontent.com', 'auth0.openai.com'],
  'claude.ai': ['anthropic.com', 'claude.com'],
  'grok.com': ['x.ai', 'x.com'],
  'perplexity.ai': ['pplx.ai'],
  'character.ai': ['characterai.io'],
  'cursor.com': ['cursor.sh', 'cursor-cdn.com'],
  'deviantart.com': ['wixmp.com', 'deviantart.net', 'wixstatic.com', 'sta.sh', 'wix.com'],
  'instagram.com': ['cdninstagram.com', 'fbcdn.net'],
  'facebook.com': ['fbcdn.net', 'fbsbx.com', 'messenger.com', 'fb.com'],
  'x.com': ['twitter.com', 'twimg.com', 't.co'],
  'twitter.com': ['x.com', 'twimg.com', 't.co'],
  'pixiv.net': ['pximg.net', 'fanbox.cc', 'booth.pm'],
  'reddit.com': ['redd.it', 'redditstatic.com', 'redditmedia.com', 'redditinc.com'],
  'pinterest.com': ['pinimg.com'],
  'patreon.com': ['patreonusercontent.com'],
  'discord.com': ['discord.gg', 'discordapp.com', 'discordapp.net', 'discord.media', 'discordcdn.com'],
  'telegram.org': ['web.telegram.org', 't.me', 'telegram.me', 'cdn-telegram.org', 'tdesktop.com', 'telegra.ph', 'telesco.pe', 'tg.dev'],
  'web.telegram.org': ['telegram.org', 't.me', 'telegram.me', 'cdn-telegram.org', 'tdesktop.com', 'telegra.ph', 'telesco.pe', 'tg.dev'],
  't.me': ['telegram.org', 'web.telegram.org', 'telegram.me', 'cdn-telegram.org', 'tdesktop.com', 'telegra.ph', 'telesco.pe', 'tg.dev'],
  'telegram.me': ['telegram.org', 'web.telegram.org', 't.me', 'cdn-telegram.org', 'tdesktop.com', 'telegra.ph', 'telesco.pe', 'tg.dev'],
  'spotify.com': ['scdn.co', 'spotifycdn.com'],
  'twitch.tv': ['ttvnw.net', 'jtvnw.net', 'ext-twitch.tv'],
  'youtube.com': ['googlevideo.com', 'ytimg.com', 'ggpht.com', 'youtu.be', 'youtubei.googleapis.com'],
  'github.com': ['githubusercontent.com', 'githubassets.com', 'github.io', 'githubapp.com'],
  'fandom.com': ['nocookie.net'],
  'imgur.com': ['imgur.io'],
  'vimeo.com': ['vimeocdn.com'],
  'dailymotion.com': ['dmcdn.net'],
  'mangadex.org': ['mangadex.network'],
  'notion.so': ['notion.site', 'notion-static.com'],
  'figma.com': ['figma.net'],
  'canva.com': ['canva-static.com'],
  'linkedin.com': ['licdn.com'],
  'quora.com': ['quoracdn.net'],
  'imdb.com': ['media-imdb.com'],
  'bilibili.com': ['hdslb.com', 'bilivideo.com'],
  'kemono.su': ['kemono.party', 'kemono.cr'],
  'kemono.party': ['kemono.su', 'kemono.cr'],
  'kemono.cr': ['kemono.su', 'kemono.party'],
  'danbooru.donmai.us': ['donmai.us'],
  'rule34.xxx': ['rule34.paheal.net'],
  'pornhub.com': ['phncdn.com', 'pornhub.org'],
  'xvideos.com': ['xvideos-cdn.com'],
  'netflix.com': ['nflxext.com', 'nflximg.net', 'nflximg.com', 'nflxso.net', 'nflxvideo.net'],
  'steampowered.com': ['steamcommunity.com', 'steamstatic.com', 'steamcontent.com', 'steamusercontent.com'],
  'epicgames.com': ['unrealengine.com', 'epicgames.dev'],
  'tiktok.com': [
    'tiktokv.com',
    'tiktokcdn.com',
    'tiktokcdn-eu.com',
    'tiktokcdn-us.com',
    'ttwstatic.com',
    'ibytedtos.com',
    'byteoversea.com',
    'muscdn.com',
    'musical.ly'
  ],
  'speedtest.net': ['ooklaserver.net', 'ookla.com', 'cdnst.net'],
  'soundcloud.com': ['sndcdn.com'],
  'rutracker.org': ['rutracker.net', 'rutracker.nl', 'rutracker.cc', 't-ru.org']
}

const DEFAULT_DIRECT_SUFFIXES = [
  'youtube.com',
  'googlevideo.com',
  'ytimg.com',
  'ggpht.com',
  'googleusercontent.com',
  'gstatic.com',
  'youtubei.googleapis.com',
  'youtu.be'
]

function cleanPattern(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/^\*\./, '')
    .replace(/\.$/, '')
}

export function expandWithCompanionDomains(domains: string[]): string[] {
  const out = new Set<string>()
  for (const raw of domains) {
    const d = cleanPattern(raw)
    if (!d) continue
    out.add(d)
    const normalized = d.replace(/^www\./, '')
    const directExtra = COMPANION_DOMAINS[d] ?? COMPANION_DOMAINS[normalized]
    if (directExtra) {
      for (const e of directExtra) out.add(e)
    }
    // Also match root eTLD+1 when user enters a subdomain (e.g. sub.deviantart.com -> deviantart.com companions)
    const parts = normalized.split('.')
    if (parts.length > 2) {
      const root = parts.slice(-2).join('.')
      const rootExtra = COMPANION_DOMAINS[root]
      if (rootExtra) {
        out.add(root)
        for (const e of rootExtra) out.add(e)
      }
    }
  }
  return Array.from(out)
}

export function buildZenPacContent(config: AppConfig, mixedPort: number): string {
  const directExactSet = new Set<string>()
  const explicitDirectSuffixSet = new Set<string>()
  const directKeywordSet = new Set<string>()

  const vpnExactSet = new Set<string>()
  const vpnSuffixRaw: string[] = []
  const vpnKeywordSet = new Set<string>()

  for (const rule of config.domainRules) {
    if (!rule.enabled) continue
    const pat = cleanPattern(rule.pattern)
    if (!pat) continue

    if (rule.action === 'direct' || rule.action === 'direct_zapret') {
      if (rule.matchType === 'domain') directExactSet.add(pat)
      else if (rule.matchType === 'domain_keyword') directKeywordSet.add(pat)
      else explicitDirectSuffixSet.add(pat)
    } else if (rule.action === 'vpn') {
      if (rule.matchType === 'domain') vpnExactSet.add(pat)
      else if (rule.matchType === 'domain_keyword') vpnKeywordSet.add(pat)
      else vpnSuffixRaw.push(pat)
    }
  }

  const vpnSuffixes = expandWithCompanionDomains(vpnSuffixRaw)
  const vpnSuffixSet = new Set(vpnSuffixes)

  // Keep DEFAULT_DIRECT_SUFFIXES (e.g. YouTube/Zapret bypass) unless the user explicitly added them to VPN!
  const directSuffixSet = new Set<string>(explicitDirectSuffixSet)
  for (const def of DEFAULT_DIRECT_SUFFIXES) {
    if (!vpnSuffixSet.has(def) && !vpnExactSet.has(def)) {
      directSuffixSet.add(def)
    }
  }
  const directExactArr = JSON.stringify(Array.from(directExactSet))
  const directSuffixArr = JSON.stringify(Array.from(directSuffixSet), null, 2)
  const directKeywordArr = JSON.stringify(Array.from(directKeywordSet))

  const vpnExactArr = JSON.stringify(Array.from(vpnExactSet))
  const vpnSuffixArr = JSON.stringify(vpnSuffixes, null, 2)
  const vpnKeywordArr = JSON.stringify(Array.from(vpnKeywordSet))

  // Put HTTP PROXY first for reliable domain-level CONNECT routing in Vivaldi/Chrome/Edge/Firefox/Zen
  // without WinINet SOCKS5 quirks or local DNS leaks, with SOCKS5 fallback on the same sing-box mixed port.
  const proxyChain = `PROXY 127.0.0.1:${mixedPort}; SOCKS5 127.0.0.1:${mixedPort}; DIRECT`

  return `// Auto-generated by wdskClient (UTF-8 without BOM)
function FindProxyForURL(url, host) {
  var h = (host || "").toLowerCase().replace(/\\.$/, "");
  if (!h || isPlainHostName(h) || h === "localhost" || h === "::1" || h === "[::1]" ||
      h.indexOf("127.") === 0 || h.indexOf("10.") === 0 || h.indexOf("192.168.") === 0 ||
      /^172\\.(1[6-9]|2[0-9]|3[0-1])\\./.test(h)) {
    return "DIRECT";
  }

  var directExact = ${directExactArr};
  for (var i = 0; i < directExact.length; i++) {
    if (h === directExact[i]) return "DIRECT";
  }

  var directSuffixes = ${directSuffixArr};
  for (var i = 0; i < directSuffixes.length; i++) {
    var d = directSuffixes[i];
    if (h === d || dnsDomainIs(h, "." + d)) return "DIRECT";
  }

  var directKeywords = ${directKeywordArr};
  for (var i = 0; i < directKeywords.length; i++) {
    if (h.indexOf(directKeywords[i]) !== -1) return "DIRECT";
  }

  var vpnExact = ${vpnExactArr};
  for (var j = 0; j < vpnExact.length; j++) {
    if (h === vpnExact[j]) return "${proxyChain}";
  }

  var vpnSuffixes = ${vpnSuffixArr};
  for (var j = 0; j < vpnSuffixes.length; j++) {
    var v = vpnSuffixes[j];
    if (h === v || dnsDomainIs(h, "." + v)) return "${proxyChain}";
  }

  var vpnKeywords = ${vpnKeywordArr};
  for (var j = 0; j < vpnKeywords.length; j++) {
    if (h.indexOf(vpnKeywords[j]) !== -1) return "${proxyChain}";
  }

  return "DIRECT";
}
`
}

export class RoutingSyncService {
  private pacServer: http.Server | null = null
  private pacPort = 0
  private pacBody = 'function FindProxyForURL(url, host) { return "DIRECT"; }\n'
  private revision = 1

  async startPacServer(): Promise<number> {
    if (this.pacServer && this.pacPort > 0) return this.pacPort

    return new Promise<number>((resolve, reject) => {
      const server = http.createServer((req, res) => {
        const reqPath = (req.url || '').split('?')[0]
        if (reqPath !== '/proxy.pac') {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', Connection: 'close' })
          res.end('Not Found')
          return
        }
        const buf = Buffer.from(this.pacBody, 'utf8')
        res.writeHead(200, {
          'Content-Type': 'application/x-ns-proxy-autoconfig; charset=utf-8',
          'Content-Length': buf.length,
          'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
          Pragma: 'no-cache',
          Connection: 'close'
        })
        if (req.method === 'HEAD') {
          res.end()
        } else {
          res.end(buf)
        }
      })

      server.once('listening', () => {
        const addr = server.address() as AddressInfo | null
        this.pacServer = server
        this.pacPort = addr?.port ?? 0
        server.unref()
        resolve(this.pacPort)
      })

      const tryListen = (port: number): void => {
        server.once('error', (err: NodeJS.ErrnoException) => {
          if (port !== 0 && (err.code === 'EADDRINUSE' || err.code === 'EACCES')) {
            tryListen(0)
            return
          }
          reject(err)
        })
        server.listen(port, '127.0.0.1')
      }

      tryListen(12081)
    })
  }

  stopPacServer(): void {
    if (this.pacServer) {
      try {
        this.pacServer.close()
      } catch {
        // ignore
      }
      this.pacServer = null
      this.pacPort = 0
    }
  }

  getPacUrl(): string | null {
    if (!this.pacPort) return null
    return `http://127.0.0.1:${this.pacPort}/proxy.pac?v=${this.revision}`
  }

  syncZenPac(config: AppConfig, mixedPort: number, forceBump = false): boolean {
    try {
      const content = buildZenPacContent(config, mixedPort)
      if (!content.includes('function FindProxyForURL')) return false

      if (content !== this.pacBody || forceBump) {
        this.pacBody = content
        this.revision += 1
      }

      const pacPath = config.network.pacFilePath
      if (pacPath) {
        const dir = path.dirname(pacPath)
        fs.mkdirSync(dir, { recursive: true })
        const tmp = `${pacPath}.${process.pid}.tmp`
        // Strictly UTF-8 WITHOUT BOM (Firefox/Zen fails if BOM 0xEF 0xBB 0xBF is present)
        fs.writeFileSync(tmp, Buffer.from(content, 'utf8'))
        fs.renameSync(tmp, pacPath)
      }
      return true
    } catch {
      return false
    }
  }

  syncZapretUserList(config: AppConfig): boolean {
    try {
      const listPath = config.zapret.userListPath
      if (!listPath) return false
      const existing = fs.existsSync(listPath)
        ? fs
            .readFileSync(listPath, 'utf8')
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean)
        : []

      const set = new Set(existing)
      for (const r of config.domainRules) {
        if (r.enabled && r.action === 'direct_zapret' && r.syncToZapret) {
          const clean = cleanPattern(r.pattern)
          if (clean) set.add(clean)
        }
      }

      fs.mkdirSync(path.dirname(listPath), { recursive: true })
      const tmp = `${listPath}.${process.pid}.tmp`
      fs.writeFileSync(tmp, Array.from(set).join('\r\n') + '\r\n', 'utf8')
      fs.renameSync(tmp, listPath)
      return true
    } catch {
      return false
    }
  }
}
