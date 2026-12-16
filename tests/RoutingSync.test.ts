import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_CONFIG } from '../src/shared/constants'
import { buildZenPacContent, RoutingSyncService } from '../src/main/network/RoutingSyncService'
import { sanitizeThemeForExport } from '../src/main/storage/ThemePresetIO'

function httpGet(url: string): Promise<{ status: number; contentType: string; body: string }> {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => {
          body += chunk
        })
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            contentType: String(res.headers['content-type'] ?? ''),
            body
          })
        })
      })
      .on('error', reject)
  })
}

describe('RoutingSyncService', () => {
  it('writes proxy.pac strictly in UTF-8 WITHOUT BOM with HTTP PROXY first and local DIRECT bypass', () => {
    const tmpPac = path.join(os.tmpdir(), `wdsk-test-${Date.now()}.pac`)
    const svc = new RoutingSyncService()
    const cfg = {
      ...DEFAULT_CONFIG,
      network: { ...DEFAULT_CONFIG.network, pacFilePath: tmpPac },
      domainRules: [
        ...DEFAULT_CONFIG.domainRules,
        {
          id: 'r-2ip',
          pattern: '2ip.ru',
          matchType: 'domain_suffix' as const,
          action: 'vpn' as const,
          enabled: true,
          syncToZapret: false
        },
        {
          id: 'r-kw',
          pattern: 'mykeyword',
          matchType: 'domain_keyword' as const,
          action: 'vpn' as const,
          enabled: true,
          syncToZapret: false
        }
      ]
    }

    try {
      const ok = svc.syncZenPac(cfg, 12080)
      expect(ok).toBe(true)
      const bytes = fs.readFileSync(tmpPac)
      // Must NOT start with UTF-8 BOM (0xEF 0xBB 0xBF)
      expect(bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf).toBe(false)
      const text = bytes.toString('utf8')
      expect(text).toContain('function FindProxyForURL')
      expect(text).toContain('PROXY 127.0.0.1:12080; SOCKS5 127.0.0.1:12080; DIRECT')
      expect(text).toContain('isPlainHostName(h)')
      expect(text).toContain('2ip.ru')
      expect(text).toContain('mykeyword')
    } finally {
      if (fs.existsSync(tmpPac)) fs.unlinkSync(tmpPac)
    }
  })

  it('serves live PAC over 127.0.0.1 HTTP with cache-busting revision bumps for all browsers', async () => {
    const svc = new RoutingSyncService()
    const port = await svc.startPacServer()
    try {
      expect(port).toBeGreaterThan(0)
      const cfg1 = {
        ...DEFAULT_CONFIG,
        network: { ...DEFAULT_CONFIG.network, pacFilePath: '' }
      }
      svc.syncZenPac(cfg1, 12080)
      const url1 = svc.getPacUrl()!
      expect(url1).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/proxy\.pac\?v=\d+$/)

      const res1 = await httpGet(url1)
      expect(res1.status).toBe(200)
      expect(res1.contentType).toContain('application/x-ns-proxy-autoconfig')
      expect(res1.body).not.toContain('"2ip.ru"')

      const cfg2 = {
        ...cfg1,
        domainRules: [
          ...cfg1.domainRules,
          {
            id: 'r-2ip-live',
            pattern: '2ip.ru',
            matchType: 'domain_suffix' as const,
            action: 'vpn' as const,
            enabled: true,
            syncToZapret: false
          }
        ]
      }
      svc.syncZenPac(cfg2, 12080)
      const url2 = svc.getPacUrl()!
      expect(url2).not.toBe(url1)

      const res2 = await httpGet(url2)
      expect(res2.status).toBe(200)
      expect(res2.body).toContain('"2ip.ru"')
    } finally {
      svc.stopPacServer()
    }
  })

  it('keeps default routing rules empty for clean installs', () => {
    expect(DEFAULT_CONFIG.domainRules).toEqual([])
    expect(DEFAULT_CONFIG.appTunRules).toEqual([])
    expect(DEFAULT_CONFIG.subscriptions).toEqual([])
  })

  it('evaluates PAC script correctly for localhost, direct YouTube, and VPN 2ip.ru', () => {
    const cfg = {
      ...DEFAULT_CONFIG,
      domainRules: [
        {
          id: 'r-yt',
          pattern: 'youtube.com',
          matchType: 'domain_suffix' as const,
          action: 'direct_zapret' as const,
          enabled: true,
          syncToZapret: false
        },
        {
          id: 'r-2ip',
          pattern: '2ip.ru',
          matchType: 'domain_suffix' as const,
          action: 'vpn' as const,
          enabled: true,
          syncToZapret: false
        }
      ]
    }
    const pacCode = buildZenPacContent(cfg, 12080)
    const isPlainHostName = (h: string) => !h.includes('.')
    const dnsDomainIs = (h: string, d: string) => h.endsWith(d)
    const fn = new Function('isPlainHostName', 'dnsDomainIs', `${pacCode}; return FindProxyForURL;`)(
      isPlainHostName,
      dnsDomainIs
    ) as (url: string, host: string) => string

    expect(fn('http://127.0.0.1:12080/', '127.0.0.1')).toBe('DIRECT')
    expect(fn('https://www.youtube.com/', 'www.youtube.com')).toBe('DIRECT')
    expect(fn('https://2ip.ru/', '2ip.ru')).toContain('PROXY 127.0.0.1:12080')
    expect(fn('https://sub.2ip.ru/', 'sub.2ip.ru')).toContain('PROXY 127.0.0.1:12080')
    expect(fn('https://example.org/', 'example.org')).toBe('DIRECT')
  })

  it('auto-expands DeviantArt CDN domains (wixmp.com, deviantart.net, sta.sh, wixstatic.com) and respects explicit YouTube VPN override', () => {
    const cfg = {
      ...DEFAULT_CONFIG,
      domainRules: [
        {
          id: 'r-da',
          pattern: 'deviantart.com',
          matchType: 'domain_suffix' as const,
          action: 'vpn' as const,
          enabled: true,
          syncToZapret: false
        },
        {
          id: 'r-yt-vpn',
          pattern: 'youtube.com',
          matchType: 'domain_suffix' as const,
          action: 'vpn' as const,
          enabled: true,
          syncToZapret: false
        }
      ]
    }
    const pacCode = buildZenPacContent(cfg, 12080)
    const isPlainHostName = (h: string) => !h.includes('.')
    const dnsDomainIs = (h: string, d: string) => h.endsWith(d)
    const fn = new Function('isPlainHostName', 'dnsDomainIs', `${pacCode}; return FindProxyForURL;`)(
      isPlainHostName,
      dnsDomainIs
    ) as (url: string, host: string) => string

    expect(fn('https://www.deviantart.com/', 'www.deviantart.com')).toContain('PROXY 127.0.0.1:12080')
    expect(
      fn(
        'https://images-wixmp-ed30a86b8c4ca887773594c2.wixmp.com/f/abc.jpg',
        'images-wixmp-ed30a86b8c4ca887773594c2.wixmp.com'
      )
    ).toContain('PROXY 127.0.0.1:12080')
    expect(fn('https://st.deviantart.net/img.png', 'st.deviantart.net')).toContain('PROXY 127.0.0.1:12080')
    expect(fn('https://sta.sh/0123', 'sta.sh')).toContain('PROXY 127.0.0.1:12080')
    expect(fn('https://static.wixstatic.com/a.js', 'static.wixstatic.com')).toContain('PROXY 127.0.0.1:12080')
    expect(fn('https://www.youtube.com/', 'www.youtube.com')).toContain('PROXY 127.0.0.1:12080')
    expect(fn('https://rr1.googlevideo.com/', 'rr1.googlevideo.com')).toContain('PROXY 127.0.0.1:12080')
  })

  it('strips custom-media widgets and profile themeSnapshot local file paths on theme export', () => {
    const cfg = structuredClone(DEFAULT_CONFIG)
    cfg.layout.profiles[0].tabs.dashboard.widgets.push({
      id: 'w-media-1',
      type: 'custom-media',
      nx: 0.1,
      ny: 0.1,
      nw: 0.25,
      nh: 0.25,
      zIndex: 20,
      hasCustomSize: true,
      props: { mediaPath: 'C:\\Users\\Secret\\pic.png', mediaType: 'image', objectFit: 'cover' }
    })
    const snapTheme = structuredClone(DEFAULT_CONFIG.theme)
    snapTheme.wallpaper.localPath = 'C:\\Users\\Secret\\anime.mp4'
    snapTheme.wallpaper.type = 'video'
    cfg.layout.profiles[0].themeSnapshot = snapTheme
    const exported = sanitizeThemeForExport(cfg)
    expect(exported.layout.profiles[0].themeSnapshot?.wallpaper.localPath).toBeNull()
    expect(exported.layout.profiles[0].themeSnapshot?.wallpaper.type).toBe('none')
    const allWidgets = exported.layout.profiles[0].tabs.dashboard.widgets
    expect(allWidgets.some((w) => w.type === 'custom-media')).toBe(false)
    expect(JSON.stringify(exported)).not.toContain('Secret')
  })
})
