'use client';

import { useEffect, useState } from 'react';

const THEMES = ['system', 'light', 'dark'] as const;
type Theme = (typeof THEMES)[number];
export const THEME_STORAGE_KEY = 'openjim.theme';

/** Light, dark, or whatever the device uses. Kept on this device only. */
export function useTheme(): [Theme, (theme: Theme) => void] {
  const [theme, setTheme] = useState<Theme>('system');
  useEffect(() => {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === 'light' || stored === 'dark') setTheme(stored);
  }, []);
  return [
    theme,
    (next) => {
      setTheme(next);
      if (next === 'system') {
        window.localStorage.removeItem(THEME_STORAGE_KEY);
        delete document.documentElement.dataset.theme;
      } else {
        window.localStorage.setItem(THEME_STORAGE_KEY, next);
        document.documentElement.dataset.theme = next;
      }
    },
  ];
}
export { THEMES, type Theme };
