/**
 * `ProductSearchContributor` — the registration and the degraded reads
 * (`SRCH-1`). `search-contributors.test.ts` covers the document shape; this
 * file adds the scan's cursor, a page with no live products, a product whose
 * listing is not indexed, a category or place that cannot be read, and an
 * unpriced product with no pin.
 */

import { describe, expect, it } from 'vitest';

import { ProductSearchContributor } from '../../../src/modules/business/search/product-search.contributor.js';
import { BUSINESS, businessRow } from './support/fakes.js';
import { PRODUCT, productRow } from './support/product-fakes.js';

interface Registration {
  index: string;
  load: (ids: readonly string[]) => Promise<unknown[]>;
  scan: (cursor: string | null, size: number) => Promise<{ ids: string[]; cursor: string | null }>;
}

function contributor(options: {
  products?: ReturnType<typeof productRow>[];
  listing?: ReturnType<typeof businessRow> | null;
  scanIds?: string[];
  categoryFails?: boolean;
  placeFails?: boolean;
}) {
  const registered: Registration[] = [];
  const instance = new ProductSearchContributor(
    { register: (entry: Registration) => registered.push(entry) } as never,
    {
      findManyByIds: async () => new Map((options.products ?? []).map((row) => [row.id, row])),
      scanIds: async () => options.scanIds ?? [],
    } as never,
    {
      findManyWithPins: async () =>
        options.listing === null
          ? new Map()
          : new Map([[BUSINESS, { row: options.listing ?? businessRow(), coordinates: null }]]),
    } as never,
    {
      get: async (id: string) => {
        if (options.categoryFails === true) throw new Error('no such category');
        return { id, slug: 'coffee', name: 'Coffee' };
      },
    } as never,
    {
      ancestors: async (id: string) => {
        if (options.placeFails === true) throw new Error('geo down');
        return [
          { id: 'gb', kind: 'country', code: 'GB', name: 'UK' },
          { id, kind: 'region', code: null, name: 'Somewhere' },
        ];
      },
    } as never,
    { aggregatesFor: async () => new Map() } as never,
  );
  instance.onModuleInit();
  return registered[0]!;
}

describe('registration and scan', () => {
  it('registers the product index and ends the walk on a short page', async () => {
    const full = contributor({ scanIds: ['a', 'b'] });
    expect(full.index).toBe('product');
    expect(await full.scan(null, 2)).toEqual({ ids: ['a', 'b'], cursor: 'b' });

    const short = contributor({ scanIds: ['a'] });
    expect(await short.scan('x', 2)).toEqual({ ids: ['a'], cursor: null });

    const empty = contributor({ scanIds: [] });
    expect(await empty.scan('x', 0)).toEqual({ ids: [], cursor: null });
  });
});

describe('load', () => {
  it('answers nothing for no ids and a deletion for each id with no live product', async () => {
    const reg = contributor({ products: [productRow({ status: 'draft' })] });
    expect(await reg.load([])).toEqual([]);
    expect(await reg.load([PRODUCT, 'missing'])).toEqual([null, null]);
  });

  it('deletes a live product whose listing is missing or not indexed', async () => {
    expect(await contributor({ products: [productRow()], listing: null }).load([PRODUCT])).toEqual([
      null,
    ]);
    expect(
      await contributor({
        products: [productRow()],
        listing: businessRow({ status: 'draft' }),
      }).load([PRODUCT]),
    ).toEqual([null]);
  });

  it('indexes an uncategorised, unpriced product on a listing with no place or pin', async () => {
    const [document] = (await contributor({
      products: [productRow({ categoryId: null, priceMinor: null })],
    }).load([PRODUCT])) as Record<string, unknown>[];
    expect(document).toMatchObject({
      categoryIds: [],
      location: null,
      locationPath: [],
      region: null,
      priceMinor: null,
    });
  });

  it('drops a category it cannot read and keeps the place id when the tree is down', async () => {
    const [document] = (await contributor({
      products: [productRow({ categoryId: 'c' })],
      listing: businessRow({ locationId: 'loc' }),
      categoryFails: true,
      placeFails: true,
    }).load([PRODUCT])) as Record<string, unknown>[];
    expect(document).toMatchObject({
      categoryIds: [],
      locationPath: ['loc'],
      region: null,
      city: null,
    });
  });

  it('reads a place with a country but no city', async () => {
    const [document] = (await contributor({
      products: [productRow({ categoryId: 'c' })],
      listing: businessRow({ locationId: 'loc' }),
    }).load([PRODUCT])) as Record<string, unknown>[];
    expect(document).toMatchObject({
      categoryIds: ['c'],
      categorySlugs: ['coffee'],
      region: 'GB',
      city: null,
      locationPath: ['gb', 'loc'],
    });
  });
});
