/**
 * `SearchService`, `FeaturedSlotService` and `SearchAnalyticsService` — the
 * orchestration around the pure builder (`SRCH-1`, `SRCH-3`, `SRCH-5`).
 *
 * What each block is about:
 *
 * - **`search.index_rules`** decides what is searched at all, *before* anything
 *   else happens — so `people`, which ships off, is not reachable by asking for
 *   it. A caller naming only disabled types gets an empty page rather than an
 *   error: they asked for a place that is closed.
 * - **`?attr=` coercion** happens where the catalogue is, and every failure is
 *   a 400. A filter quietly dropped would tell the caller something false about
 *   the results.
 * - **The cursor** carries a fingerprint of the query it was issued for.
 *   Replayed against different filters it resumes a *new* ordering at an old
 *   position, which reads as randomly missing results.
 * - **Sponsored slots** are prepended to the first page only, resolved through
 *   the index, and de-duplicated against the organic hits.
 * - **Analytics** never fails a search, and does not count a filter-only browse
 *   as a query.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AttributeGroupWithAttributes,
  SearchFeaturedSlot,
  SearchQuery,
} from '@jeiger/contracts';

import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import type { LocationService } from '../../../src/modules/geo/locations/location.service.js';
import type { AttributeService } from '../../../src/modules/taxonomy/attributes/attribute.service.js';
import type { CategoryService } from '../../../src/modules/taxonomy/categories/category.service.js';
import type { SearchAnalyticsService } from '../../../src/modules/search/analytics/search-analytics.service.js';
import type { FeaturedSlotService } from '../../../src/modules/search/featured/featured-slot.service.js';
import type {
  SearchHit,
  SearchIndexService,
} from '../../../src/modules/search/index/search-index.service.js';
import {
  fingerprintOf,
  SearchQueryRejectedError,
  SearchService,
} from '../../../src/modules/search/query/search.service.js';
import {
  BUSINESS,
  CATEGORY,
  FakeSearchConfig,
  FakeSearchIndex,
  LOCATION,
  OTHER_BUSINESS,
} from './support/fakes.js';
import type {
  SponsoredUnitsPort,
  SponsoredUnitsRequest,
} from '../../../src/modules/ads/serving/sponsored-units.port.js';

const NOW = new Date('2026-09-10T12:00:00.000Z');

/** One filterable attribute family, as `AttributeService.tree()` answers it. */
const TREE: AttributeGroupWithAttributes[] = [
  {
    id: 'g1',
    key: 'amenities',
    label: 'Amenities',
    description: null,
    position: 0,
    status: 'active',
    createdAt: '2026-06-01T00:00:00Z',
    updatedAt: '2026-06-01T00:00:00Z',
    attributes: [
      {
        id: 'a1',
        groupId: 'g1',
        key: 'wifi',
        label: 'Wi-Fi',
        type: 'boolean',
        filterMapping: { field: 'wifi', kind: 'boolean', control: 'toggle', position: 0 },
        position: 0,
        status: 'active',
        createdAt: '2026-06-01T00:00:00Z',
        updatedAt: '2026-06-01T00:00:00Z',
        options: [],
      },
      {
        // Display-only: a business shows it, nobody searches on it.
        id: 'a2',
        groupId: 'g1',
        key: 'note',
        label: 'Note',
        type: 'text',
        filterMapping: null,
        position: 1,
        status: 'active',
        createdAt: '2026-06-01T00:00:00Z',
        updatedAt: '2026-06-01T00:00:00Z',
        options: [],
      },
    ],
  },
] as unknown as AttributeGroupWithAttributes[];

function hit(id: string, source: Record<string, unknown> = {}): SearchHit {
  return {
    id,
    index: 'test_business_index',
    score: 1,
    sort: [1, id],
    source: { id, entityType: 'business', slug: 's', name: 'Blue Bottle', ...source },
    highlight: {},
  };
}

interface Harness {
  readonly service: SearchService;
  readonly index: FakeSearchIndex;
  readonly config: FakeSearchConfig;
  readonly analytics: { calls: unknown[] };
  readonly slots: SearchFeaturedSlot[];
}

