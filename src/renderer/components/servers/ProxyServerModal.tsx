import React, { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { X, Globe, AlertCircle } from 'lucide-react'

type ProxyScheme = 'socks5' | 'socks4' | 'socks4a' | 'http' | 'https'

interface Props {
  onClose: () => void
  onAdd: (uri: string, customName?: string) => Promise<void>
}

const DEFAULT_PORT: Record<ProxyScheme, string> = {
  socks5: '1080',
  socks4: '1080',
  socks4a: '1080',
  http: '8080',
  https: '443'
}

const SCHEMES: Array<{ value: ProxyScheme; label: string }> = [
  { value: 'socks5', label: 'SOCKS5' },
  { value: 'http', label: 'HTTP' },
  { value: 'https', label: 'HTTPS' },
  { value: 'socks4', label: 'SOCKS4' },
  { value: 'socks4a', label: 'SOCKS4a' }
]

function parseQuickInput(raw: string): {
  scheme?: ProxyScheme
  host: string
  port: string
  username: string
  password: string
  name: string
} | null {
  const trimmed = raw.trim()
  if (!trimmed) return null

  const schemeMatch = trimmed.match(/^(socks5|socks4a|socks4|socks|https|http):\/\//i)
  if (schemeMatch) {
    try {
      const normalized = trimmed.replace(/^socks:\/\//i, 'socks5://')
      const url = new URL(normalized)
      const rawScheme = schemeMatch[1].toLowerCase()
      const scheme: ProxyScheme = rawScheme === 'socks' ? 'socks5' : (rawScheme as ProxyScheme)
      const host = url.hostname.replace(/^\[|\]$/g, '')
      const port =
        url.port || (scheme === 'http' ? '80' : scheme === 'https' ? '443' : DEFAULT_PORT[scheme])
      const username = decodeURIComponent(url.username || '')
      const password = decodeURIComponent(url.password || '')
      const name = url.hash ? decodeURIComponent(url.hash.slice(1)).trim() : ''
      if (!host) return null
      return { scheme, host, port, username, password, name }
    } catch {
      return null
    }
  }

  // user:pass@host:port
  const atIdx = trimmed.lastIndexOf('@')
  if (atIdx > 0) {
    const creds = trimmed.slice(0, atIdx)
    const hostPort = trimmed.slice(atIdx + 1)
    const colonCred = creds.indexOf(':')
    const username = colonCred >= 0 ? creds.slice(0, colonCred) : creds
    const password = colonCred >= 0 ? creds.slice(colonCred + 1) : ''
    const hp = splitHostPort(hostPort)
    if (hp) {
      return { host: hp.host, port: hp.port, username, password, name: '' }
    }
  }

  // host:port:user:pass or host:port (non-IPv6 colon-separated)
  if (!trimmed.startsWith('[')) {
    const parts = trimmed.split(':')
    if (parts.length === 2 && /^\d+$/.test(parts[1])) {
      return { host: parts[0], port: parts[1], username: '', password: '', name: '' }
    }
    if (parts.length >= 4 && /^\d+$/.test(parts[1])) {
      return {
        host: parts[0],
        port: parts[1],
        username: parts[2],
        password: parts.slice(3).join(':'),
        name: ''
      }
    }
  } else {
    const hp = splitHostPort(trimmed)
    if (hp) {
      return { host: hp.host, port: hp.port, username: '', password: '', name: '' }
    }
  }

  return null
}

function splitHostPort(input: string): { host: string; port: string } | null {
  if (input.startsWith('[')) {
    const close = input.indexOf(']')
    if (close < 0) return null
    const host = input.slice(1, close)
    const rest = input.slice(close + 1)
    if (!rest.startsWith(':')) return null
    const port = rest.slice(1)
    return /^\d+$/.test(port) ? { host, port } : null
  }
  const idx = input.lastIndexOf(':')
  if (idx <= 0) return null
  const host = input.slice(0, idx)
  const port = input.slice(idx + 1)
  return /^\d+$/.test(port) ? { host, port } : null
}

export const ProxyServerModal: React.FC<Props> = ({ onClose, onAdd }) => {
  const [scheme, setScheme] = useState<ProxyScheme>('socks5')
  const [quickPaste, setQuickPaste] = useState('')
  const [host, setHost] = useState('')
  const [port, setPort] = useState(DEFAULT_PORT.socks5)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleQuickChange = (value: string): void => {
    setQuickPaste(value)
    const parsed = parseQuickInput(value)
    if (!parsed) return
    if (parsed.scheme) setScheme(parsed.scheme)
    setHost(parsed.host)
    setPort(parsed.port)
    setUsername(parsed.username)
    setPassword(parsed.password)
    if (parsed.name) setName(parsed.name)
    if (parsed.password) setQuickPaste('')
    setError(null)
  }

  const handleSchemeChange = (next: ProxyScheme): void => {
    const wasDefault = port === DEFAULT_PORT[scheme] || !port.trim()
    setScheme(next)
    if (wasDefault) setPort(DEFAULT_PORT[next])
  }

  const portNum = Number(port.trim())
  const hostTrimmed = host.trim().replace(/^\[|\]$/g, '')
  const isValid =
    hostTrimmed.length > 0 &&
    hostTrimmed !== '0.0.0.0' &&
    hostTrimmed !== '::' &&
    Number.isInteger(portNum) &&
    portNum >= 1 &&
    portNum <= 65535

  const handleSubmit = async (e?: React.FormEvent): Promise<void> => {
    e?.preventDefault()
    if (!isValid || saving) return
    setSaving(true)
    setError(null)
    try {
      const formattedHost = hostTrimmed.includes(':') ? `[${hostTrimmed}]` : hostTrimmed
      const trimmedUser = username.trim()
      const effectivePass = scheme === 'socks4' || scheme === 'socks4a' ? '' : password
      const auth =
        trimmedUser || effectivePass
          ? effectivePass
            ? `${encodeURIComponent(trimmedUser)}:${encodeURIComponent(effectivePass)}@`
            : `${encodeURIComponent(trimmedUser)}@`
          : ''
      const frag = name.trim() ? `#${encodeURIComponent(name.trim())}` : ''
      const uri = `${scheme}://${auth}${formattedHost}:${portNum}${frag}`
      await onAdd(uri, name.trim() || undefined)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  return createPortal(
    <div
      onMouseDown={(e) => {
        e.stopPropagation()
        if (e.target === e.currentTarget) onClose()
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      className="wdsk-backdrop-fade fixed inset-0 z-[9990] bg-black/55 backdrop-blur-[4px] flex items-center justify-center p-4"
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        onMouseDown={(e) => e.stopPropagation()}
        className="wdsk-surface-overlay wdsk-modal-spring w-full max-w-md rounded-2xl overflow-hidden flex flex-col text-white"
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/10">
          <div className="flex items-center gap-2">
            <Globe className="w-4 h-4 accent-text" />
            <h3 className="text-sm font-bold text-white">Добавить внешний прокси</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-3.5 text-xs">
          <div>
            <label className="block text-[11px] text-slate-400 mb-1.5">Тип прокси</label>
            <div className="grid grid-cols-5 gap-1.5">
              {SCHEMES.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  onClick={() => handleSchemeChange(item.value)}
                  className={`py-1.5 rounded-lg text-[11px] font-semibold border transition cursor-pointer ${
                    scheme === item.value
                      ? 'accent-bg text-slate-950 border-transparent'
                      : 'bg-white/5 hover:bg-white/10 border-white/10 text-slate-300'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              Быстрая вставка (опционально)
            </label>
            <input
              type="text"
              value={quickPaste}
              onChange={(e) => handleQuickChange(e.target.value)}
              placeholder="ip:port:user:pass или socks5://user:pass@host:port"
              className="w-full bg-black/45 border border-white/10 rounded-lg px-3 py-2 text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-white/30"
            />
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div className="col-span-2">
              <label className="block text-[11px] text-slate-400 mb-1">Хост / IP</label>
              <input
                type="text"
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="1.2.3.4 или proxy.example.com"
                className="w-full bg-black/45 border border-white/10 rounded-lg px-3 py-2 text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-white/30"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Порт</label>
              <input
                type="text"
                inputMode="numeric"
                value={port}
                onChange={(e) => setPort(e.target.value.replace(/[^\d]/g, ''))}
                placeholder={DEFAULT_PORT[scheme]}
                className="w-full bg-black/45 border border-white/10 rounded-lg px-3 py-2 text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-white/30"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Логин</label>
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="опционально"
                autoComplete="off"
                className="w-full bg-black/45 border border-white/10 rounded-lg px-3 py-2 text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-white/30"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Пароль</label>
              <input
                type="password"
                value={scheme === 'socks4' || scheme === 'socks4a' ? '' : password}
                disabled={scheme === 'socks4' || scheme === 'socks4a'}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={scheme === 'socks4' || scheme === 'socks4a' ? 'не поддерживается' : 'опционально'}
                autoComplete="new-password"
                className="w-full bg-black/45 border border-white/10 rounded-lg px-3 py-2 text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-white/30 disabled:opacity-40"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Название (опционально)</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={hostTrimmed && port ? `${hostTrimmed}:${port}` : 'Мой прокси'}
              className="w-full bg-black/45 border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-white/30"
            />
          </div>

          {error && (
            <div className="flex items-start gap-2 rounded-lg bg-rose-500/15 border border-rose-500/30 px-3 py-2 text-rose-300">
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-white/10 bg-black/20">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-white/8 hover:bg-white/14 text-slate-200 cursor-pointer"
          >
            Отмена
          </button>
          <button
            type="submit"
            disabled={!isValid || saving}
            className="px-4 py-1.5 rounded-lg text-xs font-semibold text-slate-950 accent-bg cursor-pointer disabled:opacity-40"
          >
            {saving ? 'Добавление...' : 'Добавить прокси'}
          </button>
        </div>
      </form>
    </div>,
    document.body
  )
}
