import { createContext, useContext } from 'react'

export interface WidgetVisibilityContextValue {
  isHidden: boolean
  effectiveVpnOn: boolean
}

export const WidgetVisibilityContext = createContext<WidgetVisibilityContextValue>({
  isHidden: false,
  effectiveVpnOn: false
})

export function useWidgetVisibility(): WidgetVisibilityContextValue {
  return useContext(WidgetVisibilityContext)
}
