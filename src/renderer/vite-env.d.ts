/// <reference types="vite/client" />
import type { WdskApi } from '../shared/types/ipc'

declare global {
  const __APP_VERSION__: string

  interface Window {
    wdsk: WdskApi
  }
}

export {}
