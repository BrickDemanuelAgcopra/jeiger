/**
 * `BIZ-3`'s Theme search and the product presenters.
 *
 * TASK-020's fourth acceptance criterion. The *matching* is SQL and belongs to
 * the integration suite — a Postgres trigram operator is not a thing a fake can
 * honestly stand in for. What is asserted here is everything around it that
 * would fail silently:
 *
 * - **`hasMore` is measured, not inferred.** One extra row is fetched and
 *   dropped. A `hasMore` computed as "the page was full" is wrong exactly once
 *   per search — on the last page — which is the page an infinite scroll stops
 *   on, so the bug is invisible until the feed will not stop scrolling.
 * - **The card is the card.** `HOME-2` names three things on it, and the first
 *   image is the one the masonry renders. A product with none is legitimate.
 * - **The public projection drops the moderation note**, which is an
 *   administrator's words to an owner about a rejection.
 *
 * The visibility rule — live products of published businesses only — is
 * enforced in the `WHERE` clause, so it is asserted against a real database in
 * `business.integration.test.ts` rather than against a fake that would simply
 * return whatever it was handed.
 */

import { describe, expect, it } from 'vitest';

import { ProductSearchService } from '../../../src/modules/business/products/product-search.service.js';
import {
  toProductResponse,
  toProductSummary,
  toPublicProductResponse,
} from '../../../src/modules/business/products/product.presenter.js';
import { FakeProductStore, MEDIA, OTHER_MEDIA, productRow } from './support/product-fakes.js';

function hit(overrides: Record<string, unknown> = {}) {
  return {
    id: 'p1',
    businessId: 'b1',
    businessName: "Joe's Bakery",
    slug: 'house-blend',
    name: 'House Blend',
    priceMinor: '1999',
    currency: 'GBP',
    images: [MEDIA, OTHER_MEDIA],
    stockStatus: 'in_stock',
    featured: false,
    ...overrides,
  };
}

function build(rows: Record<string, unknown>[]) {
  const store = new FakeProductStore();
  store.searchRows = rows;
  return { store, search: new ProductSearchService(store as never) };
}

describe('paging', () => {
  it('reports `hasMore` from a row it fetched and dropped', async () => {
    const { search } = build([hit({ id: 'a' }), hit({ id: 'b' }), hit({ id: 'c' })]);

    const result = await search.search({ limit: 2 });

    expect(result.items.map((item) => item.id)).toEqual(['a', 'b']);
    expect(result.hasMore).toBe(true);
  });

  it('reports no more on a page that is exactly full', async () => {
    // The case a "was the page full?" implementation gets wrong.
    const { search } = build([hit({ id: 'a' }), hit({ id: 'b' })]);

    const result = await search.search({ limit: 2 });

    expect(result.items).toHaveLength(2);
    expect(result.hasMore).toBe(false);
  });

  it('answers an empty catalogue without a cursor', async () => {
    const { search } = build([]);

    expect(await search.search({})).toEqual({ items: [], hasMore: false });
  });

  it('asks the store for one more row than the caller wanted', async () => {
    const store = new FakeProductStore();
    let asked = 0;
    store.search = async (_query, limit) => {
      asked = limit;
      return [];
    };

    await new ProductSearchService(store as never).search({ limit: 24 });

    expect(asked).toBe(25);
  });
});

describe('the card', () => {
  it('carries the three things `HOME-2` names, plus what the feed ranks on', async () => {
    const { search } = build([hit()]);

    const [card] = (await search.search({})).items;

    expect(card).toEqual({
      id: 'p1',
      businessId: 'b1',
      businessName: "Joe's Bakery",
      slug: 'house-blend',
      name: 'House Blend',
      priceMinor: 1999,
      currency: 'GBP',
      imageId: MEDIA,
      stockStatus: 'in_stock',
      featured: false,
    });
  });

  it('renders the first image, in card order rather than upload order', () => {
    expect(toProductSummary(hit({ images: [OTHER_MEDIA, MEDIA] }) as never).imageId).toBe(
      OTHER_MEDIA,
    );
  });

  it('leaves a product with no photo with a null image rather than dropping it', () => {
    // Legitimate; P23 filters the masonry on it, and the Theme picker does not.
    expect(toProductSummary(hit({ images: [] }) as never).imageId).toBe(null);
  });

  it('carries the price as an integer, never a string', () => {
    expect(toProductSummary(hit({ priceMinor: '3500' }) as never).priceMinor).toBe(3500);
    expect(toProductSummary(hit({ priceMinor: null }) as never).priceMinor).toBe(null);
  });
});

describe('projections', () => {
  it('gives an owner the moderation note', () => {
    const row = productRow({ status: 'rejected', moderationNote: 'The photo is a stock image.' });

    expect(toProductResponse(row).moderationNote).toBe('The photo is a stock image.');
  });

  it('does not give the public one', () => {
    const row = productRow({ status: 'rejected', moderationNote: 'The photo is a stock image.' });

    expect(toPublicProductResponse(row)).not.toHaveProperty('moderationNote');
  });

  it('serialises timestamps as ISO strings, like every other response', () => {
    const response = toProductResponse(productRow());

    expect(response.createdAt).toBe('2026-06-01T00:00:00.000Z');
  });
});
