/**
 * The two document sources this module registers into `SearchDocumentRegistry`
 * (PDD §11, `BIZ-6`, `BIZ-3`).
 *
 * These are the files that decide what search *knows* about a listing and a
 * product, so what they get wrong is invisible: a filter that never matches, a
 * suspended business that keeps answering searches, a card with no hours.
 *
 * - **`load` answering `null` is the delete path.** Only a `published` listing
 *   and an `active` product on a published listing belong in the index; every
 *   other state has to leave. A suspended business still in results would be an
 *   enforcement action that did not take effect.
 * - **Opening hours are expanded, not evaluated.** The document carries
 *   concrete UTC intervals, so the query can ask "open now" as a `term` on an
 *   instant without any per-document time-zone arithmetic. A listing whose zone
 *   is unknown gets *no* windows, because guessing UTC would report a Sydney
 *   restaurant shut to everybody.
 * - **Attributes land where the query builder looks for them**, keyed by option
 *   *key* rather than option id.
 * - **`load` answers positionally.** A shorter array would misalign every
 *   document after a missing one, which is a silent corruption of the index.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { EMPTY_AGGREGATE, type VisibleAggregate } from '@jeiger/contracts';

import { SearchDocumentRegistry } from '../../../src/modules/search/index/document-source.registry.js';
import { BusinessSearchContributor } from '../../../src/modules/business/search/business-search.contributor.js';
import { ProductSearchContributor } from '../../../src/modules/business/search/product-search.contributor.js';
import type { BusinessBadgeService } from '../../../src/modules/business/badges/business-badge.service.js';
import type { BusinessStore } from '../../../src/modules/business/business.store.js';
import type { HoursService } from '../../../src/modules/business/hours/hours.service.js';
import type { ProductStore } from '../../../src/modules/business/products/product.store.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import type { LocationService } from '../../../src/modules/geo/locations/location.service.js';
import type { AttributeService } from '../../../src/modules/taxonomy/attributes/attribute.service.js';
import type { CategoryService } from '../../../src/modules/taxonomy/categories/category.service.js';
import {
  ATTRIBUTE,
  BUSINESS,
  businessRow,
  fakeConfig,
  FakeBusinessStore,
  FakeLocationService,
  LOCATION,
  OTHER_BUSINESS,
  RESTAURANT,
} from './support/fakes.js';
import { productRow, FakeProductStore, PRODUCT } from './support/product-fakes.js';

/** The taxonomy, with one filterable multi-select and one display-only field. */
const attributeService = {
  tree: async () => [
    {
      attributes: [
        {
          id: ATTRIBUTE,
          filterMapping: { field: 'payment', kind: 'terms', control: 'checkbox', position: 0 },
          options: [
            { id: 'option-cash', key: 'cash' },
            { id: 'option-card', key: 'card' },
          ],
        },
      ],
    },
  ],
} as unknown as AttributeService;

const categoryService = {
  get: async (id: string) => ({ id, slug: 'restaurants', name: 'Restaurants' }),
} as unknown as CategoryService;

const badgeService = {
  badgesForMany: async (rows: readonly unknown[]) => rows.map(() => ['claimed']),
} as unknown as BusinessBadgeService;

/** An `HoursService` whose schedule and zone the test dictates. */
function hoursService(
  schedule: { weekly: Record<string, unknown>; closures: unknown[] },
  timezone: string | null = 'Europe/London',
): HoursService {
  return {
    scheduleOf: async () => ({
      schedule: { special: [], holidays: [], ...schedule },
      timezone,
    }),
  } as unknown as HoursService;
}

/**
 * A `REVIEW_AGGREGATE_LOOKUP` that answers whatever a test seeded.
 *
 * The port is two methods and no reads in production too, so the double is the
 * whole of it. `EMPTY_AGGREGATE` for anything unseeded — an entity nobody has
 * reviewed, which is every entity in most of these tests.
 */
class FakeReviewAggregates {
  readonly byId = new Map<string, VisibleAggregate>();

  async aggregateFor(_entityType: string, entityId: string): Promise<VisibleAggregate> {
    return this.byId.get(entityId) ?? EMPTY_AGGREGATE;
  }

