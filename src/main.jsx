import React from 'react'
import { createRoot } from 'react-dom/client'
import '@phosphor-icons/web/regular'
import './nocturne.css'
import './app.css'
import Root from './Root.jsx'

createRoot(document.getElementById('root')).render(<Root />)

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(import.meta.env.BASE_URL + 'sw.js').catch(() => {})
  })
}
