/**
 * The Consumables console's one piece of arithmetic (`PAY-2`; P68 · TASK-068):
 * reading the regional price list an operator types into one field.
 *
 * One line per price — `GB GBP 399`, or `* USD 499` for the global price — in
 * minor units, the unit the API and `formatMoney` both speak. Pure, so the
 * action and `test/unit/consumables.test.ts` read lines the same way; the
 * *rules* (one price per country, one global price, a positive amount) are
 * `AdminSetConsumablePricesSchema`'s, applied by the action after this parse.
 */

import type { ConsumableSkuPrice } from '@jeiger/contracts';

export interface PriceLineError {
  readonly line: number;
  readonly message: string;
}

export type PriceLinesResult =
  | { readonly ok: true; readonly prices: ConsumableSkuPrice[] }
  | { readonly ok: false; readonly errors: PriceLineError[] };

const LINE = /^(\*|[A-Za-z]{2})\s+([A-Za-z]{3})\s+(\d+)$/u;

export function parsePriceLines(text: string): PriceLinesResult {
  const prices: ConsumableSkuPrice[] = [];
  const errors: PriceLineError[] = [];

  for (const [index, raw] of text.split(/\r?\n/u).entries()) {
    const line = raw.trim();
    if (line.length === 0) continue;
    const match = LINE.exec(line);
    if (match === null) {
      errors.push({
        line: index + 1,
        message: `“${line}” is not COUNTRY CURRENCY AMOUNT (use * for the global price).`,
      });
      continue;
    }
    const [, country = '', currency = '', amount = '0'] = match;
    prices.push({
      country: country === '*' ? null : country.toUpperCase(),
      currency: currency.toUpperCase(),
      amount: Number(amount),
    });
  }

  return errors.length === 0 ? { ok: true, prices } : { ok: false, errors };
}

/** The list back as the lines the field shows, global first. */
export function formatPriceLines(prices: readonly ConsumableSkuPrice[]): string {
  return prices
    .toSorted((a, b) => (a.country ?? '').localeCompare(b.country ?? ''))
    .map((price) => `${price.country ?? '*'} ${price.currency} ${String(price.amount)}`)
    .join('\n');
}
