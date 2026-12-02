/**
 * `ProductFeedSource` — the masonry's reads over products (`HOME-1`).
 *
 * The SQL runs in `products.integration.test.ts`; here the mapping: distance
 * converted to kilometres, an engagement sum read from text, an empty batch
 * that never reaches the database, a leaderboard ordered by a column looked up
 * from a closed table, and totals that read as zero when nothing came back.
 */

import { describe, expect, it } from 'vitest';

import { ProductFeedSource } from '../../../src/modules/business/products/product-feed.source.js';
import { BUSINESS } from './support/fakes.js';
import { PRODUCT } from './support/product-fakes.js';
import { recordingManager, type RecordingOptions } from './support/recording-manager.js';

function source(options: RecordingOptions = {}) {
  const h = recordingManager(options);
  return { ...h, source: new ProductFeedSource(h.dataSource) };
}

const CREATED = new Date('2026-01-01T00:00:00Z');

describe('candidates', () => {
  it('maps a row, converting metres and reading the engagement text', async () => {
    const h = source({
      query: [
        [
          {
            product_id: PRODUCT,
            business_id: BUSINESS,
            featured: true,
            created_at: CREATED,
            distance_m: '1500',
            image_width: 800,
            engagement: '12',
          },
          {
            product_id: 'p2',
            business_id: BUSINESS,
            featured: false,
            created_at: CREATED,
            distance_m: null,
            image_width: null,
            engagement: null,
          },
        ],
      ],
    });

    const rows = await h.source.candidates({
      anchor: { latitude: 51, longitude: -0.1, radiusKm: 5 },
      categoryId: 'c',
      limit: 50,
    });

    expect(rows).toEqual([
      {
        productId: PRODUCT,
        businessId: BUSINESS,
        featured: true,
        createdAt: CREATED,
        distanceKm: 1.5,
        imageWidth: 800,
        engagement: 12,
      },
      {
        productId: 'p2',
        businessId: BUSINESS,
        featured: false,
        createdAt: CREATED,
        distanceKm: null,
        imageWidth: null,
        engagement: 0,
      },
    ]);
    const values = h.callsOf('query')[0]?.args[1] as unknown[];
    expect([values[0], values[1], values[4], values[5], values[6]]).toEqual([
      -0.1,
      51,
      // TASK-249: the category is bound as a list (a root's whole subtree, or the one id).
      ['c'],
      5000,
      50,
    ]);
  });

  it('binds no anchor and no category as nulls', async () => {
    const h = source();
    await h.source.candidates({ anchor: null, limit: 10 });
    const values = h.callsOf('query')[0]?.args[1] as unknown[];
    expect([values[0], values[1], values[4], values[5]]).toEqual([null, null, null, null]);
  });
});

describe('cards', () => {
  it('never reads for no ids, and keys cards by product', async () => {
    const empty = source();
    expect((await empty.source.cards([])).size).toBe(0);
    expect(empty.calls).toEqual([]);

    const h = source({
      query: [
        [
          {
            product_id: PRODUCT,
            product_slug: 'blend',
            name: 'Blend',
            price_minor: '450',
            currency: 'GBP',
            stock_status: 'in_stock',
            featured: false,
            product_url: null,
            business_id: BUSINESS,
            business_name: 'Joe',
            business_slug: 'joe',
            business_website: null,
            image_id: 'img',
          },
        ],
      ],
    });
    const card = (await h.source.cards([PRODUCT])).get(PRODUCT);
    expect(card).toMatchObject({ productSlug: 'blend', priceMinor: 450, imageId: 'img' });
  });
});

describe('featured', () => {
  it('maps the page and reads the window total, zero for none', async () => {
    const h = source({
      query: [
        [
          {
            product_id: PRODUCT,
            name: 'Blend',
            price_minor: null,
            currency: 'GBP',
            status: 'active',
            created_at: CREATED,
            business_id: BUSINESS,
            business_name: 'Joe',
            total: '7',
          },
        ],
        [],
      ],
    });
    const page = await h.source.featured({ businessId: BUSINESS, limit: 5, offset: 0 });
    expect(page.total).toBe(7);
    expect(page.items[0]).toMatchObject({ productId: PRODUCT, priceMinor: null });

    const none = await h.source.featured({ limit: 5, offset: 0 });
    expect(none).toEqual({ items: [], total: 0 });
    expect(h.callsOf('query')[1]?.args[1]).toEqual([null, 5, 0]);
  });
});

describe('cardActions', () => {
  it('orders by the looked-up column and maps totals and rows', async () => {
    const h = source({
      query: [
        [
          {
            likes: '1',
            wishlists: '2',
            rates: '3',
            gifts: '4',
            create_events: '5',
            shares: '6',
            visits: '7',
            products: '8',
          },
        ],
        [
          {
            product_id: PRODUCT,
            name: 'Blend',
            status: 'active',
            featured: true,
            business_id: BUSINESS,
            business_name: 'Joe',
            likes: '1',
            wishlists: '0',
            rates: '0',
            gifts: '0',
            create_events: '2',
            shares: '0',
            visits: '3',
            last_aggregated_at: CREATED,
          },
          {
            product_id: 'p2',
            name: 'Other',
            status: 'active',
            featured: false,
            business_id: BUSINESS,
            business_name: 'Joe',
            likes: '0',
            wishlists: '0',
            rates: '0',
            gifts: '0',
            create_events: '0',
            shares: '0',
            visits: '0',
            last_aggregated_at: null,
          },
        ],
      ],
    });

    const result = await h.source.cardActions({ sortBy: 'createEvents', limit: 10 });

    expect(result.totals).toEqual({
      likes: 1,
      wishlists: 2,
      rates: 3,
      gifts: 4,
      createEvents: 5,
      shares: 6,
      visits: 7,
      products: 8,
    });
    expect(result.items[0]).toMatchObject({
      createEvents: 2,
      lastAggregatedAt: CREATED.toISOString(),
    });
    expect(result.items[1]?.lastAggregatedAt).toBeNull();
    expect(h.sql[1]).toContain('ORDER BY s.create_events DESC');
  });

  it('reads every total as zero when the aggregate came back empty', async () => {
    const h = source({ query: [[], []] });
    const result = await h.source.cardActions({ sortBy: 'likes', limit: 1 });
    expect(Object.values(result.totals).every((value) => value === 0)).toBe(true);
    expect(result.items).toEqual([]);
  });
});
