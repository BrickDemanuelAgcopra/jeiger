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
        { productId: WINE, priceMinor: 3_900, currency: 'EUR', quantity: 1 },
        { productId: CAKE, priceMinor: 1_250, currency: 'EUR', quantity: 1 },
      ],
      overrideMinor: null,
      otherCostMinor: null,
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
      products: [{ productId: WINE, priceMinor: 3_900, currency: 'EUR', quantity: 1 }],
      overrideMinor: 15_000,
      otherCostMinor: null,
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
      products: [{ productId: WINE, priceMinor: 3_900, currency: 'EUR', quantity: 1 }],
      overrideMinor: 0,
      otherCostMinor: null,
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
      otherCostMinor: null,
    });
    expect(estimate.computedMinor).toBe(8_000);
  });

  it('shows but leaves out a line in another currency, an unpriced one and an unavailable one', () => {
    const estimate = computeEstimate({
      currency: 'EUR',
      partySize: 2,
      venue: { businessId: VENUE, pricing: null },
      products: [
        { productId: WINE, priceMinor: 3_900, currency: 'GBP', quantity: 1 },
        { productId: CAKE, priceMinor: null, currency: 'EUR', quantity: 1 },
        { productId: PARTICIPANT_A, quantity: 1, unavailable: true },
      ],
      overrideMinor: null,
      otherCostMinor: null,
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

  it('counts each product its quantity of times and adds the other costs (TASK-230)', () => {
    const estimate = computeEstimate({
      currency: 'EUR',
      partySize: 2,
      venue,
      products: [
        { productId: WINE, priceMinor: 3_900, currency: 'EUR', quantity: 3 },
        { productId: CAKE, priceMinor: 1_250, currency: 'EUR', quantity: 1 },
      ],
      overrideMinor: null,
      otherCostMinor: 2_000,
    });

    expect(estimate.lines.map((line) => [line.kind, line.quantity, line.subtotalMinor])).toEqual([
      ['venue', 2, 10_000],
      ['product', 3, 11_700],
      ['product', 1, 1_250],
    ]);
    expect(estimate.computedMinor).toBe(10_000 + 11_700 + 1_250);
    expect(estimate.otherCostMinor).toBe(2_000);
    expect(estimate.effectiveMinor).toBe(10_000 + 11_700 + 1_250 + 2_000);
  });

  it('lets an override from before TASK-230 still replace the whole total', () => {
    const estimate = computeEstimate({
      currency: 'EUR',
      partySize: 2,
      venue: null,
      products: [{ productId: WINE, priceMinor: 3_900, currency: 'EUR', quantity: 2 }],
      overrideMinor: 5_000,
      otherCostMinor: 1_000,
    });
    expect(estimate.computedMinor).toBe(7_800);
    expect(estimate.effectiveMinor).toBe(5_000);
  });

  it('treats a price list with no figures as unpriced', () => {
    const estimate = computeEstimate({
      currency: 'EUR',
      partySize: 2,
      venue: { businessId: VENUE, pricing: { currency: 'EUR' } },
      products: [],
      overrideMinor: null,
      otherCostMinor: null,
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
    // TASK-294: the wine comes as a magnum at its own price; any other id is gone.
    activeVariant: async (_id: string, variantId: string) =>
      variantId === MAGNUM
        ? {
            kind: 'variant',
            id: MAGNUM,
            label: 'Magnum',
            priceMinor: 7_500,
            stockStatus: 'in_stock',
          }
        : undefined,
  };
  const venues = {
    pricingOf: async () => ({ currency: 'EUR', flat: 1_000, perPerson: 500 }),
  };
  return new EstimateService(products as never, venues as never);
}

const MAGNUM = '29429429-4aaa-4aaa-8aaa-294294294009';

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

    const estimate = await service().estimate(event, 20_000, null);

    expect(estimate.lines[0]).toMatchObject({ kind: 'venue', quantity: 2, subtotalMinor: 2_000 });
    expect(estimate.lines[1]).toMatchObject({ refId: WINE, subtotalMinor: 3_900 });
    expect(estimate.lines[2]).toMatchObject({ refId: CAKE, excluded: 'unavailable' });
    expect(estimate.computedMinor).toBe(5_900);
    expect(estimate.overrideMinor).toBe(20_000);
    expect(estimate.effectiveMinor).toBe(20_000);
  });

  it('reads each product’s quantity from the event (TASK-230)', async () => {
    const event = snapshot({
      themeProductIds: [WINE],
      themeQuantities: new Map([[WINE, 4]]),
    });

    const estimate = await service().estimate(event, null, 500);

    expect(estimate.lines[0]).toMatchObject({ refId: WINE, quantity: 4, subtotalMinor: 15_600 });
    expect(estimate.computedMinor).toBe(15_600);
    expect(estimate.effectiveMinor).toBe(16_100);
  });

  it('prices a Theme product at the combination it names, else at its own (TASK-294)', async () => {
    const named = await service().estimate(
      snapshot({ themeProductIds: [WINE], themeVariants: new Map([[WINE, MAGNUM]]) }),
      null,
      null,
    );
    expect(named.lines[0]).toMatchObject({ refId: WINE, subtotalMinor: 7_500 });

    const archived = await service().estimate(
      snapshot({ themeProductIds: [WINE], themeVariants: new Map([[WINE, 'gone']]) }),
      null,
      null,
    );
    expect(archived.lines[0]).toMatchObject({ refId: WINE, subtotalMinor: 3_900 });
  });

  it('lets an unexpected product failure through rather than pricing around it', async () => {
    await expect(
      service({ failProduct: true }).estimate(snapshot({ themeProductIds: [WINE] }), null, null),
    ).rejects.toThrow('database down');
  });
});
