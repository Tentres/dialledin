// Theme selection, applied to <html> before React renders.
//
// Running at import time rather than in a component matters: the login screen
// mounts before App does, and a theme applied in App's lifecycle would leave
// the sign-in page flashing dark for anyone who chose light.

const KEY = 'pursuit_theme'

export function systemTheme() {
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: light)').matches
    ? 'light'
    : 'dark'
}

export function getTheme() {
  const saved = localStorage.getItem(KEY)
  return saved === 'light' || saved === 'dark' ? saved : systemTheme()
}

export function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme)
  // The installed PWA paints its title bar from this, so it has to track the
  // theme or the chrome stays dark around a light page.
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) meta.setAttribute('content', theme === 'light' ? '#f5f6fb' : '#161826')
}

export function setTheme(theme) {
  localStorage.setItem(KEY, theme)
  applyTheme(theme)
  return theme
}

// Until an explicit choice is stored, follow the OS as it changes.
export function initTheme() {
  applyTheme(getTheme())
  if (typeof matchMedia === 'function') {
    matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
      if (!localStorage.getItem(KEY)) applyTheme(systemTheme())
    })
  }
}
