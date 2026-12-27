import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { useColorScheme } from 'react-native';

import { brandTheme, makeTheme, type Theme, type ThemeName } from './theme';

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
   * Where the preference starts. `dark` is what an app ships (the owner's call,
   * TASK-117t, ADR-012): the consumer web writes `data-theme="dark"` on a first
   * visit too, so an OS light preference no longer decides the first screen.
   * `system` is still there for an app that wants to follow the OS.
   */
  initial?: SchemePreference;
  /**
   * A white-label brand's `site.brand_colors` (TASK-107h), painted over both
   * themes by `brandTheme`. Absent or empty is the core's look. Pass a stable
   * object: a new one each render rebuilds the theme.
   */
  brandColors?: Readonly<Record<string, string>>;
  /** Told when the person picks a scheme, so the app can remember it (TASK-304). */
  onSchemeChange?: (scheme: SchemePreference) => void;
}

/**
 * Wraps the app root and resolves the active theme.
 *
 * Dark is the default, and under `system` it is the fallback too: the design
 * system is dark-first, and `useColorScheme()` returns `null` on a device that
 * has not reported a preference yet — treating that as light would flash the
 * wrong theme on first paint.
 *
 * The preference is held in memory only. Persisting it is the app's job, and
 * deliberately not this package's: CLAUDE.md forbids `AsyncStorage` for
 * anything sensitive, and a design-system package should not be choosing a
 * storage mechanism on an app's behalf.
 */
export function ThemeProvider({
  children,
  initial = 'dark',
  brandColors,
  onSchemeChange,
}: ThemeProviderProps) {
  const system = useColorScheme();
  const [scheme, setSchemeState] = useState<SchemePreference>(initial);
  const setScheme = useCallback(
    (next: SchemePreference) => {
      setSchemeState(next);
      onSchemeChange?.(next);
    },
    [onSchemeChange],
  );

  const value = useMemo<ThemeContextValue>(() => {
    const name: ThemeName = scheme === 'system' ? (system === 'light' ? 'light' : 'dark') : scheme;
    const base = makeTheme(name);
    return {
      theme: brandColors === undefined ? base : brandTheme(base, brandColors),
      scheme,
      setScheme,
    };
  }, [scheme, setScheme, system, brandColors]);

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
