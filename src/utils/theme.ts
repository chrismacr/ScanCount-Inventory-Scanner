const LEGACY_THEME_KEYS = [
  'scancount_theme_mode',
  'scancount_accent_color',
  'scancount_main_bg_v1',
];

/**
 * Enforces the single permanent Vibrant All-Blue theme
 * and removes any legacy theme/accent/background attributes or storage keys.
 */
export function applyUnifiedBlueTheme(): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.setAttribute('data-theme', 'dark');
  root.removeAttribute('data-theme-mode');
  root.removeAttribute('data-accent');

  const metaThemeColor = document.querySelector('meta[name="theme-color"]');
  if (metaThemeColor) {
    metaThemeColor.setAttribute('content', '#235bb4');
  }

  if (typeof window !== 'undefined') {
    try {
      LEGACY_THEME_KEYS.forEach((key) => localStorage.removeItem(key));
    } catch {
      // Ignore storage access errors in restricted contexts
    }
  }
}

export function initThemeListener(): () => void {
  applyUnifiedBlueTheme();
  return () => {};
}
