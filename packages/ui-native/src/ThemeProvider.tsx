import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { useColorScheme } from 'react-native';

import { makeTheme, type Theme, type ThemeName } from './theme';

/** `system` follows the OS; the two names pin it, matching the web's `data-theme`. */
export type SchemePreference = ThemeName | 'system';

interface ThemeContextValue {
  theme: Theme;
  scheme: SchemePreference;
  setScheme: (scheme: SchemePreference) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export interface ThemeProviderProps {
  children: ReactNode;
  /**
   * Where the preference starts. `system` is what an app should ship — the same
   * default the web takes when no `data-theme` attribute is present.
   */
  initial?: SchemePreference;
}

/**
 * Wraps the app root and resolves the active theme.
 *
 * Dark is the fallback, not light: the design system is dark-first, and
 * `useColorScheme()` returns `null` on a device that has not reported a
 * preference yet — treating that as light would flash the wrong theme on first
 * paint.
 *
 * The preference is held in memory only. Persisting it is the app's job, and
 * deliberately not this package's: CLAUDE.md forbids `AsyncStorage` for
 * anything sensitive, and a design-system package should not be choosing a
 * storage mechanism on an app's behalf.
 */
export function ThemeProvider({ children, initial = 'system' }: ThemeProviderProps) {
  const system = useColorScheme();
  const [scheme, setScheme] = useState<SchemePreference>(initial);

  const value = useMemo<ThemeContextValue>(() => {
    const name: ThemeName = scheme === 'system' ? (system === 'light' ? 'light' : 'dark') : scheme;
    return { theme: makeTheme(name), scheme, setScheme };
  }, [scheme, system]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

function useThemeContext(hook: string): ThemeContextValue {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error(`${hook} must be used inside <ThemeProvider>`);
  }
  return context;
}

/** The active theme. Every component in this package reads its values from here. */
export function useTheme(): Theme {
  return useThemeContext('useTheme').theme;
}

/** The preference and its setter, for an in-app theme toggle. */
export function useThemeScheme(): Pick<ThemeContextValue, 'scheme' | 'setScheme'> {
  const { scheme, setScheme } = useThemeContext('useThemeScheme');
  return { scheme, setScheme };
}
