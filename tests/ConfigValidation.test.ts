import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: {
    getPath: () => os.tmpdir()
  }
}))

import { DEFAULT_CONFIG } from '../src/shared/constants'
import type { DeepPartial } from '../src/shared/types/ipc'
import type { AppConfig } from '../src/shared/types/config'
import {
  appConfigPatchSchema,
  appConfigSchema,
  importedAppConfigSchema,
  sanitizeConfigWithSchema
} from '../src/shared/schemas/configSchema'
import { ConfigStore, deepMerge } from '../src/main/storage/ConfigStore'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wdsk-config-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // ignore
    }
  }
})

describe('deepMerge prototype pollution protection', () => {
  it('ignores __proto__, constructor, and prototype keys at root and nested levels', () => {
    const base = { a: 1, nested: { ok: true } }
    const malicious = JSON.parse(
      '{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted2":true}},"prototype":{"polluted3":true},"nested":{"__proto__":{"nestedPolluted":true},"ok":false}}'
    ) as DeepPartial<typeof base>

    const merged = deepMerge(base, malicious)
    expect(merged.nested.ok).toBe(false)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    expect(({} as Record<string, unknown>).polluted2).toBeUndefined()
    expect(({} as Record<string, unknown>).polluted3).toBeUndefined()
    expect(({} as Record<string, unknown>).nestedPolluted).toBeUndefined()
    expect(Object.prototype.hasOwnProperty.call(merged, '__proto__')).toBe(false)
    expect(Object.prototype.hasOwnProperty.call(merged, 'constructor')).toBe(false)
    expect(Object.prototype.hasOwnProperty.call(merged, 'prototype')).toBe(false)

    // Newly added nested plain object must also strip forbidden keys recursively
    const withNewBranch = deepMerge(
      {} as Record<string, unknown>,
      JSON.parse('{"fresh":{"__proto__":{"deepPolluted":true},"safe":1}}') as Record<string, unknown>
    )
    expect((withNewBranch.fresh as Record<string, unknown>).safe).toBe(1)
    expect(Object.prototype.hasOwnProperty.call(withNewBranch.fresh as object, '__proto__')).toBe(false)
    expect(({} as Record<string, unknown>).deepPolluted).toBeUndefined()
  })
})

