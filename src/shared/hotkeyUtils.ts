export const HOTKEY_MODIFIER_CODES = new Set([
  'ControlLeft',
  'ControlRight',
  'AltLeft',
  'AltRight',
  'ShiftLeft',
  'ShiftRight',
  'MetaLeft',
  'MetaRight'
])

export interface MinimalKeyboardEvent {
  code: string
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  metaKey: boolean
}

/**
 * Converts a DOM KeyboardEvent (layout-independent via `e.code`, works on Russian keyboard)
 * into a valid Electron globalShortcut Accelerator string, or null if invalid.
 */
export function keyboardEventToAccelerator(e: MinimalKeyboardEvent): string | null {
  if (HOTKEY_MODIFIER_CODES.has(e.code)) return null

  let mainKey: string | null = null
  if (/^Key([A-Z])$/.test(e.code)) {
    mainKey = e.code.slice(3)
  } else if (/^Digit([0-9])$/.test(e.code)) {
    mainKey = e.code.slice(5)
  } else if (/^F([1-9]|1[0-2])$/.test(e.code)) {
    mainKey = e.code
  } else {
    const map: Record<string, string> = {
      Space: 'Space',
      Minus: '-',
      Equal: '=',
      BracketLeft: '[',
      BracketRight: ']',
      Backslash: '\\',
      Semicolon: ';',
      Quote: "'",
      Comma: ',',
      Period: '.',
      Slash: '/',
      Backquote: '`',
      ArrowUp: 'Up',
      ArrowDown: 'Down',
      ArrowLeft: 'Left',
      ArrowRight: 'Right',
      Insert: 'Insert',
      Delete: 'Delete',
      Home: 'Home',
      End: 'End',
      PageUp: 'PageUp',
      PageDown: 'PageDown',
      Tab: 'Tab'
    }
    mainKey = map[e.code] ?? null
  }

  if (!mainKey) return null

  const mods: string[] = []
  if (e.ctrlKey) mods.push('CommandOrControl')
  if (e.altKey) mods.push('Alt')
  if (e.shiftKey) mods.push('Shift')
  if (e.metaKey) mods.push('Super')

  const isFunctionKey = /^F\d+$/.test(mainKey)
  if (mods.length === 0 && !isFunctionKey) {
    return null
  }

  return [...mods, mainKey].join('+')
}

export function formatAcceleratorLabel(accel: string): string {
  if (!accel) return 'Не назначено'
  return accel
    .replace(/CommandOrControl/g, 'Ctrl')
    .replace(/Super/g, 'Win')
    .split('+')
    .join(' + ')
}