function harness(
  over: {
    locationAncestors?: { id: string; kind: string }[];
    ads?: SponsoredUnitsPort;
  } = {},
): Harness {
  const index = new FakeSearchIndex();
  const config = new FakeSearchConfig();
  const analytics = { calls: [] as unknown[] };
  const slots: SearchFeaturedSlot[] = [];

  const service = new SearchService(
    index as unknown as SearchIndexService,
    config as unknown as ConfigStore,
    { tree: async () => TREE } as unknown as AttributeService,
    {
      attributeScope: async () => ({ categoryPath: ['c1'], groupIds: ['g1'], attributeLinks: [] }),
    } as unknown as CategoryService,
    {
      get: async () => ({ centroid: { latitude: 51.5, longitude: -0.12 } }),
      ancestors: async () => over.locationAncestors ?? [{ id: LOCATION, kind: 'city' }],
    } as unknown as LocationService,
    { liveSlots: async () => slots } as unknown as FeaturedSlotService,
    {
      record: async (call: unknown) => {
        analytics.calls.push(call);
      },
    } as unknown as SearchAnalyticsService,
    over.ads,
  );

  return { service, index, config, analytics, slots };
}

const slot = (over: Partial<SearchFeaturedSlot> = {}): SearchFeaturedSlot => ({
  id: '00000000-0000-4000-8000-00000000000a',
  entityType: 'business',
  entityId: BUSINESS,
  query: null,
  categoryId: null,
  locationId: null,
  position: 0,
  startsAt: null,
  endsAt: null,
  note: 'launch partner',
  createdAt: '2026-09-01T00:00:00Z',
  updatedAt: '2026-09-01T00:00:00Z',
  ...over,
});

describe('which indexes are searched', () => {
  it('never searches people, whatever `search.index_rules` says', async () => {
    // P65: the rule is the candidate index's maintenance switch (it ships on),
    // and `PUBLIC_SEARCH_TYPES` is what keeps a dating profile out of a
    // keyword search — not a config row an administrator could flip.
    const { service, index, config } = harness();
    config.set('search.index_rules', {
      business: true,
      product: true,
      group: true,
      event: true,
      people: true,
    });

    await service.search({ types: ['business', 'people'] }, { now: NOW });

    expect(index.searches[0]?.indexes).toEqual(['business']);
  });

  it('drops a type the administrator turned off', async () => {
    const { service, index, config } = harness();
    config.set('search.index_rules', {
      business: true,
      product: false,
      group: true,
      event: true,
      people: true,
    });

    await service.search({ types: ['business', 'product'] }, { now: NOW });

    expect(index.searches[0]?.indexes).toEqual(['business']);
  });

  it('answers an empty page when every named type is unavailable', async () => {
    // They asked for a place that is closed, not for something malformed.
    const { service, index } = harness();

    const response = await service.search({ types: ['people'] }, { now: NOW });

    expect(response).toEqual({ items: [], nextCursor: null, hasMore: false, total: 0 });
    expect(index.searches).toHaveLength(0);
  });

  it('searches every enabled index when the caller names none', async () => {
    const { service, index } = harness();

    await service.search({}, { now: NOW });

    expect(index.searches[0]?.indexes).toEqual(['business', 'product', 'group', 'event']);
  });
});

describe('attribute filters from the URL', () => {
  it('reads a parameter through the catalogue', async () => {
    const { service, index } = harness();

    await service.searchFromParams({ q: 'coffee' }, ['wifi:true'], { now: NOW });

    expect(JSON.stringify(index.searches[0]?.body)).toContain('attributes.bool.wifi');
  });

  it('refuses a malformed parameter', async () => {
    const { service } = harness();

    await expect(service.searchFromParams({}, ['wifi'], { now: NOW })).rejects.toThrow(
      SearchQueryRejectedError,
    );
  });

  it('refuses an attribute the taxonomy does not make filterable', async () => {
    // `note` has a null `filterMapping` — the taxonomy saying "a business
    // displays this, nobody searches on it".
    const { service } = harness();

    await expect(service.searchFromParams({}, ['note:hello'], { now: NOW })).rejects.toThrow(
      /no filterable attribute/iu,
    );
  });

  it('refuses a value the attribute’s kind cannot read', async () => {
    const { service } = harness();

    await expect(service.searchFromParams({}, ['wifi:maybe'], { now: NOW })).rejects.toThrow(
      /not a value/iu,
    );
  });

  it('applies the schema’s cross-field rules to the assembled query', async () => {
    // A radius *and* a viewport: individually valid, jointly meaningless, and
    // enforced once — by the schema every client already applies.
    const { service } = harness();

    await expect(
      service.searchFromParams(
        {
          near: { latitude: 51.5, longitude: -0.12 },
          bounds: { north: 52, south: 51, east: 0, west: -1 },
        },
        [],
        { now: NOW },
      ),
    ).rejects.toThrow(SearchQueryRejectedError);
  });
});

