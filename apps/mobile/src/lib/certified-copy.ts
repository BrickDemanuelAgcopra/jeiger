/**
 * The Certified Partner badge and the fair-price estimate in the phone's words
 * (TASK-106h · `MON-3`; PRD §12 q1101) — the web's English
 * (`apps/web/messages/en.json` `business.badges.certified`,
 * `business.fairPrice.*`), because the phone has no message catalogue (q853).
 *
 * What a badge reads as is contracts' `businessBadgeWords`, the rule the web's
 * header and search cards apply, so the two surfaces cannot label one listing
 * differently.
 */

import { businessBadgeWords, type CertifiedProgramBadge } from '@jeiger/contracts';
import { formatMoney } from '@jeiger/ui-native';

/** What `certified` reads as when a response names no program. */
export const CERTIFIED_GENERIC = 'Certified partner';

export const FAIR_PRICE_COPY = {
  heading: 'Fair-price estimate',
  explainer:
    'Typical prices for these jobs in this country, published by the certification program. A guide, not a quote — the business sets its own price.',
  requestQuote: 'Request a quote',
} as const;

/**
 * The certified words a listing or a search card draws: each program's own
 * label, or the generic word for a bare `certified`. Only these — the phone
 * draws its other facts (verified, open now) from fields of their own.
 */
export function certifiedWordsOf(
  badges: readonly string[],
  programs: readonly CertifiedProgramBadge[],
): string[] {
  return businessBadgeWords(badges, programs).flatMap((word) => {
    if (word.kind === 'program') return [word.label];
    return word.badge === 'certified' ? [CERTIFIED_GENERIC] : [];
  });
}

/** One range in its own currency; one figure where the two ends agree. */
export function fairPriceRangeText(
  estimate: { readonly currency: string; readonly lowMinor: number; readonly highMinor: number },
  locale?: string,
): string {
  const low = formatMoney(estimate.lowMinor, estimate.currency, locale);
  if (estimate.lowMinor === estimate.highMinor) return low;
  return `${low} – ${formatMoney(estimate.highMinor, estimate.currency, locale)}`;
}
