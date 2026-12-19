// First, deliberately: it reads the URL hash, and importing the Supabase
// client consumes and clears it. ES module imports evaluate in source order.
import './recovery.js'
import React from 'react'
import { createRoot } from 'react-dom/client'
import '@phosphor-icons/web/regular'
import './nocturne.css'
import './app.css'
import { initTheme } from './theme.js'

// Before first paint, so the login screen honours the choice too.
initTheme()
import Root from './Root.jsx'

createRoot(document.getElementById('root')).render(<Root />)

// Production only: the worker caches assets cache-first, which in dev shadows
// every edit behind a stale module until the cache is manually cleared.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(import.meta.env.BASE_URL + 'sw.js').catch(() => {})
  })
}
