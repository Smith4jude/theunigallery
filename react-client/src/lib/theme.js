// Theme preference: 'dark' | 'light' | 'system'.
// The <html data-theme> attribute always holds the *resolved* theme
// ('dark' | 'light') that CSS keys off. Kept in sync with the inline
// bootstrap script in index.html (same storage key and resolution).
export const THEME_STORAGE_KEY = 'uni-theme'
export const THEME_PREFERENCES = ['dark', 'light', 'system']

function isThemePreference(value) {
  return THEME_PREFERENCES.includes(value)
}

export function getStoredThemePreference() {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY)
    return isThemePreference(stored) ? stored : 'dark'
  } catch {
    return 'dark'
  }
}

export function resolveTheme(preference) {
  if (preference === 'system') {
    return window.matchMedia('(prefers-color-scheme: light)').matches
      ? 'light'
      : 'dark'
  }
  return preference === 'light' ? 'light' : 'dark'
}

export function applyThemePreference(preference, { persist = true } = {}) {
  const safePreference = isThemePreference(preference) ? preference : 'dark'
  const resolved = resolveTheme(safePreference)
  const root = document.documentElement
  root.dataset.theme = resolved
  root.dataset.themePreference = safePreference
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', resolved === 'light' ? '#ffffff' : '#111111')
  if (persist) {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, safePreference)
    } catch {
      // Storage can be unavailable (private mode); the theme still applies
      // for this session.
    }
  }
  return resolved
}

export function initTheme() {
  applyThemePreference(getStoredThemePreference(), { persist: false })
  const query = window.matchMedia('(prefers-color-scheme: light)')
  const handleChange = () => {
    if (getStoredThemePreference() === 'system') {
      applyThemePreference('system', { persist: false })
    }
  }
  query.addEventListener?.('change', handleChange)
  return () => query.removeEventListener?.('change', handleChange)
}
