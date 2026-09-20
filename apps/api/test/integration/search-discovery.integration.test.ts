/**
 * `SRCH-4`'s discovery shelves against a real OpenSearch cluster — TASK-083e's
 * acceptance criterion, "a weight change reorders a Recommended set" (P83e;
 * ADR-094).
 *
 * The unit suite proves the *bodies*: which pool each shelf selects, and which
 * of the two orderings is built. What only a cluster can prove is that the two
 * orderings are real — that `random_score` with a seed actually shuffles and
 * actually repeats, and that a weight actually moves a document — and three of
 * the facts the design rests on are facts about Lucene rather than about this
 * code:
 *
 * 1. **A weight change reorders a Recommended set.** The criterion, asserted
 *    the only way that means anything: the same pool, the same documents, two
 *    sets of weights, two different orders — with the unweighted run asserted
 *    first, so the outcome is not one the shuffle had already produced.
 * 2. **A filter-only query scores 0.0**, so a shelf with no weights and no
 *    `random_score` would come back in document-id order. Demonstrated
 *    unguarded as well as asserted guarded, because a test that only asserted
 *    the fix would pass just as happily if the behaviour had never existed.
 * 3. **`random_score` with a seed and a field is reproducible**, which is what
 *    turns "a shuffle" into "a stable daily selection" — and a *different*
 *    seed gives a different one, which is what makes `discoverySeedOf` carry
 *    the shelf.
 *
 * The index is created through the real `SearchIndexService`, so what is tested
 * is the mapping the application puts.
 */

import { Client as OpenSearchClient } from '@opensearch-project/opensearch';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_SEARCH_RANKING_SCALES,
  SearchRankingWeightsSchema,
  discoverySeedOf,
  type DiscoveryShelfKey,
  type SearchEntityType,
  type SearchRankingWeights,
} from '@jeiger/contracts';

import type { EnvService } from '../../src/env/env.service.js';
import { OpenSearchService } from '../../src/infra/opensearch/opensearch.service.js';
import { SearchIndexService } from '../../src/modules/search/index/search-index.service.js';
import { DocumentEmbedder } from '../../src/modules/search/index/document-embedder.service.js';
import type { SearchDocument } from '../../src/modules/search/index/search-document.types.js';
import {
  buildPoolFilters,
  buildShelfBody,
  type DiscoveryPlan,
} from '../../src/modules/search/discovery/discovery-pools.js';
import type { SearchRankingPlan } from '../../src/modules/search/ranking/ranking-functions.js';
import { EMPTY_VIEWER_AFFINITY } from '../../src/modules/search/ranking/viewer-affinity.registry.js';
import type { ConfigStore } from '../../src/modules/config/config-store.service.js';

const realEnv = {
  get: (key: string) => {
    const value = process.env[key];
    if (value === undefined) throw new Error(`integration env has no ${key}`);
    return key === 'OPENSEARCH_TLS_REJECT_UNAUTHORIZED' ? value === 'true' : value;
  },
  optional: (key: string) => process.env[key],
  isProduction: false,
} as unknown as EnvService;

const LONDON = { lat: 51.5074, lon: -0.1278 };
/** Edinburgh — 530 km from London, far outside the 50 km location scale. */
const FAR = { lat: 55.9533, lon: -3.1883 };

const NOW = new Date('2026-09-10T12:00:00.000Z');
const ALL_TYPES: SearchEntityType[] = ['business', 'product', 'group', 'event'];

const OFF: SearchRankingWeights = SearchRankingWeightsSchema.parse({
  location: 0,
  interest: 0,
  date: 0,
  popularity: 0,
  quality: 0,
  sponsorship: 0,
});

function configStore(values: Record<string, unknown>): ConfigStore {
  return {
    get: async (key: string) => {
      if (!(key in values)) throw new Error(`integration config has no ${key}`);
      return values[key];
    },
  } as unknown as ConfigStore;
}

