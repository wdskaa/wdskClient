import React, { Suspense, lazy } from 'react'
import ReactDOM from 'react-dom/client'
import './styles/globals.css'

const isTray = window.location.hash === '#tray'
if (isTray) {
  document.documentElement.classList.add('tray-mode')
}

const MainApp = lazy(() => import('./App').then((m) => ({ default: m.App })))
const TrayApp = lazy(() => import('./tray/TrayPopupApp').then((m) => ({ default: m.TrayPopupApp })))

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Suspense fallback={null}>{isTray ? <TrayApp /> : <MainApp />}</Suspense>
  </React.StrictMode>
)
