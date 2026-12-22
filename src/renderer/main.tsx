import React, { Suspense, lazy } from 'react'
import ReactDOM from 'react-dom/client'
import './styles/globals.css'
import { installTauriWdskBridge } from './api/tauriBridge'

installTauriWdskBridge()

const isTray = window.location.hash === '#tray'
const isHud = window.location.hash === '#hud'
if (isTray) {
  document.documentElement.classList.add('tray-mode')
}
if (isHud) {
  document.documentElement.classList.add('hud-mode')
}

const MainApp = lazy(() => import('./App').then((m) => ({ default: m.App })))
const TrayApp = lazy(() => import('./tray/TrayPopupApp').then((m) => ({ default: m.TrayPopupApp })))
const HudApp = lazy(() => import('./hud/GameHudOverlayApp').then((m) => ({ default: m.GameHudOverlayApp })))

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Suspense fallback={null}>{isHud ? <HudApp /> : isTray ? <TrayApp /> : <MainApp />}</Suspense>
  </React.StrictMode>
)
