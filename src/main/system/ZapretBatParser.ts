import path from 'path'

export interface ParsedZapretStrategy {
  args: string[]
  rawCommand: string
}

/**
 * Declaratively parses a zapret general*.bat file without executing it.
 * Expands %BIN%, %LISTS%, %GameFilter%, preserves Roblox UDP 49152-65535 and list-general-user.txt.
 */
export function parseZapretBatContent(
  content: string,
  rootDir: string,
  preserveGameFilterPorts = '49152-65535'
): ParsedZapretStrategy | null {
  // Join Windows batch line continuations (^ at end of line)
  const joined = content.replace(/\^\s*\r?\n\s*/g, ' ')
  const lines = joined.split(/\r?\n/)

  const winwsLine = lines.find((l) => /winws\.exe/i.test(l) && !/^\s*rem\b/i.test(l) && !/^\s*::/.test(l))
  if (!winwsLine) return null

  const idx = winwsLine.toLowerCase().indexOf('winws.exe')
  let afterExe = winwsLine.slice(idx + 'winws.exe'.length).trim()
  // Remove leading closing quote if "%BIN%winws.exe" was quoted
  if (afterExe.startsWith('"')) afterExe = afterExe.slice(1).trim()

  const binDir = path.join(rootDir, 'bin') + '\\'
  const listsDir = path.join(rootDir, 'lists') + '\\'

  afterExe = afterExe
    .replace(/%BIN%/gi, binDir)
    .replace(/%LISTS%/gi, listsDir)
    .replace(/%GameFilter%/gi, preserveGameFilterPorts)
    .replace(/%GameFilterTCP%/gi, '12')
    .replace(/%GameFilterUDP%/gi, preserveGameFilterPorts)
    .replace(/%GameFilterStatus%/gi, 'enabled')

  // Ensure --wf-udp includes preserveGameFilterPorts (e.g. 49152-65535 for Roblox)
  if (preserveGameFilterPorts && !afterExe.includes(preserveGameFilterPorts)) {
    afterExe = afterExe.replace(/(--wf-udp[=\s]+)([^\s]+)/i, `$1$2,${preserveGameFilterPorts}`)
    const userExcl = path.join(rootDir, 'lists', 'ipset-exclude-user.txt')
    const baseExcl = path.join(rootDir, 'lists', 'ipset-exclude.txt')
    const fakeUdp = path.join(rootDir, 'bin', 'quic_initial_dbankcloud_ru.bin')
    afterExe += ` --new --filter-udp=${preserveGameFilterPorts} --ipset-exclude="${baseExcl}" --ipset-exclude="${userExcl}" --dpi-desync=fake --dpi-desync-repeats=6 --dpi-desync-any-protocol=1 --dpi-desync-fake-unknown-udp="${fakeUdp}" --dpi-desync-cutoff=n4`
  }

  // Tokenize respecting double quotes
  const args: string[] = []
  const tokenRe = /"([^"]*)"|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = tokenRe.exec(afterExe)) !== null) {
    const tok = m[1] !== undefined ? m[1] : m[2]
    if (tok) args.push(tok)
  }

  if (args.length === 0) return null
  return { args, rawCommand: afterExe }
}