describe('appConfigPatchSchema & importedAppConfigSchema', () => {
  it('validates DEFAULT_CONFIG against full appConfigSchema', () => {
    const res = appConfigSchema.safeParse(DEFAULT_CONFIG)
    expect(res.success).toBe(true)
  })

  it('accepts valid partial patches including nested theme, network, gameRules, hotkeys, and serverCustomizations', () => {
    const validPatches = [
      { theme: { ambilight: { enabled: true, manualAccentHex: '#ff55aa' } } },
      { network: { mixedPort: 12090, routingMode: 'hybrid', tunMtu: 1400 } },
      {
        gameRules: [
          { id: 'g-1', processName: 'RocketLeague.exe', displayName: 'Rocket League', enabled: true }
        ]
      },
      {
        serverCustomizations: {
          'srv-1': { customName: 'Германия', accentColor: '#38bdf8', badge: 'FAST' }
        }
      },
      { hotkeys: { bindings: { toggleConnect: '' } } },
      { uiScale: 1.15, gameHud: { corner: 'bottom-left', durationMs: 3500 } }
    ]

    for (const p of validPatches) {
      const res = appConfigPatchSchema.safeParse(p)
      expect(res.success).toBe(true)
    }
  })

  it('rejects invalid types, out-of-range ports/MTU, bad enums, shell-injection serviceName, UNC/NUL paths, and __proto__ record keys', () => {
    const invalidPatches: unknown[] = [
      { network: { mixedPort: 70000 } },
      { network: { mixedPort: 0 } },
      { network: { mixedPort: 12080.5 } },
      { network: { tunMtu: 100 } },
      { network: { routingMode: 'invalid-mode' } },
      { network: { guardMode: 'rootkit' } },
      { network: { singBoxPath: '\\\\evil-server\\share\\sing-box.exe' } },
      { network: { pacFilePath: '//evil-server/share/proxy.pac' } },
      { theme: { wallpaper: { localPath: 'C:\\wall\0.png' } } },
      { zapret: { serviceName: 'zapret & calc.exe' } },
      { zapret: { serviceName: 'zapret;whoami' } },
      { zapret: { activeStrategyFile: '..\\evil.bat' } },
      { uiScale: 5.0 },
      { gameHud: { durationMs: 50 } },
      JSON.parse('{"serverCustomizations":{"__proto__":{"customName":"pwn"}}}')
    ]

    for (const bad of invalidPatches) {
      const res = appConfigPatchSchema.safeParse(bad)
      expect(res.success).toBe(false)
    }
  })

  it('importedAppConfigSchema rejects empty/unrelated objects, bad types, and unsafe zapret.serviceName, while accepting legacy exports', () => {
    expect(importedAppConfigSchema.safeParse({}).success).toBe(false)
    expect(importedAppConfigSchema.safeParse([]).success).toBe(false)
    expect(importedAppConfigSchema.safeParse({ unknownField: 123 }).success).toBe(false)
    expect(importedAppConfigSchema.safeParse({ mode: 12345 }).success).toBe(false)
    expect(importedAppConfigSchema.safeParse({ zapret: { serviceName: 'bad | service' } }).success).toBe(
      false
    )

    const legacyExport = {
      schemaVersion: 1,
      mode: 'core',
      activeMainServerId: 'srv-de-1',
      network: { mixedPort: 12085, routingMode: 'hybrid' },
      theme: {
        connectButton: { shape: 'custom', customSvgPath: 'C:\\nonexistent\\icon.svg' },
        surface: { animations: false }
      },
      layout: {
        layoutVersion: 3,
        activeProfileId: 'default',
        snapToGrid: true,
        gridSize: 16,
        profiles: [
          {
            id: 'default',
            name: 'Стандарт',
            tabs: {
              dashboard: {
                mode: 'freeform',
                widgets: [{ id: 'w1', type: 'connect-button', x: 100, y: 100, w: 200, h: 200 }]
              }
            }
          }
        ]
      },
      subscriptions: [
        {
          id: 'sub-1',
          name: 'Manual',
          url: 'manual://imported',
          updatedAt: 1700000000000,
          autoUpdateHours: 0
        }
      ],
      domainRules: [
        {
          id: 'r-1',
          pattern: 'example.com',
          matchType: 'domain_suffix',
          action: 'vpn',
          enabled: true,
          syncToZapret: false
        }
      ]
    }
    const parsed = importedAppConfigSchema.safeParse(legacyExport)
    expect(parsed.success).toBe(true)
  })
})

