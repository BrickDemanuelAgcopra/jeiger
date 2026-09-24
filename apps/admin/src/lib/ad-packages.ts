/**
 * Reading and writing a promotion package's regional price list (P87e ·
 * TASK-087e; `ADS-2`, `EVT-10`).
 *
 * ## One price-line format, not two
 *
 * `ad_packages` and `consumable_skus` are the same shape — a code, a duration
 * and one price per country else a global one — and an operator who prices a
 * Notes pack in the morning should not learn a second syntax to price an Event
 * Boost in the afternoon. So this reuses `parsePriceLines` rather than copying
 * it: `GB GBP 2500`, `* USD 2999`, minor units, one per line. Two parsers of
 * one format could only ever disagree (the P56 bar), and the difference would
 * surface as a price nobody typed.
 *
 * The only thing here is the field rename: `ConsumableSkuPrice` calls the
 * figure `amount` and `AdPackagePrice` calls it `amountMinor`. Both are minor
 * units; the vocabularies were settled by different prompts.
 */

import type { AdPackagePrice } from '@jeiger/contracts';

import { formatPriceLines, parsePriceLines, type PriceLineError } from '@/lib/consumables';

export type { PriceLineError };

export type AdPriceLinesResult =
  | { readonly ok: true; readonly prices: AdPackagePrice[] }
  | { readonly ok: false; readonly errors: PriceLineError[] };

export function parseAdPriceLines(text: string): AdPriceLinesResult {
  const read = parsePriceLines(text);
  if (!read.ok) return read;
  return {
    ok: true,
    prices: read.prices.map((price) => ({
      country: price.country,
      currency: price.currency,
      amountMinor: price.amount,
    })),
  };
}

/** The list back as the lines the field shows, global first. */
export function formatAdPriceLines(prices: readonly AdPackagePrice[]): string {
  return formatPriceLines(
    prices.map((price) => ({
      country: price.country,
      currency: price.currency,
      amount: price.amountMinor,
    })),
  );
}
