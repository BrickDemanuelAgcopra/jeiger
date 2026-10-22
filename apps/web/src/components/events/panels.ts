/**
 * The kit's surfaces for the events pages (TASK-117s PR-2, owner 2026-10-21:
 * "floating glass design on all pages").
 *
 * Class builders, not components, so a page keeps its own element — a
 * `<section aria-labelledby>`, an `<article>`, a `<fieldset>` — and only takes
 * the look. Every value is the kit's own `cardVariants`; nothing here names a
 * colour.
 *
 * - `glassPanel` — a content panel floating over the page's glow: the kit's
 *   `glass` card. `hero` lifts the page's one primary panel to `shadow-float`.
 * - `panelTile` — something inside a glass panel (a theme product, a comment).
 *   It is the kit's `default` card, never glass in glass, so text sits on a
 *   solid surface.
 *
 * No `'use client'`: a Server Component calls these.
 */

import { cardVariants, cn, glassFloat } from '@jeiger/ui';

import { NESTED_GLASS_IS_OUTLINE } from '@/lib/glass';

export function glassPanel(options: { hero?: boolean; className?: string } = {}): string {
  return cn(
    cardVariants({ variant: 'glass' }),
    NESTED_GLASS_IS_OUTLINE,
    'gap-3 p-5 sm:p-6',
    // The hero's lift, `shadow-float`, baked like every panel's (TASK-117u4).
    options.hero === true && `gap-4 ${glassFloat}`,
    options.className,
  );
}

export function panelTile(className?: string): string {
  return cn(cardVariants({ variant: 'default' }), 'rounded-md p-3', className);
}
