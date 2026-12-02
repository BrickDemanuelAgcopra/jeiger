'use client';

/**
 * The client half of the consumer header (TASK-117c · feature map §0, §5): the
 * design's `AppHeader`, plus the one piece of state it needs — the theme.
 *
 * Everything else arrives as rendered slots from `ConsumerHeader`, a Server
 * Component, so the brand, the CMS menu and the session-dependent controls are
 * still decided on the server and this file decides nothing about them.
 *
 * ## The theme is read from the document, not held in React
 *
 * `ThemeScript` writes `data-theme` before first paint — the stored choice, or
 * `dark` when there is none (TASK-117s: the design is dark-first, whatever the
 * OS prefers). It is outside React, so the toggle subscribes to it with `useSyncExternalStore`
 * rather than copying them into state in an effect. The server snapshot is
 * `undefined` — the server cannot know — so the first client render matches
 * the server's markup and the real theme lands in the render after hydration.
 *
 * Storing the choice in `localStorage` is a per-browser preference, not a
 * credential: CLAUDE.md's rule about browser storage is about tokens and PII.
 */

import { useSyncExternalStore, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { AppHeader, type Theme } from '@jeiger/ui';

/**
 * TASK-117u: the bar floats. The kit's `AppHeader` is a full-width glass strip
 * with a bottom hairline; on the consumer pages it is inset from the viewport
 * by a gap, rounded like a card, ringed on all four sides by the glass
 * outline (Glass v2: the kit's strip draws it along the bottom only), lit
 * along its top edge and lifted by the `float` shadow — inner light, drop and
 * rim baked at the bar's proportion (`jg-glass-frame-bar-float`, TASK-117u4),
 * the backdrop blur live — and it sticks that same
 * gap below the top. Every value is a design token, and `AppHeader` merges this over its
 * own classes (`cn`), so the kit and the other consoles keep their strip.
 */
const FLOATING_CLASS =
  'top-2 mx-2 mt-2 rounded-glass border border-glass-border jg-glass-frame-bar-float inset-shadow-none sm:top-3 sm:mx-4 sm:mt-3 lg:mx-6';

/** The key `ThemeScript` reads before paint. */
const THEME_KEY = 'jg-theme';

function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => {
    observer.disconnect();
  };
}

function documentTheme(): Theme {
  const chosen = document.documentElement.getAttribute('data-theme');
  // The design system is dark-first: only a chosen `light` is light.
  return chosen === 'light' ? 'light' : 'dark';
}

function serverTheme(): Theme | undefined {
  return undefined;
}

function chooseTheme(theme: Theme): void {
  document.documentElement.setAttribute('data-theme', theme);
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // Storage refused (private mode, blocked site data): the choice still
    // holds for this page, and the next one falls back to dark.
  }
}

export interface HeaderFrameProps {
  readonly brand: ReactNode;
  readonly navigation: ReactNode;
  readonly search: ReactNode;
  readonly actions: ReactNode;
  readonly account: ReactNode;
}

export function HeaderFrame({
  brand,
  navigation,
  search,
  actions,
  account,
}: HeaderFrameProps): React.JSX.Element {
  const t = useTranslations('nav');
  const theme = useSyncExternalStore(subscribe, documentTheme, serverTheme);

  return (
    <AppHeader
      brand={brand}
      navigation={navigation}
      // The root layout's `SkipLink` is already the first stop in the document.
      skipLink={false}
      search={search}
      actions={actions}
      theme={theme}
      onThemeChange={chooseTheme}
      themeToggleLabel={theme === 'dark' ? t('themeToLight') : t('themeToDark')}
      // TASK-252b: a 32 px circle below 380 px (its 44 px hit target kept by the
      // kit), so a 360 px phone keeps the brand, two icons and both buttons on one row.
      themeToggleClassName="max-[379px]:size-8"
      account={account}
      className={FLOATING_CLASS}
    />
  );
}
