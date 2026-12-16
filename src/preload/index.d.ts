import type { WdskApi } from '../shared/types/ipc'

declare global {
  interface Window {
    wdsk: WdskApi
  }
}

export {}
