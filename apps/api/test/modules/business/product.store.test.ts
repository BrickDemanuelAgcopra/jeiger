/**
 * `ProductStore` — the row → domain mapping and the branches around its SQL.
 *
 * The statements run against PostgreSQL in `products.integration.test.ts`.
 * Here: a miss is `undefined`, an empty batch never reaches the database, a
 * counter reads `0` when the aggregate came back empty, `LIKE` wildcards in
 * caller text are escaped, `toMinor` refuses a value it cannot represent
 * exactly, and the daily roll-up binds the counters in the column order.
 */

import { describe, expect, it } from 'vitest';

import { PRODUCT_COUNTER_FIELDS } from '../../../src/modules/business/products/product.constants.js';
import { ProductStore, toMinor } from '../../../src/modules/business/products/product.store.js';
import { BUSINESS } from './support/fakes.js';
import { PRODUCT, productRow } from './support/product-fakes.js';
import { recordingManager, sequence, type RecordingOptions } from './support/recording-manager.js';

function store(options: RecordingOptions = {}) {
  const h = recordingManager(options);
  return { ...h, store: new ProductStore(h.dataSource) };
}

const counts = {
  likes: 1,
  wishlists: 2,
  rates: 3,
  gifts: 4,
  createEvents: 5,
  shares: 6,
  visits: 7,
};

describe('reading products', () => {
  it('answers undefined for a miss by id or slug', async () => {
    const miss = store();
    expect(await miss.store.findById(PRODUCT)).toBeUndefined();
    expect(await miss.store.findBySlug(BUSINESS, 'x')).toBeUndefined();

    const row = productRow();
    const hit = store({ answers: { findOne: row } });
    expect(await hit.store.findById(PRODUCT, hit.manager)).toBe(row);
    expect(await hit.store.findBySlug(BUSINESS, 'house-blend')).toBe(row);
  });

  it('says a slug is taken only when a row came back', async () => {
    const taken = store({ query: [[{ id: PRODUCT }]] });
    expect(await taken.store.slugTaken(BUSINESS, 's')).toBe(true);
    expect(taken.callsOf('query')[0]?.args[1]).toEqual([BUSINESS, 's', null]);
    const free = store({ query: [[]] });
    expect(await free.store.slugTaken(BUSINESS, 's', PRODUCT)).toBe(false);
  });

  it('keys a batch by id and never reads for an empty one', async () => {
    const h = store({ answers: { find: [productRow()] } });
    expect((await h.store.findManyByIds([])).size).toBe(0);
    expect(h.calls).toEqual([]);
    expect((await h.store.findManyByIds([PRODUCT])).get(PRODUCT)?.slug).toBe('house-blend');
  });

  it('walks ids from the start and after a cursor', async () => {
    const h = store({ answers: { getRawMany: [{ id: 'a' }] } });
    expect(await h.store.scanIds(null, 10)).toEqual(['a']);
    await h.store.scanIds('a', 10);
    expect(h.callsOf('where').map((call) => call.args[0])).toEqual([
      '1 = 1',
      'product.id > :after',
    ]);
  });
});

describe('counts', () => {
  it('reads the text aggregates as numbers, and zero when empty', async () => {
    const h = store({ query: [[{ count: '12' }], [], [{ count: '2' }], []] });
    expect(await h.store.countForBusiness(BUSINESS)).toBe(12);
    expect(await h.store.countForBusiness(BUSINESS)).toBe(0);
    expect(await h.store.countFeatured(BUSINESS)).toBe(2);
    expect(await h.store.countFeatured(BUSINESS, PRODUCT)).toBe(0);
    expect(h.callsOf('query')[2]?.args[1]).toEqual([BUSINESS, null]);
    expect(h.callsOf('query')[3]?.args[1]).toEqual([BUSINESS, PRODUCT]);
  });

  it('counts the rows the un-feature CTE returned', async () => {
    const h = store({ query: [[{ id: 'a' }, { id: 'b' }]] });
    expect(await h.store.clearFeatured(BUSINESS)).toBe(2);
  });
});

describe('writing products', () => {
  it('inserts, and updates then re-reads', async () => {
    const h = store({ answers: { findOne: sequence(productRow({ name: 'New' }), null) } });
    expect(
      await h.store.insert({ businessId: BUSINESS, slug: 's', name: 'n', currency: 'GBP' }),
    ).toMatchObject({ slug: 's' });
    expect((await h.store.update(PRODUCT, { name: 'New' }))?.name).toBe('New');
    expect(await h.store.update(PRODUCT, { name: 'Gone' })).toBeUndefined();
  });
});

