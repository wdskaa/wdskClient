import fs from 'fs'
import os from 'os'
import path from 'path'
import { describe, expect, it } from 'vitest'
import { AppLogger, formatLocalTimestamp, sanitizeLogMessage } from '../src/main/system/AppLogger'

describe('AppLogger', () => {
  it('redacts tokens/secrets/passwords, VPN URIs, bare UUIDs and flattens multiline text', () => {
    const clean = sanitizeLogMessage(
      'Authorization: Bearer super_secret_token_123\npassword=myPass123 uuid: 550e8400-e29b-41d4-a716-446655440000\r\n' +
        'failed vless://11111111-1111-4111-8111-111111111111@vpn.example.com:443?pbk=SECRET_PBK&sid=abcd#DE'
    )
    expect(clean).not.toContain('super_secret_token_123')
    expect(clean).not.toContain('myPass123')
    expect(clean).not.toContain('550e8400-e29b-41d4-a716-446655440000')
    expect(clean).not.toContain('SECRET_PBK')
    expect(clean).not.toContain('vpn.example.com')
    expect(clean).toContain('Bearer [REDACTED]')
    expect(clean).toContain('password=[REDACTED]')
    expect(clean).toContain('vless://[REDACTED]')
    expect(clean).not.toMatch(/[\r\n]/)
  })

  it('formats local timestamps in YYYY-MM-DD HH:mm:ss.SSS format', () => {
    const d = new Date(2026, 11, 18, 22, 5, 9, 42)
    expect(formatLocalTimestamp(d)).toBe('2026-12-18 22:05:09.042')
  })

  it('appends timestamped entries and rotates app.log -> app.prev.log when exceeding maxBytes', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wdsk-logger-'))
    try {
      const logger = new AppLogger(dir, 4096)
      logger.info('app', 'startup version=2.3.0')
      logger.warn('core', 'initial TUN launch failed -> retrying')
      logger.error('watchdog', 'proxy probe failed 3/3')

      const content = fs.readFileSync(logger.getLogPath(), 'utf8')
      expect(content).toContain('[INFO] [app] startup version=2.3.0')
      expect(content).toContain('[WARN] [core] initial TUN launch failed -> retrying')
      expect(content).toContain('[ERROR] [watchdog] proxy probe failed 3/3')

      // Trigger rotation cleanly
      const big = 'x'.repeat(500)
      for (let i = 0; i < 12; i++) {
        logger.info('stress', `${i} ${big}`)
      }
      expect(fs.existsSync(logger.getPrevLogPath())).toBe(true)
      expect(fs.statSync(logger.getLogPath()).size).toBeLessThan(8192)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