describe('pagination', () => {
  it('drops the extra hit and issues a cursor when there is another page', async () => {
    const { service, index, config } = harness();
    config.set('search.default_result_count', 2);
    index.hits = { total: 9, hits: [hit('a'), hit('b'), hit('c')] };

    const response = await service.search({}, { now: NOW });

    expect(response.items).toHaveLength(2);
    expect(response.hasMore).toBe(true);
    expect(response.nextCursor).not.toBeNull();
  });

  it('issues no cursor on the last page', async () => {
    const { service, index, config } = harness();
    config.set('search.default_result_count', 5);
    index.hits = { total: 2, hits: [hit('a'), hit('b')] };

    const response = await service.search({}, { now: NOW });

    expect(response.hasMore).toBe(false);
    expect(response.nextCursor).toBeNull();
  });

  it('resumes from a cursor issued for the same query', async () => {
    const { service, index, config } = harness();
    config.set('search.default_result_count', 1);
    index.hits = { total: 9, hits: [hit('a'), hit('b')] };

    const first = await service.search({ q: 'coffee' }, { now: NOW });
    await service.search({ q: 'coffee', cursor: first.nextCursor ?? '' }, { now: NOW });

    expect(index.searches[1]?.body).toHaveProperty('search_after', [1, 'a']);
  });

  it('ignores a cursor issued for a different query', async () => {
    // It would otherwise resume a *new* ordering at an old position, which
    // reads as randomly missing results.
    const { service, index, config } = harness();
    config.set('search.default_result_count', 1);
    index.hits = { total: 9, hits: [hit('a'), hit('b')] };

    const first = await service.search({ q: 'coffee' }, { now: NOW });
    await service.search({ q: 'tea', cursor: first.nextCursor ?? '' }, { now: NOW });

    expect(index.searches[1]?.body).not.toHaveProperty('search_after');
  });

  it('fingerprints the filters but not the paging', () => {
    const base: SearchQuery = { q: 'coffee', openNow: true };

    expect(fingerprintOf(base)).toBe(fingerprintOf({ ...base, cursor: 'x', limit: 5 }));
    expect(fingerprintOf(base)).not.toBe(fingerprintOf({ ...base, openNow: false }));
    // Nested filters count: a fingerprint that lost them would let a cursor
    // resume the wrong ordering.
    expect(fingerprintOf({ attributes: { wifi: true } })).not.toBe(
      fingerprintOf({ attributes: { wifi: false } }),
    );
  });
});

describe('sponsored slots (SRCH-5)', () => {
  it('pins a matching slot at the top and labels it', async () => {
    const { service, index, slots } = harness();
    slots.push(slot());
    index.pool.set(BUSINESS, hit(BUSINESS));
    index.hits = { total: 1, hits: [hit(OTHER_BUSINESS)] };

    const response = await service.search({ types: ['business'] }, { now: NOW });

    expect(response.items[0]?.sponsored).toBe(true);
    expect(response.items[0]?.id).toBe(BUSINESS);
    expect(response.items[1]?.sponsored).toBe(false);
  });

  it('drops a slot whose entity is not in the index', async () => {
    // Resolved through the same `searchable` filter every organic hit passes,
    // so one naming a suspended listing simply does not appear.
    const { service, index, slots } = harness();
    slots.push(slot());
    index.hits = { total: 0, hits: [] };

    const response = await service.search({ types: ['business'] }, { now: NOW });

    expect(response.items).toHaveLength(0);
  });

  it('never shows the same entity twice', async () => {
    const { service, index, slots } = harness();
    slots.push(slot());
    index.pool.set(BUSINESS, hit(BUSINESS));
    index.hits = { total: 1, hits: [hit(BUSINESS)] };

    const response = await service.search({ types: ['business'] }, { now: NOW });

    expect(response.items).toHaveLength(1);
    expect(response.items[0]?.sponsored).toBe(true);
  });

  it('pins nothing on a later page', async () => {
    // A placement shown at every scroll step would be one advertisement charged
    // once and displayed ten times.
    const { service, index, config, slots } = harness();
    slots.push(slot());
    config.set('search.default_result_count', 1);
    index.hits = { total: 9, hits: [hit('a'), hit('b')] };

    const first = await service.search({ types: ['business'] }, { now: NOW });
    const second = await service.search(
      { types: ['business'], cursor: first.nextCursor ?? '' },
      { now: NOW },
    );

    expect(second.items.every((item) => !item.sponsored)).toBe(true);
  });

  it('pins nothing when the administrator set the ceiling to zero', async () => {
    const { service, index, config, slots } = harness();
    slots.push(slot());
    config.set('search.featured_slots_max', 0);
    index.hits = { total: 1, hits: [hit(OTHER_BUSINESS)] };

    const response = await service.search({ types: ['business'] }, { now: NOW });

    expect(response.items.every((item) => !item.sponsored)).toBe(true);
  });

  it('fires a location slot on a search of a city inside it', async () => {
    // The lineage is what makes a region-scoped slot reachable from a city
    // search — and what the document's own `locationPath` mirrors.
    const { service, index, slots } = harness({
      locationAncestors: [
        { id: 'country', kind: 'country' },
        { id: LOCATION, kind: 'city' },
      ],
    });
    slots.push(slot({ locationId: 'country' }));
    index.pool.set(BUSINESS, hit(BUSINESS));
    index.hits = { total: 1, hits: [hit(BUSINESS)] };

    const response = await service.search(
      { types: ['business'], locationId: LOCATION },
      { now: NOW },
    );

    expect(response.items[0]?.sponsored).toBe(true);
  });

  it('does not fire a category slot on a search with no category', async () => {
    const { service, index, slots } = harness();
    slots.push(slot({ categoryId: CATEGORY }));
    index.hits = { total: 1, hits: [hit(OTHER_BUSINESS)] };

    const response = await service.search({ types: ['business'] }, { now: NOW });

    expect(response.items.every((item) => !item.sponsored)).toBe(true);
  });
});

