/**
 * Floating glass for the consumer pages' own panels (TASK-117u, ADR-012
 * "Floating glass").
 *
 * The surface is the kit's — `Card variant="glass"` from `@jeiger/ui`, read
 * through `cardVariants` so this file holds no value of its own: the glass
 * fill (no backdrop blur in the flow, TASK-117u4), the strong hairline, the
 * edge light, the shadow and the card
 * radius. What it drops is the Card's **layout** (`flex flex-col`): these
 * panels are existing `<section>`, `<li>` and `<p>` elements whose children
 * were laid out in normal flow, and turning a paragraph with a link inside it
 * into a flex column would break its line, and stretch every button in a
 * form to the full width.
 *
 * The rules this serves:
 *
 * - A content panel floats as glass over the page's glow backdrop.
 * - Form inputs, selects and textareas stay solid (`bg-surface-sunken`), so a
 *   box you type into never shows the page through it.
 * - No glass inside glass: a panel inside a panel stays the solid default
 *   or an outline, or the two tints stack into a smear.
 */

import { cardVariants, cn, glassFrames } from '@jeiger/ui';

/** The Card's layout classes, which a panel keeps from its own markup instead. */
const CARD_LAYOUT = new Set(['flex', 'flex-col']);

/** `Card variant="glass"`'s surface, without its layout. */
export const GLASS_SURFACE = cardVariants({ variant: 'glass' })
  .split(/\s+/)
  .filter((name) => name !== '' && !CARD_LAYOUT.has(name))
  .join(' ');

/**
 * No glass inside glass, enforced where it is easy to miss (TASK-117u4): a
 * component that draws its own panel (an empty list, a notice) can be rendered
 * inside another file's glass panel, as the review list is on the event page.
 * Under a `.bg-glass` ancestor the panel drops the fill, lens, inner
 * light, shadow and rim and keeps the outline — the admin `Panel`'s rule.
 */
export const NESTED_GLASS_IS_OUTLINE =
  '[.bg-glass_&]:bg-transparent [.bg-glass_&]:bg-none [.bg-glass_&]:shadow-none [.bg-glass_&]:inset-shadow-none [.bg-glass_&]:[border-image-source:none] [.bg-glass_&]:outline-none [.bg-glass_&]:before:hidden';

/** A floating glass panel: the kit's glass surface, then the panel's own classes. */
export function glassPanel(...classes: readonly (string | false | null | undefined)[]): string {
  return cn(GLASS_SURFACE, NESTED_GLASS_IS_OUTLINE, ...classes);
}

/**
 * A status sentence standing on the page (TASK-117u4): "Saved.", "Your ticket
 * was bought.", a refusal in place of a form. The same glass panel, one line
 * tall. Inside a panel a notice stays the solid muted box instead.
 */
export function glassNotice(...classes: readonly (string | false | null | undefined)[]): string {
  // One line tall, so it takes the frame baked at a strip's proportion
  // (TASK-117u4): a panel's frame casts a heavier drop than so short a box.
  return glassPanel('block px-3 py-2 text-sm', glassFrames.strip, ...classes);
}
