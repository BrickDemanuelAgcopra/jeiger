/**
 * The phone's words for a portfolio album (TASK-328 · `PAGE-1`). The web's
 * English (`apps/web/messages/en.json` → `business.portfolio`); the role table
 * is total over the contracts' list, so a role added there is a compile error
 * here. What an album's cost *is* — which bounds make a range — is the
 * contracts' rule (`portfolioCostRange`), the one the web page applies.
 */

import { formatMoney } from '@jeiger/ui-native';
import { portfolioCostRange, type PortfolioAlbum, type PortfolioItemRole } from '@jeiger/contracts';

export const PORTFOLIO_ROLE_LABEL = {
  photo: 'Photo',
  before: 'Before',
  after: 'After',
} as const satisfies Record<PortfolioItemRole, string>;

/** "Cost $200.00 to $400.00 · Took 5 days", or `null` when the album says neither. */
export function albumFacts(
  album: Pick<PortfolioAlbum, 'costMinMinor' | 'costMaxMinor' | 'costCurrency' | 'timelineDays'>,
): string | null {
  const range = portfolioCostRange(album);
  const cost =
    range === null
      ? null
      : range.lowMinor === range.highMinor
        ? `Cost ${formatMoney(range.lowMinor, range.currency)}`
        : `Cost ${formatMoney(range.lowMinor, range.currency)} to ${formatMoney(range.highMinor, range.currency)}`;
  const timeline =
    album.timelineDays === null
      ? null
      : `Took ${String(album.timelineDays)} day${album.timelineDays === 1 ? '' : 's'}`;
  const parts = [cost, timeline].filter((part) => part !== null);
  return parts.length === 0 ? null : parts.join(' · ');
}
