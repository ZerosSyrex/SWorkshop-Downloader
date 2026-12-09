import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import vermilionAlleyBg from '../assets/theme-vermilion-alley.jpg';

export type AppTheme = 'obsidian' | 'vermilion_alley';

const THEME_STORAGE_KEY = 'sworkshop-theme';

function readInitialTheme(): AppTheme {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'obsidian' || saved === 'vermilion_alley') {
      return saved;
    }
  } catch {
    // Ignore storage access errors
  }
  return 'obsidian';
}

function applyThemeToDocument(theme: AppTheme): void {
  const root = document.documentElement;
  root.dataset.theme = theme;
  if (theme === 'vermilion_alley') {
    root.style.setProperty('--theme-wallpaper', `url("${vermilionAlleyBg}")`);
  } else {
    root.style.removeProperty('--theme-wallpaper');
  }
}

interface ThemeContextValue {
  theme: AppTheme;
  setTheme: (next: AppTheme) => void;
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<AppTheme>(() => {
    const initial = readInitialTheme();
    applyThemeToDocument(initial);
    return initial;
  });

  useEffect(() => {
    applyThemeToDocument(theme);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage errors
    }
  }, [theme]);

  const setTheme = useCallback((next: AppTheme) => {
    setThemeState(next);
  }, []);

  const toggleTheme = useCallback(() => {
    setThemeState((prev) => (prev === 'obsidian' ? 'vermilion_alley' : 'obsidian'));
  }, []);

  const value = useMemo(
    () => ({ theme, setTheme, toggleTheme }),
    [theme, setTheme, toggleTheme],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error('useTheme must be used inside ThemeProvider');
  }
  return ctx;
}