describe('pages', () => {
  it('narrows the public page only by what was asked', async () => {
    const bare = store({ answers: { getMany: [productRow()] } });
    expect(await bare.store.publicPage({ after: null, limit: 5 })).toHaveLength(1);
    expect(bare.callsOf('andWhere')).toHaveLength(0);

    const all = store();
    await all.store.publicPage({
      after: 'a',
      limit: 5,
      ids: [PRODUCT],
      businessId: BUSINESS,
      categoryId: 'c',
    });
    expect(all.callsOf('andWhere').map((call) => call.args[1])).toEqual([
      { ids: [PRODUCT] },
      { after: 'a' },
      { businessId: BUSINESS },
      { categoryId: 'c' },
    ]);
  });

  it('narrows the dashboard list per filter and escapes LIKE wildcards', async () => {
    const bare = store({ answers: { getManyAndCount: [[productRow()], 1] } });
    expect((await bare.store.list({ limit: 5, offset: 0 })).total).toBe(1);
    expect(bare.callsOf('andWhere')).toHaveLength(0);

    const all = store();
    await all.store.list({
      businessId: BUSINESS,
      status: 'active',
      featured: true,
      categoryId: 'c',
      query: '50%_off\\',
      limit: 5,
      offset: 0,
    });
    const params = all.callsOf('andWhere').map((call) => call.args[1]);
    expect(params).toHaveLength(5);
    expect(params.at(-1)).toEqual({ pattern: '%50\\%\\_off\\\\%' });
  });

  it('binds absent search criteria as null and escapes the text', async () => {
    const rows = [{ id: PRODUCT }];
    const bare = store({ query: [rows] });
    expect(await bare.store.search({}, 10, 0)).toBe(rows);
    expect(((bare.callsOf('query')[0]?.args[1] as unknown[] | undefined) ?? []).slice(2)).toEqual([
      null,
      null,
      null,
      false,
      null,
      10,
      0,
    ]);

    const full = store();
    await full.store.search(
      { q: '100%', businessId: BUSINESS, categoryId: 'c', tags: ['a'], featuredOnly: true },
      5,
      5,
    );
    expect(((full.callsOf('query')[0]?.args[1] as unknown[] | undefined) ?? []).slice(2)).toEqual([
      BUSINESS,
      'c',
      ['a'],
      true,
      '100\\%',
      5,
      5,
    ]);

    const noTags = store();
    await noTags.store.search({ tags: [] }, 1, 0);
    expect(((noTags.callsOf('query')[0]?.args[1] as unknown[] | undefined) ?? [])[4]).toBeNull();
  });
});

describe('counters', () => {
  it('maps the totals and the day, reading a missing counter as zero', async () => {
    const stats = {
      productId: PRODUCT,
      likes: '3',
      wishlists: null,
      rates: '0',
      gifts: '1',
      createEvents: '0',
      shares: '0',
      visits: '9',
      lastAggregatedAt: new Date('2026-01-01T00:00:00Z'),
    };
    const h = store({ answers: { findOne: stats } });
    expect(await h.store.statsFor(PRODUCT)).toEqual({
      productId: PRODUCT,
      likes: 3,
      wishlists: 0,
      rates: 0,
      gifts: 1,
      createEvents: 0,
      shares: 0,
      visits: 9,
      lastAggregatedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(await h.store.dailyFor(PRODUCT, '2026-01-01')).toMatchObject({ likes: 3, visits: 9 });

    const never = store({ answers: { findOne: { ...stats, lastAggregatedAt: null } } });
    expect((await never.store.statsFor(PRODUCT))?.lastAggregatedAt).toBeNull();

    const miss = store();
    expect(await miss.store.statsFor(PRODUCT)).toBeUndefined();
    expect(await miss.store.dailyFor(PRODUCT, '2026-01-01')).toBeUndefined();
  });

  it('ensures the totals row first, then binds every counter in field order', async () => {
    const h = store();
    await h.store.applyDailyCounts(PRODUCT, '2026-01-01', counts);
    const [ensure, apply] = h.callsOf('query');
    expect(ensure?.args[1]).toEqual([PRODUCT]);
    expect(apply?.args[1]).toEqual([
      PRODUCT,
      '2026-01-01',
      ...PRODUCT_COUNTER_FIELDS.map((field) => counts[field]),
    ]);
    expect(String(apply?.args[0])).toContain('create_events = GREATEST(');
  });
});

describe('toMinor', () => {
  it('passes null through, parses a safe integer and refuses anything else', () => {
    expect(toMinor(null)).toBeNull();
    expect(toMinor('1999')).toBe(1999);
    expect(() => toMinor('9007199254740993')).toThrow(RangeError);
    expect(() => toMinor('1.5')).toThrow(RangeError);
  });
});
