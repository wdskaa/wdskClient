import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_CONFIG } from '../src/shared/constants'
import type { AppConfig } from '../src/shared/types/config'
import type { ServerNode } from '../src/shared/types/server'
import { importTextIntoStore, type ClipboardStoreAdapter } from '../src/main/tray/ClipboardImporter'

function createMemoryStore(initialServers: ServerNode[] = []): {
  adapter: ClipboardStoreAdapter
  getConfig: () => AppConfig
  getServers: () => ServerNode[]
} {
  let config: AppConfig = structuredClone({ ...DEFAULT_CONFIG, subscriptions: [], activeMainServerId: null })
  let servers: ServerNode[] = [...initialServers]

  const adapter: ClipboardStoreAdapter = {
    getConfig: () => config,
    getServers: () => servers,
    setServers: (next) => {
      servers = [...next]
      return servers
    },
    patchConfig: (partial) => {
      config = { ...config, ...(partial as Partial<AppConfig>) }
      return config
    }
  }

  return { adapter, getConfig: () => config, getServers: () => servers }
}

const SAMPLE_VLESS =
  'vless://33333333-3333-4333-8333-333333333333@de.example.com:443?security=reality&sni=example.com&fp=firefox&pbk=abc123&sid=deadbeef#%F0%9F%87%A9%F0%9F%87%AA%20Germany'

const SAMPLE_XRAY_JSON = JSON.stringify({
  remarks: '🇩🇪 Германия JSON',
  outbounds: [
    {
      tag: 'proxy',
      protocol: 'vless',
      settings: {
        vnext: [
          {
            address: 'de-xhttp.example.com',
            port: 443,
            users: [{ id: '33333333-3333-4333-8333-333333333333', encryption: 'none' }]
          }
        ]
      },
      streamSettings: { network: 'xhttp', security: 'reality' }
    }
  ]
})

describe('ClipboardImporter', () => {
  it('imports a direct VLESS URI and rejects duplicate on second import', async () => {
    const mem = createMemoryStore()

    const first = await importTextIntoStore(SAMPLE_VLESS, mem.adapter)
    expect(first.ok).toBe(true)
    expect(first.addedCount).toBe(1)
    expect(mem.getServers()).toHaveLength(1)
    expect(mem.getConfig().activeMainServerId).toBe(mem.getServers()[0].id)

    const second = await importTextIntoStore(SAMPLE_VLESS, mem.adapter)
    expect(second.ok).toBe(false)
    expect(second.addedCount).toBe(0)
    expect(second.skippedDuplicates).toBe(1)
    expect(mem.getServers()).toHaveLength(1)
  })

  it('imports Xray JSON and rejects canonical duplicate JSON with different formatting', async () => {
    const mem = createMemoryStore()

    const first = await importTextIntoStore(SAMPLE_XRAY_JSON, mem.adapter)
    expect(first.ok).toBe(true)
    expect(first.addedCount).toBe(1)

    const prettySame = JSON.stringify(JSON.parse(SAMPLE_XRAY_JSON), null, 2)
    const second = await importTextIntoStore(prettySame, mem.adapter)
    expect(second.ok).toBe(false)
    expect(second.addedCount).toBe(0)
    expect(mem.getServers()).toHaveLength(1)
  })

  it('imports happ://add/ subscription URL and blocks duplicate normalized URL', async () => {
    const mem = createMemoryStore()
    const fakeFetcher = vi.fn().mockResolvedValue({
      meta: {
        id: 'sub-1',
        name: 'Test Sub',
        url: 'https://sub.example.com/list',
        updatedAt: Date.now(),
        autoUpdateHours: 6
      },
      servers: [
        {
          id: 'srv-1',
          subscriptionId: 'sub-1',
          name: 'DE Node',
          countryCode: 'DE',
          protocol: 'vless',
          address: 'de.example.com',
          port: 443,
          outboundSpec: { type: 'vless', server: 'de.example.com', server_port: 443 },
          udpGameSafe: true
        } satisfies ServerNode
      ]
    })

    const first = await importTextIntoStore(
      'happ://add/https://sub.example.com/list/',
      mem.adapter,
      fakeFetcher
    )
    expect(first.ok).toBe(true)
    expect(first.addedCount).toBe(1)
    expect(fakeFetcher).toHaveBeenCalledTimes(1)

    const dup = await importTextIntoStore(
      'https://sub.example.com/list',
      mem.adapter,
      fakeFetcher
    )
    expect(dup.ok).toBe(false)
    expect(dup.skippedDuplicates).toBe(1)
    expect(fakeFetcher).toHaveBeenCalledTimes(1)
  })

  it('deduplicates VLESS URI with reordered query params and different remark', async () => {
    const mem = createMemoryStore()
    const first = await importTextIntoStore(SAMPLE_VLESS, mem.adapter)
    expect(first.ok).toBe(true)

    const reordered =
      'vless://33333333-3333-4333-8333-333333333333@de.example.com:443?sid=deadbeef&pbk=abc123&fp=firefox&sni=example.com&security=reality#Renamed%20Node'
    const second = await importTextIntoStore(reordered, mem.adapter)
    expect(second.ok).toBe(false)
    expect(second.skippedDuplicates).toBe(1)
    expect(mem.getServers()).toHaveLength(1)
  })

  it('imports all distinct servers from a multi-outbound Xray JSON config', async () => {
    const mem = createMemoryStore()
    const multiJson = JSON.stringify({
      outbounds: [
        {
          tag: 'DE 1',
          protocol: 'vless',
          settings: {
            vnext: [
              {
                address: 'de1.example.com',
                port: 443,
                users: [{ id: '11111111-1111-1111-1111-111111111111', encryption: 'none' }]
              }
            ]
          },
          streamSettings: { network: 'tcp', security: 'reality' }
        },
        {
          tag: 'NL 2',
          protocol: 'vless',
          settings: {
            vnext: [
              {
                address: 'nl2.example.com',
                port: 443,
                users: [{ id: '22222222-2222-2222-2222-222222222222', encryption: 'none' }]
              }
            ]
          },
          streamSettings: { network: 'tcp', security: 'reality' }
        }
      ]
    })

    const res = await importTextIntoStore(multiJson, mem.adapter)
    expect(res.ok).toBe(true)
    expect(res.addedCount).toBe(2)
    expect(mem.getServers()).toHaveLength(2)
  })

  it('rejects empty or unrecognized clipboard text gracefully', async () => {
    const mem = createMemoryStore()
    const empty = await importTextIntoStore('   ', mem.adapter)
    expect(empty.ok).toBe(false)

    const garbage = await importTextIntoStore('просто случайный текст', mem.adapter)
    expect(garbage.ok).toBe(false)
  })
})
