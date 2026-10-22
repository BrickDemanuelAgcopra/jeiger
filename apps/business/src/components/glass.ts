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

import { cardVariants, cn, glassFrames, type ClassValue } from '@jeiger/ui';

/** The glass in the page's flow (no backdrop blur, TASK-117u4). */
export function glass(...extra: readonly ClassValue[]): string {
  return cn(cardVariants({ variant: 'glass' }), ...extra);
}

/**
 * Glass in the flow drawn with the baked frame of another proportion
 * (TASK-117u4): `glassFrames.tall` for a section's sticky sidebar,
 * `glassFrames.strip` for a one-line tab bar or notice.
 */
export function glassAs(
  frame: (typeof glassFrames)[keyof typeof glassFrames],
  ...extra: readonly ClassValue[]
): string {
  return cn(cardVariants({ variant: 'glass' }), frame, ...extra);
}

/**
 * The glass content scrolls under — the dashboard's sticky top bar — with the
 * backdrop blur (`Card variant="chrome"`, TASK-117u4). A section's sticky
 * sidebar keeps its own column, so nothing passes under it: it is `glass()`.
 */
export function glassChrome(...extra: readonly ClassValue[]): string {
  // Its inner light, drop and rim baked at the bar's own proportion; the
  // backdrop blur stays live (TASK-117u4).
  return cn(
    cardVariants({ variant: 'chrome' }),
    glassFrames.bar,
    'shadow-none inset-shadow-none',
    ...extra,
  );
}
