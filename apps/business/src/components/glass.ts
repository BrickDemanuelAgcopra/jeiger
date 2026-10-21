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

export function glass(...extra: readonly ClassValue[]): string {
  return cn(cardVariants({ variant: 'glass' }), ...extra);
}
