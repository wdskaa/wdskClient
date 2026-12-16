import type { LiveConnectionItem } from '../../shared/types/ipc'

interface ClashConnectionRaw {
  id?: string
  upload?: number
  download?: number
  start?: string
  chains?: string[]
  rule?: string
  rulePayload?: string
  metadata?: {
    host?: string
    destinationIP?: string
    destinationPort?: string
    processPath?: string
    process?: string
  }
}

function extractProcessName(meta?: ClashConnectionRaw['metadata']): string {
  const raw = meta?.process || meta?.processPath || ''
  if (!raw) return ''
  const parts = raw.split(/[\\/]/)
  return parts[parts.length - 1] ?? raw
}

export async function fetchLiveConnections(
  clashPort: number,
  clashSecret: string
): Promise<LiveConnectionItem[]> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 2500)
  try {
    const res = await fetch(`http://127.0.0.1:${clashPort}/connections`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${clashSecret}`
      },
      signal: controller.signal
    })
    if (!res.ok) return []
    const json = (await res.json()) as { connections?: ClashConnectionRaw[] }
    const rawList = Array.isArray(json.connections) ? json.connections : []

    const mapped: LiveConnectionItem[] = rawList.map((c, idx) => {
      const host = String(c.metadata?.host ?? '').trim()
      const destIp = String(c.metadata?.destinationIP ?? '').trim()
      const ruleText = c.rulePayload ? `${c.rule ?? ''} (${c.rulePayload})` : String(c.rule ?? '')
      return {
        id: String(c.id ?? `conn-${idx}`),
        host: host || destIp || 'unknown',
        destinationIP: destIp,
        destinationPort: String(c.metadata?.destinationPort ?? ''),
        processName: extractProcessName(c.metadata),
        rule: ruleText.trim(),
        chains: Array.isArray(c.chains) ? c.chains.map(String) : [],
        upload: typeof c.upload === 'number' ? c.upload : 0,
        download: typeof c.download === 'number' ? c.download : 0,
        start: String(c.start ?? '')
      }
    })

    // Sort newest first and cap at 150 entries
    mapped.sort((a, b) => (b.start || '').localeCompare(a.start || ''))
    return mapped.slice(0, 150)
  } catch {
    return []
  } finally {
    clearTimeout(timer)
  }
}
