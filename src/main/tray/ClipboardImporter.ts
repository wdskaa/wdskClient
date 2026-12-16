import crypto from 'crypto'
import { clipboard } from 'electron'
import type { AppConfig } from '../../shared/types/config'
import type { ClipboardImportResult, DeepPartial } from '../../shared/types/ipc'
import type { ServerNode } from '../../shared/types/server'
import { fetchSubscription, parseSubscriptionBody } from '../core/SubscriptionParser'
import type { ConfigStore } from '../storage/ConfigStore'

function normalizeSubUrl(u: string): string {
  return u
    .trim()
    .replace(/^happ:\/\/add\//i, '')
    .replace(/\/+$/, '')
    .toLowerCase()
}

function stableStringify(val: unknown, omitKeys?: ReadonlySet<string>): string {
  if (val === null || typeof val !== 'object') return JSON.stringify(val)
  if (Array.isArray(val)) {
    return `[${val.map((item) => stableStringify(item, omitKeys)).join(',')}]`
  }
  const obj = val as Record<string, unknown>
  const keys = Object.keys(obj)
    .filter((k) => !omitKeys?.has(k) && obj[k] !== undefined)
    .sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k], omitKeys)}`).join(',')}}`
}

const VOLATILE_SPEC_KEYS = new Set(['tag'])

function canonicalizeJson(str: string | undefined): string {
  if (!str) return ''
  try {
    return stableStringify(JSON.parse(str))
  } catch {
    return str.trim()
  }
}

function serverFingerprint(s: ServerNode): string {
  let specStr = ''
  try {
    specStr = stableStringify(s.xrayOutbound ?? s.outboundSpec ?? {}, VOLATILE_SPEC_KEYS)
  } catch {
    specStr = s.name
  }
  return `${s.protocol}:${s.address.toLowerCase()}:${s.port}:${specStr}`
}

export interface ClipboardStoreAdapter {
  getConfig(): AppConfig
  getServers(): ServerNode[]
  setServers(servers: ServerNode[]): ServerNode[]
  patchConfig(partial: DeepPartial<AppConfig>): AppConfig
}

