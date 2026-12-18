/**
 * Normalizes a Windows executable / process identifier:
 * - trims whitespace and surrounding quotes
 * - strips any directory prefix (both `\` and `/`)
 * - ensures a `.exe` suffix (preserving original basename casing)
 */
export function normalizeProcessName(raw: string): string {
  const trimmed = raw.trim().replace(/^["']+|["']+$/g, '').trim()
  if (!trimmed) return ''
  const parts = trimmed.split(/[\\/]/).filter(Boolean)
  const base = parts.length > 0 ? parts[parts.length - 1].trim() : ''
  if (!base) return ''
  return /\.exe$/i.test(base) ? base : `${base}.exe`
}

export function processNameKey(raw: string): string {
  return normalizeProcessName(raw).toLowerCase()
}
