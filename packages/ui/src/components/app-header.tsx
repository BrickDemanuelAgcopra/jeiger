'use client';

import type { ReactNode } from 'react';
import { cn } from '../lib/cn.js';
import type { Theme } from '../tokens.js';
import { Icon } from './icon.js';
import { IconButton } from './icon-button.js';
import { Wordmark } from './wordmark.js';

export interface NavItem {
  id: string;
  label: string;
  href: string;
  current?: boolean;
}

/** Stable empty default — a header with no nav must not re-render on each pass. */
const NO_NAV: readonly NavItem[] = [];

export interface AppHeaderProps {
  nav?: readonly NavItem[];
  /** The search field. Passed in so the header does not own search state. */
  search?: ReactNode;
  /** Date Mode switch, notification and message buttons — anything trailing. */
  actions?: ReactNode;
  /** The current theme, for the toggle's label and icon. */
  theme?: Theme;
  onThemeChange?: (theme: Theme) => void;
  /** The avatar or account menu. */
  account?: ReactNode;
  className?: string;
}

/**
 * The consumer web header (feature map §0, §5, §6).
 *
 * A glass bar that sticks to the top: wordmark, primary navigation, universal
 * search, mode and notification actions, theme toggle, account.
 *
 * Structure the imported design does not have, and that a header needs:
 *
 * - A real `<header>` with `<nav>` inside it, so "skip to navigation" works.
 * - `aria-current="page"` on the active link. The imported version signals the
 *   current section with a background colour alone, which no screen reader
 *   conveys (WCAG 1.4.1).
 * - Real `<a href>` elements. The imported nav uses `href="#"`, which announces
 *   every destination as the current page.
 * - A skip link, because a sticky header sits in front of the feed for every
 *   keyboard user on every page (WCAG 2.4.1).
 */
export function AppHeader({
  nav = NO_NAV,
  search,
  actions,
  theme,
  onThemeChange,
  account,
  className,
}: AppHeaderProps) {
  const nextTheme: Theme = theme === 'dark' ? 'light' : 'dark';

  return (
    <header
      data-slot="app-header"
      className={cn(
        'sticky top-0 z-20 flex h-17 items-center gap-5 border-b border-border px-8',
        'bg-glass backdrop-blur-glass',
        className,
      )}
    >
      <a href="#main" className="jg-skip-link">
        Skip to content
      </a>

      <Wordmark size="md" />

      {nav.length > 0 ? (
        <nav aria-label="Primary" className="ml-3">
          <ul className="flex gap-1">
            {nav.map((item) => (
              <li key={item.id}>
                <a
                  href={item.href}
                  aria-current={item.current ? 'page' : undefined}
                  className={cn(
                    'block rounded-pill px-3 py-2 type-body-sm font-semibold',
                    'transition-colors duration-(--dur-fast) motion-reduce:transition-none',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-canvas',
                    item.current
                      ? 'bg-surface-muted text-foreground'
                      : 'text-foreground-muted hover:bg-surface-muted hover:text-foreground',
                  )}
                >
                  {item.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      ) : null}

      {search ? (
        <div className="mx-auto max-w-130 flex-1">{search}</div>
      ) : (
        <div className="flex-1" />
      )}

      {actions}

      {onThemeChange ? (
        <IconButton
          label={`Switch to ${nextTheme} theme`}
          variant="ghost"
          onClick={() => onThemeChange(nextTheme)}
        >
          <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
        </IconButton>
      ) : null}

      {account}
    </header>
  );
}
