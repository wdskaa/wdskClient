import fs from 'fs'
import path from 'path'

export type LogLevel = 'INFO' | 'WARN' | 'ERROR'

const DEFAULT_MAX_BYTES = 512 * 1024 // 512 KB (~4 000–6 000 lines), max 2 files (~1 MB total)

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function pad3(n: number): string {
  return String(n).padStart(3, '0')
}

export function formatLocalTimestamp(date = new Date()): string {
  return (
    `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ` +
    `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}.${pad3(date.getMilliseconds())}`
  )
}

export function sanitizeLogMessage(raw: string): string {
  return raw
    .replace(/\r\n|\r|\n/g, ' | ')
    .replace(/\b(vless|vmess|trojan|ss|ssr|hy2|hysteria2):\/\/[^\s"'<>]+/gi, '$1://[REDACTED]')
    .replace(/\b(https?:\/\/)([^:@/\s]+):([^@/\s]+)@/gi, '$1[REDACTED]:[REDACTED]@')
    .replace(/Bearer\s+[A-Za-z0-9._+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(
      /((?:password|passwd|secret|token|uuid|auth|key|pbk|sid)\s*[:=]\s*["']?)([^"'\s,&}]+)/gi,
      '$1[REDACTED]'
    )
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[UUID]')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, 1200)
}

export class AppLogger {
  private readonly logPath: string
  private readonly prevLogPath: string
  private readonly maxBytes: number

  constructor(dataDir: string, maxBytes = DEFAULT_MAX_BYTES) {
    this.logPath = path.join(dataDir, 'app.log')
    this.prevLogPath = path.join(dataDir, 'app.prev.log')
    this.maxBytes = Math.max(4096, maxBytes)
  }

  getLogPath(): string {
    return this.logPath
  }

  getPrevLogPath(): string {
    return this.prevLogPath
  }

  info(scope: string, message: string): void {
    this.write('INFO', scope, message)
  }

  warn(scope: string, message: string): void {
    this.write('WARN', scope, message)
  }

  error(scope: string, message: string): void {
    this.write('ERROR', scope, message)
  }

  ensureLogFile(): string {
    try {
      fs.mkdirSync(path.dirname(this.logPath), { recursive: true })
      if (!fs.existsSync(this.logPath)) {
        fs.writeFileSync(this.logPath, '', 'utf8')
      }
    } catch {
      // ignore
    }
    return this.logPath
  }

  private rotateIfNeeded(): boolean {
    try {
      if (!fs.existsSync(this.logPath)) return true
      const stat = fs.statSync(this.logPath)
      if (stat.size < this.maxBytes) return true
      try {
        if (fs.existsSync(this.prevLogPath)) {
          fs.unlinkSync(this.prevLogPath)
        }
      } catch {
        // ignore locked prev log
      }
      try {
        fs.renameSync(this.logPath, this.prevLogPath)
        return true
      } catch {
        // Windows EPERM/EBUSY fallback when app.log is held open by a viewer/AV
        try {
          fs.copyFileSync(this.logPath, this.prevLogPath)
        } catch {
          // ignore if prevLogPath is also locked
        }
        try {
          fs.truncateSync(this.logPath, 0)
          return true
        } catch {
          // Prevent unbounded disk growth if file cannot be renamed or truncated
          return stat.size < this.maxBytes * 2
        }
      }
    } catch {
      return true
    }
  }

  private write(level: LogLevel, scope: string, message: string): void {
    const clean = sanitizeLogMessage(message)
    if (!clean) return
    try {
      fs.mkdirSync(path.dirname(this.logPath), { recursive: true })
      if (!this.rotateIfNeeded()) return
      const line = `[${formatLocalTimestamp()}] [${level}] [${scope}] ${clean}\n`
      fs.appendFileSync(this.logPath, line, 'utf8')
    } catch {
      // Never throw from logger
    }
  }
}
