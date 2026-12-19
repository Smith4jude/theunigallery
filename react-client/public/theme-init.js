// Applies the saved theme before the first paint so dark/light mode does not
// flash on load. Loaded as a render-blocking same-origin script in index.html
// (CSP: script-src 'self'). Keep the storage key and resolution in sync with
// src/lib/theme.js.
try {
  var storedTheme = localStorage.getItem('uni-theme');
  var preference = (storedTheme === 'light' || storedTheme === 'dark' || storedTheme === 'system')
    ? storedTheme
    : 'dark';
  var resolvedTheme = preference === 'system'
    ? (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
    : preference;
  document.documentElement.dataset.theme = resolvedTheme;
  document.documentElement.dataset.themePreference = preference;
} catch {
  document.documentElement.dataset.theme = 'dark';
}
