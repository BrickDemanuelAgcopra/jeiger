/**
 * P45's third acceptance criterion — **estimated-cost test with override**
 * (`CS-3`; PDD §8.3, ADR-009 q4).
 *
 * - The total is the venue's price for the party plus each theme product's
 *   price, taken from the listings.
 * - An organizer override is kept **beside** the computed value, not instead of
 *   it, and the shares apply to the override.
 * - A line that cannot be priced is shown and left out, never guessed.
 */

import { describe, expect, it } from 'vitest';

import { ProductRejectedError } from '../../../src/modules/business/products/product.service.js';
import {
  computeEstimate,
  EstimateService,
} from '../../../src/modules/costshare/estimate/estimate.service.js';
import {
  snapshot,
  participant,
  VENUE,
  WINE,
  CAKE,
  PARTICIPANT_A,
  PARTICIPANT_B,
} from './support/costshare-fakes.js';

describe('computeEstimate (pure)', () => {
  const venue = {
    businessId: VENUE,
    pricing: { currency: 'EUR', flat: 5_000, perPerson: 2_500, minimumSpend: null },
  };

  it('adds flat + per person × party to each product’s price', () => {
    const estimate = computeEstimate({
      currency: 'EUR',
      partySize: 3,
      venue,
      products: [
        { productId: WINE, priceMinor: 3_900, currency: 'EUR' },
        { productId: CAKE, priceMinor: 1_250, currency: 'EUR' },
      ],
      overrideMinor: null,
    });

    expect(estimate.computedMinor).toBe(5_000 + 2_500 * 3 + 3_900 + 1_250);
    expect(estimate.effectiveMinor).toBe(estimate.computedMinor);
    expect(estimate.complete).toBe(true);
    expect(estimate.lines.map((line) => [line.kind, line.subtotalMinor, line.quantity])).toEqual([
      ['venue', 12_500, 3],
      ['product', 3_900, 1],
      ['product', 1_250, 1],
    ]);
  });

  it('stores the organizer’s override beside the computed value, and applies the override', () => {
    const estimate = computeEstimate({
      currency: 'EUR',
      partySize: 2,
      venue,
      products: [{ productId: WINE, priceMinor: 3_900, currency: 'EUR' }],
      overrideMinor: 15_000,
    });

    expect(estimate.computedMinor).toBe(5_000 + 5_000 + 3_900);
    expect(estimate.overrideMinor).toBe(15_000);
    expect(estimate.effectiveMinor).toBe(15_000);
  });

  it('keeps an override of zero as an override', () => {
    const estimate = computeEstimate({
      currency: 'EUR',
      partySize: 2,
      venue: null,
      products: [{ productId: WINE, priceMinor: 3_900, currency: 'EUR' }],
      overrideMinor: 0,
    });
    expect(estimate.effectiveMinor).toBe(0);
    expect(estimate.computedMinor).toBe(3_900);
  });

  it('raises the venue part to its minimum spend', () => {
    const estimate = computeEstimate({
      currency: 'EUR',
      partySize: 2,
      venue: {
        businessId: VENUE,
        pricing: { currency: 'EUR', flat: null, perPerson: 1_000, minimumSpend: 8_000 },
      },
      products: [],
      overrideMinor: null,
    });
    expect(estimate.computedMinor).toBe(8_000);
  });

  it('shows but leaves out a line in another currency, an unpriced one and an unavailable one', () => {
    const estimate = computeEstimate({
      currency: 'EUR',
      partySize: 2,
      venue: { businessId: VENUE, pricing: null },
      products: [
        { productId: WINE, priceMinor: 3_900, currency: 'GBP' },
        { productId: CAKE, priceMinor: null, currency: 'EUR' },
        { productId: PARTICIPANT_A, unavailable: true },
      ],
      overrideMinor: null,
    });

    expect(estimate.computedMinor).toBe(0);
    expect(estimate.complete).toBe(false);
    expect(estimate.lines.map((line) => line.excluded)).toEqual([
      'unpriced',
      'currency_mismatch',
      'unpriced',
      'unavailable',
    ]);
    expect(estimate.lines.every((line) => line.subtotalMinor === null)).toBe(true);
  });

  it('treats a price list with no figures as unpriced', () => {
    const estimate = computeEstimate({
      currency: 'EUR',
      partySize: 2,
      venue: { businessId: VENUE, pricing: { currency: 'EUR' } },
      products: [],
      overrideMinor: null,
    });
    expect(estimate.lines[0]?.excluded).toBe('unpriced');
    expect(estimate.complete).toBe(false);
  });
});

function listingEstimates(options: { failProduct?: boolean } = {}) {
  const products = {
    getPublic: async (id: string) => {
      if (options.failProduct === true) throw new Error('database down');
      if (id === CAKE) throw new ProductRejectedError('not_found', 'No such product.');
      return { id, priceMinor: '3900', currency: 'EUR' };
    },
  };
  const venues = {
    pricingOf: async () => ({ currency: 'EUR', flat: 1_000, perPerson: 500 }),
  };
  return new EstimateService(products as never, venues as never);
}

describe('EstimateService — prices come from the listings', () => {
  const service = listingEstimates;

  it('prices the party as the organizer plus everyone who has not rejected', async () => {
    const event = snapshot({
      venueBusinessId: VENUE,
      themeProductIds: [WINE, CAKE],
      participants: [
        participant(PARTICIPANT_A),
        participant(PARTICIPANT_B, { status: 'Rejected' }),
      ],
    });

    const estimate = await service().estimate(event, 20_000);

    expect(estimate.lines[0]).toMatchObject({ kind: 'venue', quantity: 2, subtotalMinor: 2_000 });
    expect(estimate.lines[1]).toMatchObject({ refId: WINE, subtotalMinor: 3_900 });
    expect(estimate.lines[2]).toMatchObject({ refId: CAKE, excluded: 'unavailable' });
    expect(estimate.computedMinor).toBe(5_900);
    expect(estimate.overrideMinor).toBe(20_000);
    expect(estimate.effectiveMinor).toBe(20_000);
  });

  it('lets an unexpected product failure through rather than pricing around it', async () => {
    await expect(
      service({ failProduct: true }).estimate(snapshot({ themeProductIds: [WINE] }), null),
    ).rejects.toThrow('database down');
  });
});
