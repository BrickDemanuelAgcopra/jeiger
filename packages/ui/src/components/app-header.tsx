'use client';

import type { ReactNode } from 'react';
import { cn } from '../lib/cn.js';
import { glassChrome } from '../lib/glass.js';
import type { Theme } from '../tokens.js';
import { APP_HEADER_NAV_LIST_CLASS, appHeaderLinkClass } from './app-header-link.js';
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

/** Its own wrapping row below `md`, in line from `md` up. */
const NAV_CLASS = 'order-last w-full md:order-none md:ml-3 md:w-auto';

export interface AppHeaderProps {
  nav?: readonly NavItem[];
  /**
   * Navigation the caller draws itself — a CMS-published menu, say — inside the
   * same `<nav>`. Takes precedence over `nav`.
   */
  navigation?: ReactNode;
  /** The mark at the start. Defaults to the JEIGER wordmark; a white-label storefront passes its own. */
  brand?: ReactNode;
  /**
   * Whether the header draws its own skip link. An app whose root layout already
   * draws one turns this off: two "Skip to content" stops in a row is one too many.
   */
  skipLink?: boolean;
  /** The search field. Passed in so the header does not own search state. */
  search?: ReactNode;
  /** Date Mode switch, notification and message buttons — anything trailing. */
  actions?: ReactNode;
  /** The current theme, for the toggle's label and icon. */
  theme?: Theme;
  onThemeChange?: (theme: Theme) => void;
  /** The toggle's accessible name, for a translated surface. Defaults to "Switch to <next> theme". */
  themeToggleLabel?: string;
  /** Classes merged onto the theme toggle, for a caller that sizes it per breakpoint. */
  themeToggleClassName?: string;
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
 * Below `md` the imported design has no answer (its kit is a 1440 canvas), so
 * the bar wraps: the mark and the trailing controls keep the first row, the
 * navigation takes a second, full-width row that wraps rather than folding
 * behind a menu (a sideways scroller would clip a CMS submenu), and the search
 * field is hidden — the caller passes a small-screen way in through `actions`.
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
  navigation,
  brand,
  skipLink = true,
  search,
  actions,
  theme,
  onThemeChange,
  themeToggleLabel,
  themeToggleClassName,
  account,
  className,
}: AppHeaderProps) {
  const nextTheme: Theme = theme === 'dark' ? 'light' : 'dark';

  return (
    <header
      data-slot="app-header"
      className={cn(
        // Tighter below `sm`, so the brand, the icons and Sign in share one row at 320 px.
        'sticky top-0 z-20 flex flex-wrap items-center gap-x-1.5 gap-y-2 px-3 py-3 sm:gap-x-3 sm:px-4',
        'md:h-17 md:flex-nowrap md:gap-5 md:px-8 md:py-0',
        // The kit's glass recipe as a full-width strip: the outline along the
        // bottom edge only. A floating caller (`className`) restores all four.
        // Sticky, so content scrolls under it: the chrome recipe, with the
        // backdrop blur (TASK-117u4).
        glassChrome,
        'border-0 border-b',
        className,
      )}
    >
      {skipLink ? (
        <a href="#main" className="jg-skip-link">
          Skip to content
        </a>
      ) : null}

      {brand ?? <Wordmark size="md" />}

      {navigation !== undefined ? (
        <nav aria-label="Primary" className={NAV_CLASS}>
          {navigation}
        </nav>
      ) : nav.length > 0 ? (
        <nav aria-label="Primary" className={NAV_CLASS}>
          <ul className={APP_HEADER_NAV_LIST_CLASS}>
            {nav.map((item) => (
              <li key={item.id}>
                <a
                  href={item.href}
                  aria-current={item.current ? 'page' : undefined}
                  className={appHeaderLinkClass(item.current === true)}
                >
                  {item.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      ) : null}

      {search ? (
        <>
          <div className="mx-auto hidden max-w-130 flex-1 md:block">{search}</div>
          <div className="flex-1 md:hidden" />
        </>
      ) : (
        <div className="flex-1" />
      )}

      {actions}

      {onThemeChange ? (
        <IconButton
          label={themeToggleLabel ?? `Switch to ${nextTheme} theme`}
          variant="ghost"
          {...(themeToggleClassName === undefined ? {} : { className: themeToggleClassName })}
          onClick={() => onThemeChange(nextTheme)}
        >
          <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
        </IconButton>
      ) : null}

      {account}
    </header>
  );
}
