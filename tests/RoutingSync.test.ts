import fs from 'fs'
import os from 'os'
import path from 'path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_CONFIG } from '../src/shared/constants'
import { RoutingSyncService } from '../src/main/network/RoutingSyncService'

describe('RoutingSyncService', () => {
  it('writes zen-proxy.pac strictly in UTF-8 WITHOUT BOM', () => {
    const tmpPac = path.join(os.tmpdir(), `wdsk-test-${Date.now()}.pac`)
    const svc = new RoutingSyncService()
    const cfg = {
      ...DEFAULT_CONFIG,
      network: { ...DEFAULT_CONFIG.network, pacFilePath: tmpPac }
    }

    try {
      const ok = svc.syncZenPac(cfg, 12080)
      expect(ok).toBe(true)
      const bytes = fs.readFileSync(tmpPac)
      // Must NOT start with UTF-8 BOM (0xEF 0xBB 0xBF)
      expect(bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf).toBe(false)
      const text = bytes.toString('utf8')
      expect(text).toContain('function FindProxyForURL')
      expect(text).toContain('SOCKS5 127.0.0.1:12080')
      expect(text).toContain('speedtest.net')
    } finally {
      if (fs.existsSync(tmpPac)) fs.unlinkSync(tmpPac)
    }
  })
})