describe('ConfigStore soft loading, migrations & importConfig', () => {
  it('migrates legacy config from disk without losing user subscriptions, rules, or active server', () => {
    const dir = makeTempDir()
    const legacyConfig = {
      schemaVersion: 1,
      mode: 'core',
      activeMainServerId: 'srv-keep-me',
      theme: {
        connectButton: { shape: 'custom', customSvgPath: 'C:\\missing\\old-btn.png' },
        surface: { animations: false }
      },
      layout: {
        layoutVersion: 3,
        activeProfileId: 'default',
        snapToGrid: true,
        gridSize: 16,
        profiles: []
      },
      subscriptions: [
        {
          id: 'sub-1',
          name: 'My Sub',
          url: 'https://example.com/sub',
          updatedAt: 1700000000000,
          autoUpdateHours: 12
        }
      ],
      domainRules: [
        {
          id: 'rule-1',
          pattern: 'discord.com',
          matchType: 'domain_suffix',
          action: 'vpn',
          enabled: true,
          syncToZapret: false
        }
      ]
    }
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(legacyConfig), 'utf8')

    const store = new ConfigStore(dir)
    const cfg = store.getConfig()

    expect(cfg.activeMainServerId).toBe('srv-keep-me')
    expect(cfg.subscriptions).toHaveLength(1)
    expect(cfg.domainRules).toHaveLength(1)
    expect(cfg.layout.layoutVersion).toBe(6)
    expect(cfg.theme.connectButton.shape).toBe('circle')
    expect(cfg.theme.animations.enabled).toBe(false)
    expect(cfg.onboardingCompleted).toBe(true)
    expect(cfg.gameHud.enabled).toBe(true)
    expect(cfg.hotkeys.bindings.toggleConnect).toBeTruthy()
    // Broken media path was sanitized
    expect(cfg.theme.connectButton.customImagePath).toBeNull()
  })

  it('softly repairs only corrupted fields on disk while keeping valid user data, and guards non-array servers/history JSON', () => {
    const dir = makeTempDir()
    const partiallyCorrupt = {
      ...structuredClone(DEFAULT_CONFIG),
      activeMainServerId: 'srv-valid',
      network: {
        ...DEFAULT_CONFIG.network,
        mixedPort: 'not-a-port',
        clashApiPort: 19095
      },
      zapret: {
        ...DEFAULT_CONFIG.zapret,
        serviceName: 'zapret & calc.exe'
      },
      domainRules: [
        {
          id: 'good-1',
          pattern: 'chess.com',
          matchType: 'domain_suffix',
          action: 'vpn',
          enabled: true,
          syncToZapret: false
        },
        {
          id: 'bad-2',
          pattern: 12345,
          matchType: 'invalid',
          action: 'vpn',
          enabled: 'yes'
        }
      ]
    }
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(partiallyCorrupt), 'utf8')
    fs.writeFileSync(path.join(dir, 'servers.json'), JSON.stringify({ not: 'an-array' }), 'utf8')
    fs.writeFileSync(path.join(dir, 'speedtest-history.json'), '12345', 'utf8')

    const store = new ConfigStore(dir)
    const cfg = store.getConfig()

    // Corrupted fields fell back to defaults
    expect(cfg.network.mixedPort).toBe(DEFAULT_CONFIG.network.mixedPort)
    expect(cfg.zapret.serviceName).toBe(DEFAULT_CONFIG.zapret.serviceName)
    // Sibling valid fields & valid rules were preserved
    expect(cfg.network.clashApiPort).toBe(19095)
    expect(cfg.activeMainServerId).toBe('srv-valid')
    expect(cfg.domainRules).toHaveLength(1)
    expect(cfg.domainRules[0].pattern).toBe('chess.com')
    // Non-array servers/history safely fell back to []
    expect(store.getServers()).toEqual([])
    expect(store.getSpeedHistory()).toEqual([])
  })

  it('importConfig runs full migrations and broken-media sanitization', () => {
    const dir = makeTempDir()
    const store = new ConfigStore(dir)

    const imported = store.importConfig({
      activeMainServerId: 'srv-imported',
      theme: {
        wallpaper: {
          type: 'image',
          localPath: 'C:\\definitely-missing-path-99999\\wall.png'
        },
        connectButton: {
          shape: 'custom'
        }
      }
    } as DeepPartial<AppConfig>)

    expect(imported.activeMainServerId).toBe('srv-imported')
    expect(imported.theme.connectButton.shape).toBe('circle')
    expect(imported.theme.wallpaper.localPath).toBeNull()
    expect(imported.theme.wallpaper.type).toBe('none')
    expect(imported.layout.layoutVersion).toBe(6)
    store.flushSync()
  })

  it('sanitizeConfigWithSchema reports repaired paths for invalid fields without touching valid siblings', () => {
    const raw = {
      ...structuredClone(DEFAULT_CONFIG),
      uiScale: 99,
      network: { ...DEFAULT_CONFIG.network, tunMtu: 10 }
    }
    const { config, repairedPaths } = sanitizeConfigWithSchema(raw, DEFAULT_CONFIG)
    expect(config.uiScale).toBe(DEFAULT_CONFIG.uiScale)
    expect(config.network.tunMtu).toBe(DEFAULT_CONFIG.network.tunMtu)
    expect(repairedPaths).toContain('uiScale')
    expect(repairedPaths).toContain('network.tunMtu')
  })

  it('does not crash on startup when config.json has network: null or theme.animations: null', () => {
    const dir = makeTempDir()
    fs.writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify({
        schemaVersion: 1,
        activeMainServerId: 'srv-survives',
        network: null,
        theme: { animations: null, surface: { animations: false } }
      }),
      'utf8'
    )

    const store = new ConfigStore(dir)
    const cfg = store.getConfig()
    expect(cfg.activeMainServerId).toBe('srv-survives')
    expect(cfg.network.mixedPort).toBe(DEFAULT_CONFIG.network.mixedPort)
    expect(cfg.theme.animations.enabled).toBe(DEFAULT_CONFIG.theme.animations.enabled)
  })
})