function adsPort(subjectIds: { type: 'business' | 'product' | 'event'; id: string }[]) {
  const asked: SponsoredUnitsRequest[] = [];
  const port: SponsoredUnitsPort = {
    unitsFor: async (request) => {
      asked.push(request);
      return {
        adFree: false,
        upgradePrompt: null,
        units: subjectIds.map((subject, index) => ({
          impressionId: `imp${String(index).padStart(19, '0')}`,
          placement: 'search',
          campaignId: `campaign-${index}`,
          owner: { type: 'business' as const, id: `business-${index}` },
          subject,
          headline: 'Ad',
          body: null,
          cta: 'view',
          imageMediaId: null,
          destination: `/${subject.type}s/${subject.id}`,
        })),
      };
    },
  };
  return { port, asked };
}

describe('sponsored results from the ads auction (P79 · ADS-1)', () => {
  const VIEWER = { userId: 'viewer', entitlement: {}, flags: {} };

  it('pins an auction result after the editorial slots, labelled with its click tracking', async () => {
    const ads = adsPort([{ type: 'business', id: OTHER_BUSINESS }]);
    const { service, index, slots } = harness({ ads: ads.port });
    slots.push(slot());
    index.pool.set(BUSINESS, hit(BUSINESS));
    index.pool.set(OTHER_BUSINESS, hit(OTHER_BUSINESS));
    index.hits = { total: 1, hits: [hit('organic')] };

    const response = await service.search(
      { types: ['business'], q: 'coffee' },
      { now: NOW, region: 'GB', viewer: VIEWER },
    );

    expect(response.items.map((item) => [item.id, item.sponsored])).toEqual([
      [BUSINESS, true],
      [OTHER_BUSINESS, true],
      ['organic', false],
    ]);
    // The editorial slot is not billed and carries no tracking; the auction's does.
    expect(response.items[0]?.ad).toBeUndefined();
    expect(response.items[1]?.ad).toEqual({ impressionId: 'imp0000000000000000000' });
    // The auction was told what the search was about, and not to repeat the editorial slot.
    expect(ads.asked[0]).toMatchObject({
      placement: 'search',
      facts: { country: 'GB', query: 'coffee' },
      excludeSubjectIds: [BUSINESS],
    });
  });

  it('asks no auction for an internal caller with no viewer', async () => {
    const ads = adsPort([{ type: 'business', id: OTHER_BUSINESS }]);
    const { service, index } = harness({ ads: ads.port });
    index.pool.set(OTHER_BUSINESS, hit(OTHER_BUSINESS));
    await service.search({ types: ['business'] }, { now: NOW });
    expect(ads.asked).toHaveLength(0);
  });

  it('keeps only units of the types this search asked for', async () => {
    const ads = adsPort([{ type: 'event', id: 'some-event' }]);
    const { service, index } = harness({ ads: ads.port });
    index.hits = { total: 1, hits: [hit('organic')] };
    const response = await service.search({ types: ['business'] }, { now: NOW, viewer: VIEWER });
    expect(response.items.every((item) => !item.sponsored)).toBe(true);
  });

  it('pins nothing from the auction on a later page', async () => {
    const ads = adsPort([{ type: 'business', id: OTHER_BUSINESS }]);
    const { service, index, config } = harness({ ads: ads.port });
    config.set('search.default_result_count', 1);
    index.hits = { total: 9, hits: [hit('a'), hit('b')] };
    const first = await service.search({ types: ['business'] }, { now: NOW, viewer: VIEWER });
    const asked = ads.asked.length;
    await service.search(
      { types: ['business'], cursor: first.nextCursor ?? '' },
      { now: NOW, viewer: VIEWER },
    );
    expect(ads.asked).toHaveLength(asked);
  });
});

