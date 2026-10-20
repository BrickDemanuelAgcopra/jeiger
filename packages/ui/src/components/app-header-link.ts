import { cn } from '../lib/cn.js';

/*
 * Kept out of `app-header.tsx` on purpose: that module is `'use client'`, and a
 * function exported from one reaches a Server Component as a client reference
 * it cannot call.
 */

/**
 * A primary-navigation link's look, for a caller that draws its own links
 * through `navigation` (a framework `<Link>`, a CMS menu) and must not drift
 * from the header's own.
 */
export function appHeaderLinkClass(current: boolean): string {
  return cn(
    'block rounded-pill px-3 py-2 type-body-sm font-semibold',
    'transition-colors duration-(--dur-fast) motion-reduce:transition-none',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-canvas',
    current
      ? 'bg-surface-muted text-foreground'
      : 'text-foreground-muted hover:bg-surface-muted hover:text-foreground',
  );
}

/**
 * The primary-navigation list (TASK-117n). One line at every width: below `md`
 * it is the header's own row and scrolls sideways rather than wrapping, so five
 * links on a 320 px phone stay one row; from `md` it wraps as before. A list
 * with dropdowns (`<details>`) must not use it, because the scroll would clip
 * them.
 */
export const APP_HEADER_NAV_LIST_CLASS =
  'flex flex-nowrap gap-1 overflow-x-auto whitespace-nowrap md:flex-wrap md:overflow-visible';
