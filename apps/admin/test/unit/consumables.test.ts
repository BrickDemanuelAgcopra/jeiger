/**
 * Subscriptions ▸ Consumables (`PAY-2`; P68 · TASK-068): the price-lines
 * parser the action reads an operator's field with, and its round trip with
 * the lines the field is filled from.
 */

import { AdminSetConsumablePricesSchema } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { formatPriceLines, parsePriceLines } from '@/lib/consumables';

describe('parsePriceLines', () => {
  it('reads one price per line, * as the global price, case-folded', () => {
    expect(parsePriceLines('* usd 499\n\n  gb GBP 399  \r\nDE eur 449')).toEqual({
      ok: true,
      prices: [
        { country: null, currency: 'USD', amount: 499 },
        { country: 'GB', currency: 'GBP', amount: 399 },
        { country: 'DE', currency: 'EUR', amount: 449 },
      ],
    });
  });

  it('names every line it cannot read, by number', () => {
    const result = parsePriceLines('* USD 4.99\nGBR GBP 399\nGB GBP 399');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.map((error) => error.line)).toEqual([1, 2]);
  });

  it('leaves the rules to the schema: a country twice parses, then the schema refuses it', () => {
    const result = parsePriceLines('GB GBP 399\nGB GBP 299');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(AdminSetConsumablePricesSchema.safeParse({ prices: result.prices }).success).toBe(
        false,
      );
    }
  });

  it('round-trips what the field is filled with', () => {
    const prices = [
      { country: 'GB', currency: 'GBP', amount: 399 },
      { country: null, currency: 'USD', amount: 499 },
    ];
    expect(formatPriceLines(prices)).toBe('* USD 499\nGB GBP 399');
    const parsed = parsePriceLines(formatPriceLines(prices));
    expect(parsed.ok && parsed.prices).toEqual([prices[1], prices[0]]);
  });
});