export async function importTextIntoStore(
  rawText: string,
  store: ClipboardStoreAdapter,
  subFetcher: typeof fetchSubscription = fetchSubscription
): Promise<ClipboardImportResult> {
  const trimmed = rawText.trim()
  if (!trimmed) {
    return { ok: false, message: 'Буфер обмена пуст', addedCount: 0 }
  }

  const cfg = store.getConfig()
  const existingServers = store.getServers()

  // 1) Subscription URL (https://..., http://..., happ://add/...)
  if (/^(happ:\/\/add\/|https?:\/\/)/i.test(trimmed) && !trimmed.includes('\n')) {
    const cleanTarget = trimmed.replace(/^happ:\/\/add\//i, '')
    try {
      const parsedUrl = new URL(cleanTarget)
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        return { ok: false, message: 'Неподдерживаемый протокол ссылки', addedCount: 0 }
      }
    } catch {
      return { ok: false, message: 'Некорректная ссылка в буфере', addedCount: 0 }
    }

    if (cfg.subscriptions.some((s) => normalizeSubUrl(s.url) === normalizeSubUrl(trimmed))) {
      return {
        ok: false,
        message: 'Подписка уже добавлена',
        addedCount: 0,
        skippedDuplicates: 1
      }
    }

    try {
      const id = `sub-${crypto.randomBytes(4).toString('hex')}`
      const fetched = await subFetcher(trimmed, id, 'Подписка из буфера')

      // Re-read fresh state after async fetch so concurrent changes aren't overwritten
      const freshCfg = store.getConfig()
      if (freshCfg.subscriptions.some((s) => normalizeSubUrl(s.url) === normalizeSubUrl(trimmed))) {
        return {
          ok: false,
          message: 'Подписка уже добавлена',
          addedCount: 0,
          skippedDuplicates: 1
        }
      }
      const freshServers = store.getServers()
      const existingIds = new Set(freshServers.map((s) => s.id))
      const uniqueNew = fetched.servers.filter((s) => !existingIds.has(s.id))
      const nextServers = [...freshServers, ...uniqueNew]
      store.setServers(nextServers)

      const patch: DeepPartial<AppConfig> = {
        subscriptions: [...freshCfg.subscriptions, fetched.meta]
      }
      if (!freshCfg.activeMainServerId && fetched.servers[0]) {
        patch.activeMainServerId = fetched.servers[0].id
      }
      if (!freshCfg.defaultGameServerId) {
        const gameSafe = fetched.servers.find((s) => s.udpGameSafe)
        if (gameSafe) patch.defaultGameServerId = gameSafe.id
      }
      store.patchConfig(patch)

      const skipped = fetched.servers.length - uniqueNew.length
      return {
        ok: true,
        message: `Подписка добавлена (+${uniqueNew.length})`,
        addedCount: uniqueNew.length,
        skippedDuplicates: skipped > 0 ? skipped : undefined
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Ошибка загрузки подписки'
      return { ok: false, message: msg.slice(0, 88), addedCount: 0 }
    }
  }

  // 2) Xray / sing-box JSON config
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const parsedNodes = parseSubscriptionBody(trimmed, 'manual-json')
    if (parsedNodes.length === 0) {
      return { ok: false, message: 'JSON не содержит поддерживаемый сервер', addedCount: 0 }
    }

    const targetCanon = canonicalizeJson(trimmed)
    const hasExactRawJson = existingServers.some(
      (s) => s.rawJson && canonicalizeJson(s.rawJson) === targetCanon
    )
    if (hasExactRawJson) {
      return {
        ok: false,
        message: 'Дубль — этот JSON уже добавлен',
        addedCount: 0,
        skippedDuplicates: parsedNodes.length
      }
    }

    const existingIds = new Set(existingServers.map((s) => s.id))
    const existingFps = new Set(existingServers.map(serverFingerprint))
    const nextServers = [...existingServers]
    let addedCount = 0
    let skippedDuplicates = 0

    for (const n of parsedNodes) {
      const fp = serverFingerprint(n)
      if (existingIds.has(n.id) || existingFps.has(fp)) {
        skippedDuplicates += 1
        continue
      }
      existingIds.add(n.id)
      existingFps.add(fp)
      nextServers.push({ ...n, rawJson: trimmed })
      addedCount += 1
    }

    if (addedCount === 0) {
      return {
        ok: false,
        message: 'Дубль — этот JSON уже добавлен',
        addedCount: 0,
        skippedDuplicates
      }
    }

    store.setServers(nextServers)
    const patch: DeepPartial<AppConfig> = {}
    if (!cfg.activeMainServerId && nextServers[0]) {
      patch.activeMainServerId = nextServers[0].id
    }
    if (!cfg.defaultGameServerId) {
      const gameSafe = nextServers.find((s) => s.udpGameSafe)
      if (gameSafe) patch.defaultGameServerId = gameSafe.id
    }
    if (Object.keys(patch).length > 0) {
      store.patchConfig(patch)
    }
    return {
      ok: true,
      message: `JSON добавлен (+${addedCount})`,
      addedCount,
      skippedDuplicates: skippedDuplicates > 0 ? skippedDuplicates : undefined
    }
  }

  // 3) Direct proxy URI(s) (vless://, hysteria2://, hy2://, trojan://, ss://) or base64 list
  const parsedNodes = parseSubscriptionBody(trimmed, 'clipboard')
  if (parsedNodes.length === 0) {
    return {
      ok: false,
      message: 'В буфере нет ссылки подписки или конфига',
      addedCount: 0
    }
  }

  const existingIds = new Set(existingServers.map((s) => s.id))
  const existingFps = new Set(existingServers.map(serverFingerprint))
  const nextServers = [...existingServers]
  let addedCount = 0
  let skippedDuplicates = 0

  for (const n of parsedNodes) {
    const fp = serverFingerprint(n)
    if (existingIds.has(n.id) || existingFps.has(fp)) {
      skippedDuplicates += 1
      continue
    }
    existingIds.add(n.id)
    existingFps.add(fp)
    nextServers.push(n)
    addedCount += 1
  }

  if (addedCount === 0) {
    return {
      ok: false,
      message: 'Дубль — сервер уже добавлен',
      addedCount: 0,
      skippedDuplicates
    }
  }

  store.setServers(nextServers)
  const patch: DeepPartial<AppConfig> = {}
  if (!cfg.activeMainServerId && nextServers[0]) {
    patch.activeMainServerId = nextServers[0].id
  }
  if (!cfg.defaultGameServerId) {
    const gameSafe = nextServers.find((s) => s.udpGameSafe)
    if (gameSafe) patch.defaultGameServerId = gameSafe.id
  }
  if (Object.keys(patch).length > 0) {
    store.patchConfig(patch)
  }

  return {
    ok: true,
    message:
      skippedDuplicates > 0
        ? `Добавлено: ${addedCount} (дублей: ${skippedDuplicates})`
        : `Добавлено серверов: ${addedCount}`,
    addedCount,
    skippedDuplicates: skippedDuplicates > 0 ? skippedDuplicates : undefined
  }
}

export async function importFromClipboard(store: ConfigStore): Promise<ClipboardImportResult> {
  const text = clipboard.readText() ?? ''
  return importTextIntoStore(text, store)
}