describe('analytics', () => {
  it('records the search without being awaited', async () => {
    const { service, index, analytics } = harness();
    index.hits = { total: 3, hits: [hit('a')] };

    await service.search({ q: 'coffee', types: ['business'], openNow: true }, { now: NOW });

    expect(analytics.calls[0]).toMatchObject({
      query: 'coffee',
      types: ['business'],
      resultCount: 3,
      filterCount: 1,
    });
  });

  it('counts an attribute map as its entries, not as one filter', async () => {
    const { service, analytics } = harness();

    await service.searchFromParams({ openNow: true }, ['wifi:true'], { now: NOW });

    expect(analytics.calls[0]).toMatchObject({ filterCount: 2 });
  });
});

describe('the filter panel', () => {
  it('offers only the attributes the taxonomy makes filterable', async () => {
    const { service } = harness();

    const panel = await service.filterPanel();

    expect(panel.groups).toHaveLength(1);
    expect(panel.groups[0]?.filters.map((filter) => filter.field)).toEqual(['wifi']);
  });

  it('renders nothing for a category whose families are all display-only', async () => {
    const { service } = harness();
    const empty = new SearchService(
      new FakeSearchIndex() as unknown as SearchIndexService,
      new FakeSearchConfig() as unknown as ConfigStore,
      { tree: async () => [] } as unknown as AttributeService,
      {
        attributeScope: async () => ({ categoryPath: [], groupIds: [], attributeLinks: [] }),
      } as unknown as CategoryService,
      {} as unknown as LocationService,
      {} as unknown as FeaturedSlotService,
      {} as unknown as SearchAnalyticsService,
    );

    expect((await empty.filterPanel(CATEGORY)).groups).toEqual([]);
    expect(await service.filterPanel(CATEGORY)).toBeDefined();
  });

  it('widens rather than failing when the category is unknown', async () => {
    // A filter sidebar is chrome, and a 500 there breaks a page that would
    // otherwise have rendered its results.
    const index = new FakeSearchIndex();
    const service = new SearchService(
      index as unknown as SearchIndexService,
      new FakeSearchConfig() as unknown as ConfigStore,
      { tree: async () => TREE } as unknown as AttributeService,
      {
        attributeScope: async () => {
          throw new Error('no such category');
        },
      } as unknown as CategoryService,
      {} as unknown as LocationService,
      {} as unknown as FeaturedSlotService,
      {} as unknown as SearchAnalyticsService,
    );

    expect((await service.filterPanel(CATEGORY)).groups).toHaveLength(1);
  });
});

describe('resolved settings', () => {
  let clamped: SearchService;
  let index: FakeSearchIndex;

  beforeEach(() => {
    const built = harness();
    clamped = built.service;
    index = built.index;
    built.config.set('search.max_result_count', 3);
    built.config.set('search.max_radius_km', 10);
  });

  it('clamps a page size to the administrator’s ceiling rather than refusing it', async () => {
    // A client asking for 500 wants "as many as you give", not a 400 — the rule
    // `LocationService.search` records.
    await clamped.search({ limit: 100 }, { now: NOW });
    expect(index.searches[0]?.body).toHaveProperty('size', 4);
  });

  it('clamps a radius the same way', async () => {
    await clamped.search(
      { near: { latitude: 51.5, longitude: -0.12 }, radiusKm: 500 },
      { now: NOW },
    );
    expect(JSON.stringify(index.searches[0]?.body)).toContain('10km');
  });
});

describe('a search never fails because a store other than the index did', () => {
  it('survives an analytics failure', async () => {
    const rejection = vi.fn().mockRejectedValue(new Error('cassandra is down'));
    const index = new FakeSearchIndex();
    const service = new SearchService(
      index as unknown as SearchIndexService,
      new FakeSearchConfig() as unknown as ConfigStore,
      { tree: async () => TREE } as unknown as AttributeService,
      {
        attributeScope: async () => ({ categoryPath: [], groupIds: [], attributeLinks: [] }),
      } as unknown as CategoryService,
      {} as unknown as LocationService,
      { liveSlots: async () => [] } as unknown as FeaturedSlotService,
      { record: rejection } as unknown as SearchAnalyticsService,
    );

    await expect(service.search({ q: 'coffee' }, { now: NOW })).resolves.toBeDefined();
    expect(rejection).toHaveBeenCalled();
  });
});