  async aggregatesFor(
    _entityType: string,
    entityIds: readonly string[],
  ): Promise<Map<string, VisibleAggregate>> {
    return new Map(
      entityIds
        .filter((id) => this.byId.has(id))
        .map((id) => [id, this.byId.get(id) as VisibleAggregate]),
    );
  }
}

const OPEN_NINE_TO_FIVE = {
  weekly: Object.fromEntries(
    [0, 1, 2, 3, 4, 5, 6].map((day) => [String(day), [{ opens: '09:00', closes: '17:00' }]]),
  ),
  closures: [],
};

describe('BusinessSearchContributor', () => {
  let store: FakeBusinessStore;
  let registry: SearchDocumentRegistry;

  let ratings: FakeReviewAggregates;

  const build = (hours = hoursService(OPEN_NINE_TO_FIVE)): BusinessSearchContributor =>
    new BusinessSearchContributor(
      registry,
      store as unknown as BusinessStore,
      hours,
      badgeService,
      categoryService,
      attributeService,
      new FakeLocationService() as unknown as LocationService,
      fakeConfig() as unknown as ConfigStore,
      ratings as never,
    );

  beforeEach(() => {
    store = new FakeBusinessStore();
    registry = new SearchDocumentRegistry();
    ratings = new FakeReviewAggregates();
  });

  it('registers itself for the business index', () => {
    build().onModuleInit();
    expect(registry.registered()).toEqual(['business']);
  });

  it('builds a document for a published listing', async () => {
    store.put(
      businessRow({
        id: BUSINESS,
        status: 'published',
        specialties: ['gluten-free'],
        highlights: ['dog_friendly'],
        priceLevel: 2,
        locationId: LOCATION,
        claimedAt: new Date('2026-06-01T00:00:00Z'),
      }),
    );
    store.pins.set(BUSINESS, { latitude: 51.5, longitude: -0.12 });
    store.categories.set(BUSINESS, [
      { businessId: BUSINESS, categoryId: RESTAURANT, isPrimary: true, createdAt: new Date() },
    ] as never);

    const [document] = await build().load([BUSINESS]);

    expect(document).toMatchObject({
      id: BUSINESS,
      entityType: 'business',
      searchable: true,
      // Specialties and highlights are findable text that is not the name and
      // not the body.
      keywords: ['gluten-free', 'dog_friendly'],
      categorySlugs: ['restaurants'],
      categoryLabels: ['Restaurants'],
      location: { lat: 51.5, lon: -0.12 },
      region: 'GB',
      city: 'London',
      badges: ['claimed'],
      priceLevel: 2,
      claimed: true,
      // An unreviewed listing. `EMPTY_AGGREGATE`, not a fabricated zero.
      rating: null,
      reviewCount: 0,
    });
  });

  it('carries REV-1’s aggregate, with the display threshold already applied', async () => {
    // The port applies `review.min_reviews_for_display`, so `minRating` and the
    // rating sort cannot rank by an average the card is withholding — a rating
    // hidden on a business page and showing on its own result card would be one
    // number disagreeing with itself in public.
    store.put(businessRow({ id: BUSINESS, status: 'published', locationId: LOCATION }));
    ratings.byId.set(BUSINESS, { rating: 4.3, reviewCount: 7, displayed: true });

    const [document] = await build().load([BUSINESS]);
    expect(document).toMatchObject({ rating: 4.3, reviewCount: 7 });
  });

  it('indexes the honest count with no average for a listing below the threshold', async () => {
    store.put(businessRow({ id: BUSINESS, status: 'published', locationId: LOCATION }));
    ratings.byId.set(BUSINESS, { rating: null, reviewCount: 2, displayed: false });

    const [document] = await build().load([BUSINESS]);
    expect(document).toMatchObject({ rating: null, reviewCount: 2 });
  });

  it.each(['draft', 'pending', 'suspended', 'removed'] as const)(
    'answers null for a %s listing',
    async (status) => {
      // A suspended business still answering searches would be an enforcement
      // action that did not take effect.
      store.put(businessRow({ id: BUSINESS, status }));
      expect(await build().load([BUSINESS])).toEqual([null]);
    },
  );

  it('answers positionally, so a missing listing does not shift the rest', async () => {
    store.put(businessRow({ id: OTHER_BUSINESS, status: 'published' }));

    const documents = await build().load([BUSINESS, OTHER_BUSINESS]);

    expect(documents).toHaveLength(2);
    expect(documents[0]).toBeNull();
    expect(documents[1]?.id).toBe(OTHER_BUSINESS);
  });

  it('expands the schedule into instants a term query can match', async () => {
    store.put(businessRow({ id: BUSINESS, status: 'published' }));

    const [document] = await build().load([BUSINESS]);

    expect(document?.openWindows?.length).toBeGreaterThan(10);
    expect(document?.openWindowsUntil).not.toBeNull();
    for (const window of document?.openWindows ?? []) {
      expect(Date.parse(window.gte)).toBeLessThan(Date.parse(window.lt));
    }
  });

  it('starts the horizon a day early, so an overnight window covering now is present', async () => {
    // `openingWindows` returns openings that *start* on each date, and an
    // overnight shift belongs to the evening it opened.
    store.put(businessRow({ id: BUSINESS, status: 'published' }));
    const nightly = {
      weekly: Object.fromEntries(
        [0, 1, 2, 3, 4, 5, 6].map((day) => [String(day), [{ opens: '20:00', closes: '03:00' }]]),
      ),
      closures: [],
    };

    const [document] = await build(hoursService(nightly)).load([BUSINESS]);
    const earliest = Math.min(
      ...(document?.openWindows ?? []).map((window) => Date.parse(window.gte)),
    );

    expect(earliest).toBeLessThan(Date.now());
  });

  it('writes no windows when the time zone is unknown', async () => {
    // "Hours unknown" on the card. Guessing UTC would report a Sydney
    // restaurant shut to everybody.
    store.put(businessRow({ id: BUSINESS, status: 'published' }));

    const [document] = await build(hoursService(OPEN_NINE_TO_FIVE, null)).load([BUSINESS]);

    expect(document?.openWindows).toEqual([]);
    expect(document?.openWindowsUntil).toBeNull();
  });

  it('carries the closures beside the windows, not inside them', async () => {
    // `openingWindows` drops a closed date entirely, so without these the card
    // could not tell "closed today" from "closed for good".
    store.put(businessRow({ id: BUSINESS, status: 'published' }));
    const closed = {
      ...OPEN_NINE_TO_FIVE,
      closures: [
        { kind: 'temporary', startsOn: '2026-09-08', endsOn: '2026-09-09' },
        { kind: 'permanent', startsOn: '2027-01-01', endsOn: null },
      ],
    };

    const [document] = await build(hoursService(closed)).load([BUSINESS]);

    expect(document?.permanentlyClosedFrom).toBe('2027-01-01');
    expect(document?.temporaryClosures).toEqual([
      // The exclusive bound is the day *after* the last closed day.
      { gte: '2026-09-08T00:00:00.000Z', lt: '2026-09-10T00:00:00.000Z' },
    ]);
  });

  it('gives an open-ended closure a far bound rather than none', async () => {
    // A `date_range` with no upper bound and one with an upper bound of
    // "forever" are the same thing to a `term` query, and only one is
    // expressible.
    store.put(businessRow({ id: BUSINESS, status: 'published' }));
    const closed = {
      ...OPEN_NINE_TO_FIVE,
      closures: [{ kind: 'temporary', startsOn: '2026-09-08', endsOn: null }],
    };

    const [document] = await build(hoursService(closed)).load([BUSINESS]);

    expect(document?.temporaryClosures?.[0]?.lt).toBe('9999-12-31T00:00:00.000Z');
  });

  it('indexes an attribute answer under its option key', async () => {
    // The row stores ids so a rename does not unset it; a URL carries keys so a
    // link is readable and survives a rebuilt catalogue.
    store.put(businessRow({ id: BUSINESS, status: 'published' }));
    store.attributes.set(BUSINESS, [{ attributeId: ATTRIBUTE, value: ['option-card'] }]);

    const [document] = await build().load([BUSINESS]);

    expect(document?.attributes.terms).toEqual({ payment: ['card'] });
  });

  it('walks every listing, in a stable order', async () => {
    store.put(businessRow({ id: BUSINESS, status: 'published' }));
    store.put(businessRow({ id: OTHER_BUSINESS, status: 'draft' }));
    const contributor = build();
    contributor.onModuleInit();

    // Every status, because deciding what belongs in the index is `load`'s job:
    // a scan that filtered would leave a listing that *left* the index with
    // nothing to notice it.
    const page = await registry.sourceFor('business')?.scan(null, 10);
    expect(page?.ids.toSorted()).toEqual([BUSINESS, OTHER_BUSINESS].toSorted());
    expect(page?.cursor).toBeNull();
  });
});

