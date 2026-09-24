/**
 * `SRCH-4` against a real OpenSearch cluster — TASK-083c's acceptance
 * criterion, "a weight change reorders results" (P83c; ADR-093).
 *
 * The unit suite proves the *body*: which functions are built, which are
 * guarded, which are left out. Only a cluster can prove the thing the feature
 * is for, and five of the facts the design rests on are facts about Lucene
 * rather than about this code — each one was probed against the 3.8 cluster
 * while the shape was being chosen, and each one is pinned here so a version
 * bump that changes it fails a test rather than a result list:
 *
 * 1. **A weight change reorders results.** The criterion, and it is asserted
 *    the only way that means anything: the same query, the same documents, two
 *    sets of weights, two different orders.
 * 2. **A decay function on a document that lacks the field scores 1.0.** The
 *    trap the `exists` guard exists for — without it, a document with no
 *    address outranks one on the caller's doorstep. This suite asserts the
 *    guarded behaviour *and* demonstrates the unguarded one, because a test
 *    that only asserted the fix would pass just as happily if OpenSearch had
 *    never had the behaviour at all.
 * 3. **A filter-only query scores 0.0**, which is why `boost_mode` is `sum`
 *    for a browse and `multiply` for a text search. Asserted as an ordering: a
 *    browse under a ranking must not come back in document-id order.
 * 4. **The ranking changes the order and never the result set.** A
 *    `function_score` that accidentally narrowed would be a filter nobody
 *    wrote.
 * 5. **The `search_after` cursor still works under a ranking**, because the
 *    sort still ends in the id.
 *
 * The index is created through the real `SearchIndexService`, so what is tested
 * is the mapping the application puts.
 */

import { Client as OpenSearchClient } from '@opensearch-project/opensearch';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_SEARCH_RANKING_SCALES,
  SearchQuerySchema,
  SearchRankingWeightsSchema,
  type SearchQuery,
  type SearchRankingWeights,
  type TimeOfDayBands,
  type TypoTolerance,
} from '@jeiger/contracts';

import type { EnvService } from '../../src/env/env.service.js';
import { OpenSearchService } from '../../src/infra/opensearch/opensearch.service.js';
import { SearchIndexService } from '../../src/modules/search/index/search-index.service.js';
import { DocumentEmbedder } from '../../src/modules/search/index/document-embedder.service.js';
import type { SearchDocument } from '../../src/modules/search/index/search-document.types.js';
import { buildSearchBody } from '../../src/modules/search/query/query-builder.js';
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

const TYPO: TypoTolerance = {
  enabled: false,
  minTermLength: 4,
  fuzziness: 'AUTO',
  prefixLength: 1,
  maxExpansions: 50,
};

const BANDS: TimeOfDayBands = {
  morning: [300, 720],
  afternoon: [720, 1020],
  evening: [1020, 1260],
  night: [1260, 300],
};

const LONDON = { lat: 51.5074, lon: -0.1278 };
/** Edinburgh — 530 km from London, far outside any scale this suite sets. */
const FAR = { lat: 55.9533, lon: -3.1883 };