function document(overrides: Partial<SearchDocument> & { id: string }): SearchDocument {
  return {
    entityType: 'business',
    searchable: true,
    slug: overrides.id,
    name: 'Coffee house',
    description: null,
    keywords: [],
    tags: [],
    categoryIds: [],
    categorySlugs: [],
    categoryLabels: [],
    topicIds: [],
    location: null,
    locationId: null,
    locationPath: [],
    region: null,
    city: null,
    imageIds: [],
    badges: [],
    highlights: [],
    rating: null,
    reviewCount: 0,
    attributes: { bool: {}, terms: {}, number: {} },
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('SRCH-4 discovery shelves against OpenSearch', () => {
  let opensearch: OpenSearchService;
  let client: OpenSearchClient;
  let index: SearchIndexService;

  const settings: Record<string, unknown> = {
    'search.synonyms': [],
    'search.vector': { enabled: false, dimension: null },
    'search.index_rules': {
      business: true,
      product: true,
      group: true,
      event: true,
      people: false,
    },
  };

  function plan(over: Partial<DiscoveryPlan> = {}): DiscoveryPlan {
    return {
      ranking: null,
      scales: DEFAULT_SEARCH_RANKING_SCALES,
      point: null,
      region: 'gb',
      seedDay: '2026-09-10',
      now: NOW,
      limit: 50,
      enabledTypes: ALL_TYPES,
      ...over,
    };
  }

  function ranking(weights: Partial<SearchRankingWeights>): SearchRankingPlan {
    return {
      weights: SearchRankingWeightsSchema.parse({ ...OFF, ...weights }),
      scales: DEFAULT_SEARCH_RANKING_SCALES,
      ratingScaleMax: 5,
      affinity: EMPTY_VIEWER_AFFINITY,
      point: null,
      now: NOW,
      signature: 'integration',
    };
  }

  /** Draw a shelf through the real builder, and answer with the ids in order. */
  async function idsFor(shelf: DiscoveryShelfKey, discovery: DiscoveryPlan): Promise<string[]> {
    const found = await index.search(['business'], buildShelfBody(shelf, discovery));
    return found.hits.map((hit) => hit.id);
  }

  async function put(documents: SearchDocument[]): Promise<void> {
    await index.bulk('business', documents);
    await index.refresh('business');
  }

  beforeAll(async () => {
    opensearch = new OpenSearchService(realEnv);
    client = opensearch.client;
    index = new SearchIndexService(
      opensearch,
      configStore(settings),
      new DocumentEmbedder(configStore(settings) as never, opensearch),
    );
    await index.ensureIndexes();
  }, 180_000);

  afterAll(async () => {
    await client.indices.delete({
      index: `${index.aliasOf('business')}*`,
      ignore_unavailable: true,
    });
    await client.close();
  });

  beforeEach(async () => {
    await client.deleteByQuery({
      index: index.aliasOf('business'),
      refresh: true,
      body: { query: { match_all: {} } },
    });
  });

  /* ------------------------------------------------ the acceptance criterion */

  it('reorders a Recommended set when a weight changes', async () => {
    // Two listings in the same pool — both searchable, neither narrowed by any
    // affinity — differing only in the signals an administrator can weigh.
    await put([
      document({ id: 'well-rated', rating: 5, reviewCount: 3 }),
      document({ id: 'well-known', rating: 2, reviewCount: 900 }),
    ]);

    // The unweighted draw first, so the two weighted orders below cannot both
    // be "the order it was already in". Whichever way the shuffle fell, one of
    // them is a change.
    const shuffled = await idsFor('recommended', plan());
    expect(shuffled).toHaveLength(2);

    const byQuality = await idsFor('recommended', plan({ ranking: ranking({ quality: 10 }) }));
    const byPopularity = await idsFor(
      'recommended',
      plan({ ranking: ranking({ popularity: 10 }) }),
    );

    expect(byQuality).toEqual(['well-rated', 'well-known']);
    expect(byPopularity).toEqual(['well-known', 'well-rated']);
    // The criterion itself, stated as the thing it is: the same set, two
    // weightings, two orders.
    expect(byQuality).not.toEqual(byPopularity);
  });

  /* ----------------------------------------------------- the shuffle is real */

  it('draws the same order twice for one seed, and a different one for another', async () => {
    await put(
      Array.from({ length: 12 }, (_unused, position) =>
        document({ id: `doc-${String(position).padStart(2, '0')}` }),
      ),
    );

    const monday = await idsFor('recommended', plan({ seedDay: '2026-09-10' }));
    const again = await idsFor('recommended', plan({ seedDay: '2026-09-10' }));
    const tuesday = await idsFor('recommended', plan({ seedDay: '2026-09-11' }));

    // Stable within a day — a reader refreshing sees the same shelf.
    expect(again).toEqual(monday);
    // And genuinely a shuffle: a new day is a new selection.
    expect(tuesday).not.toEqual(monday);
    expect(tuesday.toSorted()).toEqual(monday.toSorted());
  });

  /**
   * Two shelves on one page must not visibly agree. A listing that is both new
   * and popular would otherwise sit at the same relative position in both.
   */
  it('draws two shelves of one day in different orders', async () => {
    await put(
      Array.from({ length: 12 }, (_unused, position) =>
        document({
          id: `doc-${String(position).padStart(2, '0')}`,
          reviewCount: 100,
        }),
      ),
    );

    const recommended = await idsFor('recommended', plan());
    const popular = await idsFor('popular', plan());

    expect(popular.toSorted()).toEqual(recommended.toSorted());
    expect(popular).not.toEqual(recommended);
    expect(discoverySeedOf('popular', 'gb', '2026-09-10')).not.toBe(
      discoverySeedOf('recommended', 'gb', '2026-09-10'),
    );
  });

  /**
   * The fact the `random_score` wrapper exists for, demonstrated rather than
   * assumed: without it a shelf is document-id order, which is neither a
   * selection nor a shuffle and looks like neither.
   */
  it('would come back in document-id order without the shuffle', async () => {
    await put(
      Array.from({ length: 12 }, (_unused, position) =>
        document({ id: `doc-${String(position).padStart(2, '0')}` }),
      ),
    );

    const bare = await index.search(['business'], {
      size: 50,
      track_total_hits: false,
      query: { bool: { filter: buildPoolFilters('recommended', plan()) } },
      sort: [{ _score: { order: 'desc' } }, { id: { order: 'asc' } }],
    });
    const ids = bare.hits.map((hit) => hit.id);

    // Every hit scored exactly zero, so the id tie-break decided the whole page.
    expect(bare.hits.every((hit) => hit.score === 0)).toBe(true);
    expect(ids).toEqual(ids.toSorted());

    // And the shelf, which does carry the wrapper, does not.
    expect(await idsFor('recommended', plan())).not.toEqual(ids);
  });

  /* --------------------------------------------------- the pools are the names */

  it('puts only recently created rows in Hot & New', async () => {
    await put([
      document({ id: 'fresh', createdAt: '2026-09-01T00:00:00.000Z' }),
      // 100 days before NOW, outside the 90-day recency scale.
      document({ id: 'stale', createdAt: '2026-06-02T00:00:00.000Z' }),
    ]);

    expect(await idsFor('hot_and_new', plan())).toEqual(['fresh']);
  });

  it('puts only rows enough people reviewed in Popular', async () => {
    await put([
      document({ id: 'busy', reviewCount: 120 }),
      document({ id: 'quiet', reviewCount: 4 }),
    ]);

    expect(await idsFor('popular', plan())).toEqual(['busy']);
  });

  it('puts only rows inside the location scale in Near you', async () => {
    await put([
      document({ id: 'here', location: LONDON }),
      document({ id: 'far', location: FAR }),
      // The case a geo *ranking* term gets wrong and a geo *pool* does not: a
      // document with no address is not near anybody, so it is out of the pool
      // rather than scored 1.0 (ADR-093's first cluster fact, inverted).
      document({ id: 'placeless' }),
    ]);

    expect(await idsFor('near_you', plan({ point: LONDON }))).toEqual(['here']);
  });

  /**
   * The guarantee the pool/order split exists for, proved against the cluster
   * rather than by reading a body: a weight cannot rename a shelf.
   */
  it('keeps Hot & New to new things under a huge popularity weight', async () => {
    await put([
      document({ id: 'fresh-quiet', createdAt: '2026-09-01T00:00:00.000Z', reviewCount: 1 }),
      document({ id: 'stale-busy', createdAt: '2026-06-02T00:00:00.000Z', reviewCount: 5_000 }),
    ]);

    expect(await idsFor('hot_and_new', plan({ ranking: ranking({ popularity: 100 }) }))).toEqual([
      'fresh-quiet',
    ]);
  });

  /* ------------------------------------------------------- what a shelf may not do */

  it('never returns a row that is not searchable', async () => {
    await put([
      document({ id: 'listed' }),
      document({ id: 'hidden', searchable: false, reviewCount: 900 }),
    ]);

    const drawn = await Promise.all(
      (['recommended', 'hot_and_new'] as const).map(async (shelf) => idsFor(shelf, plan())),
    );
    expect(drawn).toEqual([['listed'], ['listed']]);
  });

  it('returns nothing of a type an administrator turned off', async () => {
    await put([document({ id: 'listed' })]);

    // `business` is still the index searched, so this asserts the `entityType`
    // filter rather than the index selection — the belt, not the braces.
    expect(await idsFor('recommended', plan({ enabledTypes: ['group', 'event'] }))).toEqual([]);
  });

  it('honours the shelf limit', async () => {
    await put(
      Array.from({ length: 12 }, (_unused, position) =>
        document({ id: `doc-${String(position).padStart(2, '0')}` }),
      ),
    );

    // Exactly the limit, not one more: a shelf reports no next page.
    expect(await idsFor('recommended', plan({ limit: 5 }))).toHaveLength(5);
  });
});
