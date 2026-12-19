import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: {
    getVersion: () => '2.6.0',
    getPath: () => os.tmpdir(),
    isPackaged: true
  },
  shell: {
    openExternal: vi.fn()
  }
}))

import {
  AppUpdaterService,
  computeFileSha256,
  timingSafeEqualHex,
  type GithubReleaseApiResponse
} from '../src/main/system/AppUpdaterService'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wdsk-updater-test-'))
  tempDirs.push(dir)
  return dir
}

function makeFakePeBuffer(seedByte = 0x41): { buf: Buffer; sha256: string } {
  const buf = Buffer.alloc(1_048_576, seedByte)
  buf[0] = 0x4d // 'M'
  buf[1] = 0x5a // 'Z'
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex')
  return { buf, sha256 }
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

describe('AppUpdaterService SHA-256 verification (fail-closed)', () => {
  it('streams SHA-256 from file and compares via timingSafeEqualHex', async () => {
    const dir = makeTempDir()
    const { buf, sha256 } = makeFakePeBuffer(0x55)
    const filePath = path.join(dir, 'sample.exe')
    fs.writeFileSync(filePath, buf)

    const actual = await computeFileSha256(filePath)
    expect(actual).toBe(sha256)
    expect(timingSafeEqualHex(actual, sha256.toUpperCase())).toBe(true)
    expect(timingSafeEqualHex(actual, '0'.repeat(64))).toBe(false)
    expect(timingSafeEqualHex(actual, 'not-hex')).toBe(false)
  })

  it('succeeds and launches installer when SHA-256 matches both SHA256SUMS.txt and asset.digest', async () => {
    const dir = makeTempDir()
    const { buf, sha256 } = makeFakePeBuffer(0x21)
    const prepareBeforeInstall = vi.fn(async () => undefined)
    const launchInstallerFn = vi.fn(async () => undefined)
    const quitForInstall = vi.fn()

    const release: GithubReleaseApiResponse = {
      tag_name: 'v2.6.1',
      published_at: '2026-12-19T15:00:00Z',
      html_url: 'https://github.com/wdskaa/wdskClient/releases/tag/v2.6.1',
      assets: [
        {
          name: 'wdskClient-Setup-v2.6.1.exe',
          browser_download_url:
            'https://github.com/wdskaa/wdskClient/releases/download/v2.6.1/wdskClient-Setup-v2.6.1.exe',
          size: buf.length,
          digest: `sha256:${sha256}`
        },
        {
          name: 'SHA256SUMS.txt',
          browser_download_url:
            'https://github.com/wdskaa/wdskClient/releases/download/v2.6.1/SHA256SUMS.txt',
          size: 120
        }
      ]
    }

    const updater = new AppUpdaterService({
      currentVersion: '2.6.0',
      tempDir: dir,
      isInstalledCopy: true,
      getProxyPort: () => null,
      emitState: () => undefined,
      prepareBeforeInstall,
      quitForInstall,
      fetchReleaseJsonFn: async () => release,
      downloadAssetFn: async (_url, destPartPath) => {
        fs.writeFileSync(destPartPath, buf)
      },
      fetchChecksumTextFn: async () => `${sha256}  wdskClient-Setup-v2.6.1.exe\n`,
      launchInstallerFn
    })

    const checked = await updater.check(true)
    expect(checked.phase).toBe('available')

    await updater.downloadAndInstall()
    expect(updater.getState().phase).toBe('installing')
    expect(prepareBeforeInstall).toHaveBeenCalledTimes(1)
    expect(launchInstallerFn).toHaveBeenCalledTimes(1)
    expect(quitForInstall).toHaveBeenCalledTimes(1)
  })

  it('aborts, deletes temp installer, and never calls prepareBeforeInstall when SHA-256 mismatches', async () => {
    const dir = makeTempDir()
    const { buf } = makeFakePeBuffer(0x33)
    const wrongSha = 'f'.repeat(64)
    const prepareBeforeInstall = vi.fn(async () => undefined)
    const launchInstallerFn = vi.fn(async () => undefined)
    const quitForInstall = vi.fn()

    const release: GithubReleaseApiResponse = {
      tag_name: 'v2.6.1',
      html_url: 'https://github.com/wdskaa/wdskClient/releases/tag/v2.6.1',
      assets: [
        {
          name: 'wdskClient-Setup-v2.6.1.exe',
          browser_download_url:
            'https://github.com/wdskaa/wdskClient/releases/download/v2.6.1/wdskClient-Setup-v2.6.1.exe',
          size: buf.length,
          digest: `sha256:${wrongSha}`
        }
      ]
    }

    const updater = new AppUpdaterService({
      currentVersion: '2.6.0',
      tempDir: dir,
      isInstalledCopy: true,
      getProxyPort: () => null,
      emitState: () => undefined,
      prepareBeforeInstall,
      quitForInstall,
      fetchReleaseJsonFn: async () => release,
      downloadAssetFn: async (_url, destPartPath) => {
        fs.writeFileSync(destPartPath, buf)
      },
      launchInstallerFn
    })

    await updater.check(true)
    await updater.downloadAndInstall()

    const st = updater.getState()
    expect(st.phase).toBe('error')
    expect(st.error).toContain('SHA-256')
    expect(prepareBeforeInstall).not.toHaveBeenCalled()
    expect(launchInstallerFn).not.toHaveBeenCalled()
    expect(quitForInstall).not.toHaveBeenCalled()
    expect(fs.readdirSync(dir)).toEqual([])
  })

  it('fails closed and deletes temp file when release has neither SHA256SUMS.txt nor asset.digest', async () => {
    const dir = makeTempDir()
    const { buf } = makeFakePeBuffer(0x44)
    const prepareBeforeInstall = vi.fn(async () => undefined)
    const launchInstallerFn = vi.fn(async () => undefined)

    const release: GithubReleaseApiResponse = {
      tag_name: 'v2.6.1',
      html_url: 'https://github.com/wdskaa/wdskClient/releases/tag/v2.6.1',
      assets: [
        {
          name: 'wdskClient-Setup-v2.6.1.exe',
          browser_download_url:
            'https://github.com/wdskaa/wdskClient/releases/download/v2.6.1/wdskClient-Setup-v2.6.1.exe',
          size: buf.length
        }
      ]
    }

    const updater = new AppUpdaterService({
      currentVersion: '2.6.0',
      tempDir: dir,
      isInstalledCopy: true,
      getProxyPort: () => null,
      emitState: () => undefined,
      prepareBeforeInstall,
      quitForInstall: vi.fn(),
      fetchReleaseJsonFn: async () => release,
      downloadAssetFn: async (_url, destPartPath) => {
        fs.writeFileSync(destPartPath, buf)
      },
      launchInstallerFn
    })

    await updater.check(true)
    await updater.downloadAndInstall()

    expect(updater.getState().phase).toBe('error')
    expect(updater.getState().error).toContain('SHA-256')
    expect(prepareBeforeInstall).not.toHaveBeenCalled()
    expect(launchInstallerFn).not.toHaveBeenCalled()
    expect(fs.readdirSync(dir)).toEqual([])
  })

  it('fails closed and deletes temp file when SHA256SUMS.txt conflicts with asset.digest', async () => {
    const dir = makeTempDir()
    const { buf, sha256 } = makeFakePeBuffer(0x77)
    const otherSha = 'e'.repeat(64)
    const prepareBeforeInstall = vi.fn(async () => undefined)
    const launchInstallerFn = vi.fn(async () => undefined)

    const release: GithubReleaseApiResponse = {
      tag_name: 'v2.6.1',
      html_url: 'https://github.com/wdskaa/wdskClient/releases/tag/v2.6.1',
      assets: [
        {
          name: 'wdskClient-Setup-v2.6.1.exe',
          browser_download_url:
            'https://github.com/wdskaa/wdskClient/releases/download/v2.6.1/wdskClient-Setup-v2.6.1.exe',
          size: buf.length,
          digest: `sha256:${sha256}`
        },
        {
          name: 'SHA256SUMS.txt',
          browser_download_url:
            'https://github.com/wdskaa/wdskClient/releases/download/v2.6.1/SHA256SUMS.txt',
          size: 120
        }
      ]
    }

    const updater = new AppUpdaterService({
      currentVersion: '2.6.0',
      tempDir: dir,
      isInstalledCopy: true,
      getProxyPort: () => null,
      emitState: () => undefined,
      prepareBeforeInstall,
      quitForInstall: vi.fn(),
      fetchReleaseJsonFn: async () => release,
      downloadAssetFn: async (_url, destPartPath) => {
        fs.writeFileSync(destPartPath, buf)
      },
      fetchChecksumTextFn: async () => `${otherSha}  wdskClient-Setup-v2.6.1.exe\n`,
      launchInstallerFn
    })

    await updater.check(true)
    await updater.downloadAndInstall()

    expect(updater.getState().phase).toBe('error')
    expect(updater.getState().error).toContain('не совпадают')
    expect(prepareBeforeInstall).not.toHaveBeenCalled()
    expect(launchInstallerFn).not.toHaveBeenCalled()
    expect(fs.readdirSync(dir)).toEqual([])
  })
})
