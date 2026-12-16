import { describe, expect, it } from 'vitest'
import { parseZapretBatContent } from '../src/main/system/ZapretBatParser'

describe('ZapretBatParser', () => {
  it('parses general*.bat line continuations, expands vars, and preserves Roblox UDP 49152-65535', () => {
    const sampleBat = `
@echo off
start "zapret: general (ALT11)" /min "%BIN%winws.exe" --wf-tcp=80,443 --wf-udp=443,19294-19344 ^
--filter-tcp=443 --hostlist="%LISTS%list-general.txt" --hostlist="%LISTS%list-general-user.txt" ^
--dpi-desync=fake,multisplit --dpi-desync-fake-tls="%BIN%tls_clienthello_max_ru.bin"
`
    const parsed = parseZapretBatContent(sampleBat, 'C:\\Zapret', '49152-65535')
    expect(parsed).not.toBeNull()
    expect(parsed!.rawCommand).toContain('C:\\Zapret\\lists\\list-general-user.txt')
    expect(parsed!.rawCommand).toContain('C:\\Zapret\\bin\\tls_clienthello_max_ru.bin')
    expect(parsed!.rawCommand).toContain('49152-65535')
    expect(parsed!.args.some((a) => a.includes('--filter-udp=49152-65535'))).toBe(true)
  })
})
