import { render, type RenderOptions, type RenderResult } from '@testing-library/react-native';
import type { ReactElement, ReactNode } from 'react';

import { ThemeProvider, type SchemePreference } from '../src/ThemeProvider';
import { makeTheme, type ThemeName } from '../src/theme';

/**
 * Render inside a `ThemeProvider`, because every component in this package
 * throws without one — deliberately, since a themeless render would silently
 * produce an unstyled screen.
 *
 * **`render` is asynchronous in React Native Testing Library v14** (it returns a
 * `Promise<RenderResult>`, having been synchronous through v13), so every call
 * site awaits. Forgetting the await does not throw: it hands back a `Promise`
 * whose queries are simply `undefined`, and the failure reads as
 * "getByTestId is not a function" a line later.
 */
export async function renderThemed(
  ui: ReactElement,
  { theme = 'dark', ...options }: { theme?: SchemePreference } & RenderOptions = {},
): Promise<RenderResult> {
  function Wrapper({ children }: { children: ReactNode }) {
    return <ThemeProvider initial={theme}>{children}</ThemeProvider>;
  }
  return render(ui, { wrapper: Wrapper, ...options });
}

/** Both themes, for the "renders under either scheme" case every component has. */
export const THEMES: readonly ThemeName[] = ['dark', 'light'];

export { makeTheme };

/**
 * The minimum touch target on both platforms (WCAG 2.5.5, Apple HIG, Material).
 *
 * A component satisfies it either by being at least this tall or by padding the
 * difference with `hitSlop`, which is what the small controls do.
 */
export const MIN_TARGET = 44;

/**
 * The effective target of a pressable: its own height plus the slop around it.
 *
 * `hitSlop` is a number or an edge object in React Native, so both shapes have
 * to be understood before the arithmetic means anything.
 */
export function effectiveTarget(props: {
  style?: unknown;
  hitSlop?: number | { top?: number; bottom?: number };
}): number {
  const style = flattenStyle(props.style);
  const raw = style.height ?? style.minHeight ?? 0;
  const height = typeof raw === 'number' ? raw : 0;
  const slop = props.hitSlop;
  const vertical = typeof slop === 'number' ? slop * 2 : (slop?.top ?? 0) + (slop?.bottom ?? 0);
  return height + vertical;
}

/** Styles reach a rendered element as an object, an array, or a nest of both. */
export function flattenStyle(style: unknown): Record<string, unknown> {
  if (Array.isArray(style)) {
    const merged: Record<string, unknown> = {};
    for (const entry of style) Object.assign(merged, flattenStyle(entry));
    return merged;
  }
  return style && typeof style === 'object' ? (style as Record<string, unknown>) : {};
}
