/**
 * The design system's glass surface, for an element that is not a `Card`.
 *
 * The shell's floating bars, the sidebar and the kiosk's panels are `<header>`,
 * `<aside>` and `<form>` elements, so they cannot be a `Card` — but they are the
 * same plane as one, and this is `Card variant="glass"`'s own recipe from
 * `@jeiger/ui` rather than a copy of its classes (ADR-012: no app defines a
 * design value of its own). `cn` lets a caller replace the recipe's
 * `flex-col` with the row a bar needs.
 */

import { cardVariants, cn, type ClassValue } from '@jeiger/ui';

/** The glass in the page's flow (no backdrop blur, TASK-117u4). */
export function glass(...extra: readonly ClassValue[]): string {
  return cn(cardVariants({ variant: 'glass' }), ...extra);
}

/**
 * The glass content scrolls under — the dashboard's sticky top bar and a
 * section's sticky sidebar — with the backdrop blur (`Card variant="chrome"`,
 * TASK-117u4).
 */
export function glassChrome(...extra: readonly ClassValue[]): string {
  return cn(cardVariants({ variant: 'chrome' }), ...extra);
}
