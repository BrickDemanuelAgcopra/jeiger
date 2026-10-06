/**
 * P84b · `BIZ-6`'s "AI snippet" and §9's "popular offerings" on a result card.
 *
 * The contract `SearchResultCardSchema` has carried since P21 — *"the
 * generated summary will replace the contents of this field rather than add a
 * second one"* — finally has an implementation, and these are the four things
 * that could go wrong with it: replacing a card that has no digest, losing the
 * matched fragments on a partial digest, reading a store once per card instead
 * of once per page, and failing a search because a decoration could not be
 * read.
 */

import { describe, expect, it } from 'vitest';
import type { BusinessDigest, SearchResultCard } from '@jeiger/contracts';

import { decorateWithDigests } from '../../../src/modules/search/query/digest-decorator.js';

const BUSINESS = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const PRODUCT = '33333333-3333-4333-8333-333333333333';

function card(overrides: Partial<SearchResultCard> = {}): SearchResultCard {
  return {
    entityType: 'business',
    id: BUSINESS,
    slug: 'joes-pizzeria',
    name: "Joe's Pizzeria",
    description: null,
    snippet: ['wood-fired <em>pizza</em>'],
    categories: [],
    tags: [],
    badges: [],
    highlights: [],
    rating: 4.5,
    reviewCount: 40,
    imageIds: [],
    coordinates: null,
    locationId: null,
    distanceKm: null,
    sponsored: false,
    business: {
      priceLevel: 2,
      openState: null,
      venueCapable: false,
      venueCapacity: null,
      claimed: true,
      verified: false,
      popularOfferings: [],
      certifiedPrograms: [],
    },
    ...overrides,
  } as SearchResultCard;
}

function digest(overrides: Partial<BusinessDigest> = {}): BusinessDigest {
  return {
    summary: 'A wood-fired pizzeria regulars keep coming back to.',
    highlights: [],
    offerings: [
      { productId: PRODUCT, name: 'Margherita', why: 'Named in most reviews.' },
      { productId: OTHER, name: 'Garlic bread', why: 'Ordered with everything.' },
    ],
    generatedAt: '2026-09-20T10:00:00.000Z',
    ...overrides,
  };
}

/** A port that records what it was asked, which is half of what is asserted. */
function port(found: Map<string, BusinessDigest>) {
  const asked: string[][] = [];
  return {
    asked,
    digestsFor: async (ids: readonly string[]) => {
      asked.push([...ids]);
      return found;
    },
  };
}

describe('decorateWithDigests', () => {
  it('replaces the matched fragments with the generated summary', async () => {
    const digests = port(new Map([[BUSINESS, digest()]]));
    const [decorated] = await decorateWithDigests([card()], digests);

    expect(decorated?.snippet).toEqual(['A wood-fired pizzeria regulars keep coming back to.']);
    expect(decorated?.business?.popularOfferings).toEqual(['Margherita', 'Garlic bread']);
  });

  it('asks once for the whole page, never once per card', async () => {
    // `toResultCard`'s property is that a hit becomes a card with no second
    // read of any store; one batched call for twenty cards keeps a page of
    // results one request rather than twenty-one.
    const digests = port(new Map());
    await decorateWithDigests([card(), card({ id: OTHER }), card({ id: PRODUCT })], digests);

    expect(digests.asked).toEqual([[BUSINESS, OTHER, PRODUCT]]);
  });

  it('keeps the matched fragments on a digest with no summary', async () => {
    // The three parts fail independently. A card whose snippet went empty
    // where it used to explain the match is a regression, not a feature.
    const digests = port(new Map([[BUSINESS, digest({ summary: null })]]));
    const [decorated] = await decorateWithDigests([card()], digests);

    expect(decorated?.snippet).toEqual(['wood-fired <em>pizza</em>']);
    expect(decorated?.business?.popularOfferings).toEqual(['Margherita', 'Garlic bread']);
  });

  it('leaves a card with no digest exactly as it was', async () => {
    const digests = port(new Map());
    const original = card();
    const [decorated] = await decorateWithDigests([original], digests);

    expect(decorated).toEqual(original);
  });

  it('asks nothing about a page with no business on it', async () => {
    const digests = port(new Map());
    const product = card({ entityType: 'product', business: undefined });

    expect(await decorateWithDigests([product], digests)).toEqual([product]);
    expect(digests.asked).toEqual([]);
  });

  it('decorates nothing when the owning module is absent from this process', async () => {
    // `test/composition-roots.test.ts` allows a search graph built without
    // `BusinessModule`. A card without its snippet is a card.
    const original = card();
    expect(await decorateWithDigests([original], null)).toEqual([original]);
    expect(await decorateWithDigests([original], undefined)).toEqual([original]);
  });

  it('does not mutate the cards it was given', async () => {
    // The caller built a sponsored list separately and may hold the same card.
    const digests = port(new Map([[BUSINESS, digest()]]));
    const original = card();
    const snapshot = structuredClone(original);

    await decorateWithDigests([original], digests);

    expect(original).toEqual(snapshot);
  });
});