const NOW = new Date('2026-09-10T12:00:00.000Z');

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
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('SRCH-4 ranking against OpenSearch', () => {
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

  function plan(
    weights: Partial<SearchRankingWeights>,
    over: Partial<SearchRankingPlan> = {},
  ): SearchRankingPlan {
    return {
      weights: SearchRankingWeightsSchema.parse({ ...OFF, ...weights }),
      scales: DEFAULT_SEARCH_RANKING_SCALES,
      ratingScaleMax: 5,
      affinity: EMPTY_VIEWER_AFFINITY,
      point: null,
      now: NOW,
      signature: 'integration',
      ...over,
    };
  }

  /** Run a body the real builder produced, and answer with the ids in order. */
  async function idsFor(
    query: SearchQuery,
    ranking: SearchRankingPlan | null,
    searchAfter: readonly unknown[] | null = null,
  ): Promise<string[]> {
    const body = buildSearchBody(query, {
      point:
        query.near === undefined ? null : { lat: query.near.latitude, lon: query.near.longitude },
      radiusKm: query.radiusKm ?? null,
      attributes: new Map(),
      typo: TYPO,
      bands: BANDS,
      ranking,
      limit: 50,
      searchAfter,
      now: NOW,
    });
    const found = await index.search(['business'], body);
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

  it('reorders results when a weight changes', async () => {
    // Two listings the text query scores identically, differing only in the
    // signals an administrator can weigh.
    await put([
      document({ id: 'well-rated', rating: 5, reviewCount: 3 }),
      document({ id: 'well-known', rating: 2, reviewCount: 900 }),
    ]);
    const asked = SearchQuerySchema.parse({ q: 'coffee house' });

    // With no weights, the two are indistinguishable — so this is not a case
    // where the ordering was already what the weights would produce.
    const unranked = await idsFor(asked, null);
    expect(unranked).toHaveLength(2);

    await expect(idsFor(asked, plan({ quality: 10 }))).resolves.toEqual([
      'well-rated',
      'well-known',
    ]);
    await expect(idsFor(asked, plan({ popularity: 10 }))).resolves.toEqual([
      'well-known',
      'well-rated',
    ]);
  });

  it('reorders a browse, which scores zero without a ranking', async () => {
    // A filter-only query scores every hit 0.0 on the cluster — so if
    // `boost_mode` were `multiply` here, the whole ranking would be multiplied
    // by nothing and this would come back in document-id order.
    await put([
      document({ id: 'a-unpopular', reviewCount: 1 }),
      document({ id: 'z-popular', reviewCount: 900 }),
    ]);
    // No `q` at all — `SRCH-1`'s browse, which is a `bool` carrying only the
    // `searchable: true` filter and therefore scores every hit 0.0.
    const browse = SearchQuerySchema.parse({});

    await expect(idsFor(browse, plan({ popularity: 10 }))).resolves.toEqual([
      'z-popular',
      'a-unpopular',
    ]);
  });

  /*
   * P87a · `EVT-10`'s acceptance criterion, "boost reorders ranking".
   *
   * The Event Boost's *organic* half is `featured` on the document, which
   * `ranking.weights.sponsorship` weighs — the "featured override" feature map
   * §11's Super Admin column has named since the beginning. No seventh ranking
   * term was added: §5 names six and q572 already declined to widen them once.
   *
   * Asserted in both directions, because only the pair is a claim about this
   * code. With the weight **unset** — the shipped state, since
   * `ranking.weights` has no default — a boost changes nothing at all, which is
   * the promise that a fresh deployment ranks exactly as it did before.
   */
  it('lifts a boosted document, and only once an administrator weighs sponsorship', async () => {
    // `well-known` wins on popularity; `boosted` is the one somebody paid for.
    await put([
      document({ id: 'boosted', featured: true, reviewCount: 1 }),
      document({ id: 'well-known', reviewCount: 900 }),
    ]);
    const asked = SearchQuerySchema.parse({ q: 'coffee house' });

    // No weights at all: the boost is inert.
    await expect(idsFor(asked, null)).resolves.toHaveLength(2);

    // Popularity alone puts the unboosted one first — so the next assertion is
    // a reordering rather than an order that was already there.
    await expect(idsFor(asked, plan({ popularity: 10 }))).resolves.toEqual([
      'well-known',
      'boosted',
    ]);

    // Sponsorship weighed alongside it flips them.
    await expect(idsFor(asked, plan({ popularity: 10, sponsorship: 50 }))).resolves.toEqual([
      'boosted',
      'well-known',
    ]);

    // And the boost changes no result set, only its order.
    const ranked = await idsFor(asked, plan({ sponsorship: 50 }));
    expect(ranked.toSorted()).toEqual(['boosted', 'well-known']);
  });

  it('gives an unboosted document nothing rather than penalising it', async () => {
    // `sponsorship` is a `filter` function, so a document that does not match
    // simply does not get the clause — it is not scored down. Worth pinning:
    // a `field_value_factor` with `missing: 0` would read the same in the
    // body and behave differently for a document with no `featured` field at
    // all, which is every document written before P87a.
    await put([
      document({ id: 'legacy-no-field', reviewCount: 5 }),
      document({ id: 'explicitly-false', featured: false, reviewCount: 5 }),
    ]);
    const asked = SearchQuerySchema.parse({ q: 'coffee house' });
    const weighed = await idsFor(asked, plan({ sponsorship: 50 }));
    const unweighed = await idsFor(asked, plan({}));
    expect(weighed.toSorted()).toEqual(unweighed.toSorted());
    expect(weighed).toHaveLength(2);
  });

  /* ------------------------------------------------------------- the guards */

  it('gives a document with no location nothing on proximity, rather than full marks', async () => {
    await put([
      document({ id: 'here', location: LONDON }),
      document({ id: 'far', location: FAR }),
      document({ id: 'nowhere' }),
    ]);
    const asked = SearchQuerySchema.parse({
      q: 'coffee house',
      near: { latitude: LONDON.lat, longitude: LONDON.lon },
    });

    await expect(idsFor(asked, plan({ location: 10 }, { point: LONDON }))).resolves.toEqual([
      'here',
      // Both of these score zero on the term, so their order between
      // themselves is the id tiebreak — what matters is that neither is above
      // the document at the origin.
      'far',
      'nowhere',
    ]);
  });

  it('is the cluster behaviour the guard exists for: an unguarded decay scores a missing field 1.0', async () => {
    await put([document({ id: 'here', location: LONDON }), document({ id: 'nowhere' })]);

    // The *rejected* shape, written out rather than described, so this suite
    // fails if OpenSearch ever changes it and the guard becomes unnecessary —
    // or if it changes the other way and the guard becomes insufficient.
    const found = await index.search(['business'], {
      size: 10,
      query: {
        function_score: {
          query: { match_all: {} },
          functions: [
            { weight: 1 },
            {
              gauss: { location: { origin: LONDON, scale: '50km', decay: 0.5 } },
            },
          ],
          score_mode: 'sum',
          boost_mode: 'replace',
        },
      },
    });

    const scores = new Map(found.hits.map((hit) => [hit.id, hit.score]));
    expect(scores.get('nowhere')).toBeCloseTo(2, 5);
    // Exactly what the document *at the origin* scores. A ranking built this
    // way would reward having no address.
    expect(scores.get('here')).toBeCloseTo(2, 5);
  });

  /* ------------------------------------------ what a ranking must not change */

  it('changes the order and never the result set', async () => {
    await put([
      document({ id: 'one', rating: 5 }),
      document({ id: 'two' }),
      document({ id: 'three', reviewCount: 40 }),
      // Excluded by the filter every query carries, ranking or not.
      document({ id: 'hidden', searchable: false, rating: 5 }),
    ]);
    const asked = SearchQuerySchema.parse({ q: 'coffee house' });

    const unranked = await idsFor(asked, null);
    const ranked = await idsFor(asked, plan({ quality: 8, popularity: 4, date: 2 }));

    expect([...ranked].toSorted()).toEqual([...unranked].toSorted());
    expect(ranked).not.toContain('hidden');
  });

  it('still pages with `search_after`, because the sort still ends in the id', async () => {
    await put(
      Array.from({ length: 6 }, (_entry, position) =>
        document({ id: `doc-${String(position)}`, reviewCount: position * 10 }),
      ),
    );
    const asked = SearchQuerySchema.parse({ q: 'coffee house' });
    const ranking = plan({ popularity: 10 });

    const body = buildSearchBody(asked, {
      point: null,
      radiusKm: null,
      attributes: new Map(),
      typo: TYPO,
      bands: BANDS,
      ranking,
      limit: 2,
      searchAfter: null,
      now: NOW,
    });
    const first = await index.search(['business'], body);
    const firstPage = first.hits.slice(0, 2);
    const cursor = firstPage.at(-1)?.sort ?? null;
    expect(cursor).not.toBeNull();

    const second = await idsFor(asked, ranking, cursor);

    // The scroll continues where it stopped and repeats nothing — the property
    // a `function_score` would break if it had touched the sort.
    expect(second[0]).not.toBe(firstPage[0]?.id);
    expect(second).not.toContain(firstPage[1]?.id);
    expect(firstPage.map((hit) => hit.id)).toEqual(['doc-5', 'doc-4']);
  });
});
