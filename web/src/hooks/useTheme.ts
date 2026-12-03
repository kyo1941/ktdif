import { useEffect, useState } from 'react';
import type { ThemeChoice } from '../api';
import { loadTheme, saveTheme } from '../lib/storage';

export function useTheme() {
  const [theme, setThemeState] = useState<ThemeChoice>(() => loadTheme());

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'system') delete root.dataset.theme;
    else root.dataset.theme = theme;
  }, [theme]);

  function setTheme(next: ThemeChoice) {
    saveTheme(next);
    setThemeState(next);
  }

  return { theme, setTheme };
}
