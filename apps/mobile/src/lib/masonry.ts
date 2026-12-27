/**
 * The masonry's column arithmetic (`HOME-7`).
 *
 * A module of its own rather than a function inside the home route, for one
 * practical reason and one structural one:
 *
 * - **It is testable.** Importing the route file to reach it pulls in
 *   `expo-router`, whose `standard-navigation` entry is ESM that Jest cannot
 *   `require` — so a test of three lines of arithmetic would need the whole
 *   navigator.
 * - **It is not a screen's decision.** The column count comes from
 *   `MasonryPage.columns`, the ladder an administrator sets at
 *   `/admin/feed/rules`. Keeping the rule out of the component makes that
 *   visible.
 */

import type { MasonryColumnLadder } from '@jeiger/contracts';

/** Below this a screen is a phone: the ladder's own `lg` breakpoint. */
const PHONE_MAX_WIDTH = 768;
/** The narrowest card two lines of a product's name still read in. */
const PHONE_COLUMN_MIN = 140;
/** The tight gutter a two-column phone feed is laid out on (TASK-304). */
const PHONE_GAP = 8;

const isPhone = (width: number): boolean => width < PHONE_MAX_WIDTH;

/** The gutter between cards: the operator's, held tight on a phone. */
export function gapFor(ladder: MasonryColumnLadder | null, width: number): number {
  if (ladder === null) return PHONE_GAP;
  return isPhone(width) ? Math.min(ladder.gapPx, PHONE_GAP) : ladder.gapPx;
}

/**
 * How many columns fit.
 *
 * `colMinPx` is the mechanism — fit as many columns as the width allows, which
 * is what makes the feed reflow continuously — and `sm`…`xl` are the *ceiling*
 * an operator can set per breakpoint. Both are served, because the client does
 * not know which one the administrator chose.
 *
 * Bounded below by one: a `colMinPx` wider than the device would otherwise
 * produce zero columns and an empty screen.
 */
export function columnsFor(ladder: MasonryColumnLadder, width: number): number {
  // `colMinPx` is tuned for a browser window (220 in production), and no phone
  // fits two of those — so the phone's feed had been one column wide. On a
  // phone the operator's `sm` decides, down to the narrowest readable card.
  const colMin = isPhone(width) ? Math.min(ladder.colMinPx, PHONE_COLUMN_MIN) : ladder.colMinPx;
  // `+ gapPx` on both sides: n columns have n-1 inner gutters, so adding one
  // gutter to the available width makes the division exact. Without it the
  // count is short by one at every boundary.
  const fitted = Math.floor((width + ladder.gapPx) / (colMin + ladder.gapPx));
  const ceiling = width >= 1_024 ? ladder.xl : width >= 768 ? ladder.lg : ladder.sm;
  return Math.max(1, Math.min(fitted, ceiling));
}

/**
 * The rendered width of one column.
 *
 * Used to pick an image rung: a card that fetched the widest variant on a
 * two-column phone would download four times the pixels it can show, twelve
 * times per screenful.
 */
export function columnWidthFor(
  ladder: MasonryColumnLadder | null,
  width: number,
  columns: number,
): number {
  if (ladder === null) return width / Math.max(1, columns);
  // One gutter outside each edge plus one between each pair: `columns + 1`.
  return (width - ladder.gapPx * (columns + 1)) / columns;
}
