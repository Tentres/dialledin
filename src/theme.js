// Theme selection, applied to <html> before React renders.
//
// Running at import time rather than in a component matters: the login screen
// mounts before App does, and a theme applied in App's lifecycle would leave
// the sign-in page flashing dark for anyone who chose light.

const KEY = 'dialledin_theme'
const LEGACY_KEY = 'pursuit_theme'

// Carry a choice made under the old name across, once. Without this the
// rebrand silently throws anyone who picked light back to following the OS,
// which looks like a bug rather than a rename.
try {
  const legacy = localStorage.getItem(LEGACY_KEY)
  if (legacy && !localStorage.getItem(KEY)) localStorage.setItem(KEY, legacy)
  if (legacy) localStorage.removeItem(LEGACY_KEY)
} catch {
  // Private browsing with storage blocked: the theme just follows the OS.
}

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
  if (meta) meta.setAttribute('content', theme === 'light' ? '#f8f8f7' : '#0a0a0a')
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