describe('ProductSearchContributor', () => {
  let products: FakeProductStore;
  let businesses: FakeBusinessStore;
  let registry: SearchDocumentRegistry;

  let ratings: FakeReviewAggregates;

  const build = (): ProductSearchContributor =>
    new ProductSearchContributor(
      registry,
      products as unknown as ProductStore,
      businesses as unknown as BusinessStore,
      categoryService,
      new FakeLocationService() as unknown as LocationService,
      ratings as never,
    );

  beforeEach(() => {
    products = new FakeProductStore();
    businesses = new FakeBusinessStore();
    registry = new SearchDocumentRegistry();
    ratings = new FakeReviewAggregates();
    businesses.put(businessRow({ id: BUSINESS, status: 'published', locationId: LOCATION }));
    businesses.pins.set(BUSINESS, { latitude: 51.5, longitude: -0.12 });
  });

  it('builds a document that inherits its listing’s place', async () => {
    // A product has no address; inheriting the listing's is what makes
    // "products near me" work at all.
    products.put(
      productRow({ id: PRODUCT, businessId: BUSINESS, status: 'active', tags: ['tea'] }),
    );

    const [document] = await build().load([PRODUCT]);

    expect(document).toMatchObject({
      entityType: 'product',
      businessId: BUSINESS,
      businessName: "Joe's Bakery",
      // The business's name is findable text, so "sourdough at Joe's" finds
      // the product as well as the shop.
      keywords: ["Joe's Bakery"],
      tags: ['tea'],
      location: { lat: 51.5, lon: -0.12 },
      region: 'GB',
      city: 'London',
      // `bigint` reaches the driver as a string; the index wants a number, and
      // the conversion happens once.
      priceMinor: 1999,
    });
  });

  it.each(['draft', 'pending', 'rejected', 'archived'] as const)(
    'answers null for a %s product',
    async (status) => {
      products.put(productRow({ id: PRODUCT, businessId: BUSINESS, status }));
      expect(await build().load([PRODUCT])).toEqual([null]);
    },
  );

  it('carries the product’s own aggregate, threshold already applied', async () => {
    products.put(productRow({ id: PRODUCT, businessId: BUSINESS, status: 'active' }));
    ratings.byId.set(PRODUCT, { rating: 4.8, reviewCount: 12, displayed: true });

    const [document] = await build().load([PRODUCT]);
    expect(document).toMatchObject({ rating: 4.8, reviewCount: 12 });
  });

  it('answers null for a live product on a listing that is not published', async () => {
    // A live product on a suspended listing would be a Trust & Safety action
    // search quietly undid.
    businesses.put(businessRow({ id: BUSINESS, status: 'suspended' }));
    products.put(productRow({ id: PRODUCT, businessId: BUSINESS, status: 'active' }));

    expect(await build().load([PRODUCT])).toEqual([null]);
  });

  it('carries empty attribute buckets, so the document shape is uniform', async () => {
    // `TAX-3`'s families describe a *place*, and `business_attribute_values` is
    // keyed by business — so a filter simply matches nothing rather than the
    // mapping differing per index.
    products.put(productRow({ id: PRODUCT, businessId: BUSINESS, status: 'active' }));

    const [document] = await build().load([PRODUCT]);

    expect(document?.attributes).toEqual({ bool: {}, terms: {}, number: {} });
  });

  it('registers itself for the product index', () => {
    build().onModuleInit();
    expect(registry.registered()).toEqual(['product']);
  });
});
