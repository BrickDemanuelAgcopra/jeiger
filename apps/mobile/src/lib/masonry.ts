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
  // `+ gapPx` on both sides: n columns have n-1 inner gutters, so adding one
  // gutter to the available width makes the division exact. Without it the
  // count is short by one at every boundary.
  const fitted = Math.floor((width + ladder.gapPx) / (ladder.colMinPx + ladder.gapPx));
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
