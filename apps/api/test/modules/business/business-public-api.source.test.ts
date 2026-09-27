/**
 * `BusinessPublicApiSource` — the public Places API's projection (P91 · `INT-1`).
 *
 * Asserted: the page reads one row beyond the limit to know whether another
 * page exists, a listing that stopped being public between the id page and the
 * hydration is left out rather than leaked, the primary category is picked out,
 * `openNow` is `null` when the hours engine cannot say, and a product whose
 * status is not public is an invariant failure rather than a silent leak.
 */

import { describe, expect, it } from 'vitest';

import { BusinessPublicApiSource } from '../../../src/modules/business/public-api/business-public-api.source.js';
import { BUSINESS, OTHER_BUSINESS, businessRow } from './support/fakes.js';
import { OTHER_PRODUCT, PRODUCT, productRow } from './support/product-fakes.js';

const NOW = new Date('2026-06-01T12:00:00Z');

function source(options: {
  ids?: string[];
  rows?: ReturnType<typeof businessRow>[];
  categories?: { businessId: string; categoryId: string; isPrimary: boolean }[];
  products?: ReturnType<typeof productRow>[];
  open?: { state: string } | null;
}) {
  const asked: unknown[] = [];
  const businessStore = {
    publicPage: async (query: unknown) => {
      asked.push(query);
      return options.ids ?? [];
    },
    findManyWithPins: async (ids: readonly string[]) =>
      new Map(
        (options.rows ?? [])
          .filter((row) => ids.includes(row.id))
          .map((row) => [
            row.id,
            { row, coordinates: row.id === BUSINESS ? { latitude: 1, longitude: 2 } : null },
          ]),
      ),
    categoriesForMany: async () => options.categories ?? [],
  };
  const productStore = {
    publicPage: async (query: unknown) => {
      asked.push(query);
      return options.products ?? [];
    },
  };
  const hours = {
    openState: async () => (options.open === undefined ? { state: 'open' } : options.open),
    timezoneOf: async () => 'Europe/London',
  };
  return {
    asked,
    source: new BusinessPublicApiSource(
      businessStore as never,
      productStore as never,
      hours as never,
    ),
  };
}

describe('places', () => {
  it('projects one place, with its primary category and verification', async () => {
    const { source: s } = source({
      rows: [businessRow({ verifiedAt: NOW })],
      categories: [
        { businessId: BUSINESS, categoryId: 'secondary', isPrimary: false },
        { businessId: BUSINESS, categoryId: 'primary', isPrimary: true },
        { businessId: OTHER_BUSINESS, categoryId: 'elsewhere', isPrimary: true },
      ],
    });

    const place = await s.place(BUSINESS, NOW);

    expect(place).toMatchObject({
      id: BUSINESS,
      coordinates: { latitude: 1, longitude: 2 },
      categoryIds: ['secondary', 'primary'],
      primaryCategoryId: 'primary',
      timezone: 'Europe/London',
      openNow: true,
      verified: true,
    });
  });

  it('answers null for an unknown place and for one that is not public', async () => {
    expect(await source({}).source.place(BUSINESS)).toBeNull();
    expect(
      await source({ rows: [businessRow({ status: 'draft' })] }).source.place(BUSINESS, NOW),
    ).toBeNull();
  });

  it('says openNow is unknown when the hours cannot answer, and false when closed', async () => {
    const unknown = await source({ rows: [businessRow()], open: null }).source.place(BUSINESS, NOW);
    expect(unknown).toMatchObject({ openNow: null, primaryCategoryId: null, verified: false });

    const closed = await source({
      rows: [businessRow({ id: OTHER_BUSINESS })],
      open: { state: 'closed' },
    }).source.place(OTHER_BUSINESS, NOW);
    expect(closed).toMatchObject({ openNow: false, coordinates: null });
  });

  it('reads one beyond the limit and gives a cursor only when there is more', async () => {
    const more = source({
      ids: [BUSINESS, OTHER_BUSINESS],
      rows: [businessRow(), businessRow({ id: OTHER_BUSINESS })],
    });
    const page = await more.source.places({ after: null, limit: 1 }, NOW);
    expect(more.asked[0]).toEqual({ after: null, limit: 2 });
    expect(page.items.map((item) => item.id)).toEqual([BUSINESS]);
    expect(page.nextAfter).toBe(BUSINESS);

    const last = await source({ ids: [BUSINESS], rows: [businessRow()] }).source.places({
      after: null,
      limit: 5,
    });
    expect(last.nextAfter).toBeNull();

    const empty = await source({}).source.places({ after: null, limit: 5 });
    expect(empty).toEqual({ items: [], nextAfter: null });
  });
});

describe('products', () => {
  it('projects one product, and null for none', async () => {
    const found = source({ products: [productRow({ priceMinor: '250', tags: ['a'] })] });
    expect(await found.source.product(PRODUCT)).toMatchObject({
      id: PRODUCT,
      priceMinor: 250,
      tags: ['a'],
    });
    expect(found.asked[0]).toEqual({ ids: [PRODUCT], after: null, limit: 1 });
    expect(await source({}).source.product(PRODUCT)).toBeNull();
  });

  it('reads an unpriced product as null', async () => {
    const found = source({ products: [productRow({ priceMinor: null })] });
    expect((await found.source.product(PRODUCT))?.priceMinor).toBeNull();
  });

  it('pages products with a cursor only when there is more', async () => {
    const more = await source({
      products: [productRow(), productRow({ id: OTHER_PRODUCT })],
    }).source.products({ after: null, limit: 1 });
    expect(more.nextAfter).toBe(PRODUCT);

    const last = await source({ products: [productRow()] }).source.products({
      after: null,
      limit: 1,
    });
    expect(last.nextAfter).toBeNull();
  });

  it('treats a non-public status leaving the page query as an invariant failure', async () => {
    await expect(
      source({ products: [productRow({ status: 'hidden' } as never)] }).source.product(PRODUCT),
    ).rejects.toThrow(/left the public page query/);
  });
});
