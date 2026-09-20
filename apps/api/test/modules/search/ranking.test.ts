/**
 * `SRCH-4` — the administrator's weights, the viewer-affinity seam, and the
 * cursor (P83c · TASK-083c; ADR-093).
 *
 * The acceptance criterion is "a weight change reorders results", and only a
 * real cluster can prove that — `test/integration/search-ranking.integration.test.ts`
 * does. What is proved here is what a cluster cannot tell you, and every one of
 * these is a way for the feature to be quietly wrong rather than broken:
 *
 *  - **a decay function on a document missing its field scores 1.0.** Verified
 *    on the 3.8 cluster. Without the `exists` guard, a product, a group and an
 *    event — none of which has a `location` — would each score full marks on
 *    proximity, and a "near me" ranking would reward having no address. A
 *    cluster answers happily; the result list is simply wrong.
 *  - **the guard only works while some function matches.** `function_score`
 *    falls back to a neutral 1.0 for a document no function applies to, so the
 *    always-matching base function is what makes both the guard and the
 *    `1 + Σ` multiplier true.
 *  - **a filter-only query scores 0.0**, so `boost_mode` cannot be constant:
 *    multiplying `SRCH-1`'s browse by the whole ranking would order it by id.
 *  - **no weights means no wrapper.** The shipped state has to be byte for byte
 *    the search this platform ran before `SRCH-4`, or every deployment gets a
 *    ranking change nobody asked for.
 *  - **the cursor carries the ranking.** A weight edited or a group joined
 *    mid-scroll changes the ordering under a reader, and a cursor that survived
 *    it would resume a new ordering at an old position — results randomly
 *    missing.
 *  - **a contributor that throws is left out**, because one module's outage
 *    must not take the directory down.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SEARCH_RANKING_SCALES,
  SearchQuerySchema,
  SearchRankingWeightsSchema,
  rankingUsesSignals,
  type SearchQuery,
  type SearchRankingWeights,
} from '@jeiger/contracts';

import {
  applyRanking,
  buildRankingFunctions,
  rankingSignatureOf,
  type SearchRankingPlan,
} from '../../../src/modules/search/ranking/ranking-functions.js';
import {
  EMPTY_VIEWER_AFFINITY,
  ViewerAffinityRegistry,
} from '../../../src/modules/search/ranking/viewer-affinity.registry.js';
import {
  affinitySignature,
  capAffinity,
  ViewerAffinityService,
} from '../../../src/modules/search/ranking/viewer-affinity.service.js';
import { VIEWER_AFFINITY_MAX_TERMS } from '../../../src/modules/search/search.constants.js';
import {
  buildHybridBody,
  buildSearchBody,
  type QueryBuildContext,
} from '../../../src/modules/search/query/query-builder.js';
import { SearchService, fingerprintOf } from '../../../src/modules/search/query/search.service.js';
import { FakeSearchConfig, FakeSearchIndex } from './support/fakes.js';

const NOW = new Date('2026-09-20T12:00:00.000Z');

const OFF: SearchRankingWeights = SearchRankingWeightsSchema.parse({
  location: 0,
  interest: 0,
  date: 0,
  popularity: 0,
  quality: 0,
  sponsorship: 0,
});

const weights = (over: Partial<SearchRankingWeights> = {}): SearchRankingWeights =>
  SearchRankingWeightsSchema.parse({ ...OFF, ...over });

function plan(over: Partial<SearchRankingPlan> = {}): SearchRankingPlan {
  return {
    weights: weights(),
    scales: DEFAULT_SEARCH_RANKING_SCALES,
    ratingScaleMax: 5,
    affinity: EMPTY_VIEWER_AFFINITY,
    point: null,
    now: NOW,
    signature: 'sig',
    ...over,
  };
}

const query = (over: Partial<SearchQuery> = {}): SearchQuery =>
  SearchQuerySchema.parse({ q: 'coffee', ...over });

function context(over: Partial<QueryBuildContext> = {}): QueryBuildContext {
  return {
    point: null,
    radiusKm: null,
    attributes: new Map(),
    typo: {
      enabled: false,
      minTermLength: 4,
      fuzziness: 'AUTO',
      prefixLength: 1,
      maxExpansions: 50,
    },
    bands: {
      morning: [300, 720],
      afternoon: [720, 1020],
      evening: [1020, 1260],
      night: [1260, 300],
    },
    ranking: null,
    limit: 20,
    searchAfter: null,
    now: NOW,
    ...over,
  };
}

/** The `function_score` a wrapped query carries, or null for an unwrapped one. */
function wrapperOf(body: Record<string, unknown>): Record<string, unknown> | null {
  const asked = body['query'] as Record<string, unknown>;
  return 'function_score' in asked ? (asked['function_score'] as Record<string, unknown>) : null;
}

function functionsOf(body: Record<string, unknown>): Record<string, unknown>[] {
  return (wrapperOf(body)?.['functions'] ?? []) as Record<string, unknown>[];
}

/* ------------------------------------------------------------ the functions */

describe('buildRankingFunctions', () => {
  it('always starts with a function that matches everything, which is what makes the multiplier `1 + Σ`', () => {
    // And what stops `function_score`'s "no function matched" fallback of 1.0
    // firing for a document every weighted term filtered out.
    expect(buildRankingFunctions(plan({ weights: weights({ quality: 3 }) }))[0]).toEqual({
      weight: 1,
    });
  });

  it('guards every decay function with `exists`, because a missing field otherwise scores full marks', () => {
    const functions = buildRankingFunctions(
      plan({ weights: weights({ location: 5, date: 5 }), point: { lat: 51.5, lon: -0.12 } }),
    );

    const decays = functions.filter((entry) => 'gauss' in entry);
    expect(decays).toHaveLength(3);
    for (const decay of decays) expect(decay).toHaveProperty('filter');

    // The location term names the field it reads…
    expect(decays[0]).toMatchObject({ filter: { exists: { field: 'location' } } });
    // …and the two date terms are complementary, so exactly one applies to any
    // document: an event is scored on when it starts, everything else on when
    // it appeared.
    expect(decays[1]).toMatchObject({ filter: { exists: { field: 'startsAt' } } });
    expect(decays[2]).toMatchObject({
      filter: { bool: { must_not: [{ exists: { field: 'startsAt' } }] } },
    });
  });

  it('leaves a term out entirely when it is weighted zero or cannot be answered', () => {
    // Weighted, but the caller gave no point to measure from.
    expect(buildRankingFunctions(plan({ weights: weights({ location: 9 }), point: null }))).toEqual(
      [{ weight: 1 }],
    );

    // Weighted, but this viewer has no affinity — a `terms` clause with an
    // empty list would match nothing and cost an evaluation to say so.
    expect(buildRankingFunctions(plan({ weights: weights({ interest: 9 }) }))).toEqual([
      { weight: 1 },
    ]);
  });

  it('asks the interest question once, over both vocabularies', () => {
    const functions = buildRankingFunctions(
      plan({
        weights: weights({ interest: 4 }),
        affinity: { categoryIds: ['cat-1'], topicIds: ['top-1', 'top-2'] },
      }),
    );

    expect(functions[1]).toEqual({
      filter: {
        bool: {
          should: [
            { terms: { categoryIds: ['cat-1'] } },
            { terms: { topicIds: ['top-1', 'top-2'] } },
          ],
          minimum_should_match: 1,
        },
      },
      weight: 4,
    });
  });

  it('scores popularity from both count fields with `missing: 0`, which needs no guard', () => {
    // Verified on the cluster: unlike a decay function, `field_value_factor`
    // given `missing` scores a document without the field at zero.
    const functions = buildRankingFunctions(plan({ weights: weights({ popularity: 2 }) }));
    const factors = functions.filter((entry) => 'field_value_factor' in entry);

    expect(
      factors.map((entry) => (entry['field_value_factor'] as { field: string }).field),
    ).toEqual(['reviewCount', 'memberCount']);
    for (const factor of factors) {
      expect(factor['field_value_factor']).toMatchObject({ modifier: 'log1p', missing: 0 });
      expect(factor).not.toHaveProperty('filter');
      // `1 / log1p(reference)`, so the term reaches 1 at the configured count.
      expect((factor['field_value_factor'] as { factor: number }).factor).toBeCloseTo(
        1 / Math.log1p(DEFAULT_SEARCH_RANKING_SCALES.popularityReference),
        10,
      );
    }
  });

  it('divides quality by the catalogued rating ceiling rather than a literal five', () => {
    const functions = buildRankingFunctions(
      plan({ weights: weights({ quality: 1 }), ratingScaleMax: 10 }),
    );
    expect(functions[1]).toMatchObject({
      field_value_factor: { field: 'rating', missing: 0, factor: 0.1 },
    });
  });

  it('weighs paid placement, and never SRCH-5’s pinned slots', () => {
    const functions = buildRankingFunctions(plan({ weights: weights({ sponsorship: 7 }) }));
    // `featured` is `masonry.featured.buy`. An editorial slot is pinned to the
    // first page by `SearchService` and is not a document field at all, so
    // nothing here can weigh one twice.
    expect(functions[1]).toEqual({ filter: { term: { featured: true } }, weight: 7 });
  });

  it('names each scale in the unit OpenSearch takes, halving at the configured value', () => {
    const functions = buildRankingFunctions(
      plan({
        weights: weights({ location: 1, date: 1 }),
        point: { lat: 1, lon: 2 },
        scales: { ...DEFAULT_SEARCH_RANKING_SCALES, locationScaleKm: 12, upcomingScaleDays: 3 },
      }),
    );

    expect(functions[1]).toMatchObject({
      gauss: { location: { scale: '12km', decay: 0.5, origin: { lat: 1, lon: 2 } } },
    });
    expect(functions[2]).toMatchObject({
      gauss: { startsAt: { scale: '3d', decay: 0.5, origin: NOW.toISOString() } },
    });
  });
});

/* -------------------------------------------------------------- the wrapper */

describe('applyRanking', () => {
  it('hands the query back untouched when nobody has set weights', () => {
    const asked = { bool: { filter: [] } };
    expect(applyRanking(asked, null, true)).toBe(asked);
  });

  it('hands it back untouched when every weight is zero or unanswerable', () => {
    // Otherwise a search would evaluate six functions per document to multiply
    // every score by exactly 1, and `fingerprintOf` would carry a signature
    // that expires cursors whenever an inert scale is nudged.
    const asked = { bool: { filter: [] } };
    expect(applyRanking(asked, plan(), true)).toBe(asked);
  });

  it('multiplies when the search has words and sums when it does not', () => {
    // A filter-only `bool` scores 0.0 on the cluster, so multiplying it by the
    // administrator's whole ranking would order a browse by document id.
    const ranked = plan({ weights: weights({ quality: 1 }) });
    expect(applyRanking({}, ranked, true)).toMatchObject({
      function_score: { score_mode: 'sum', boost_mode: 'multiply' },
    });
    expect(applyRanking({}, ranked, false)).toMatchObject({
      function_score: { score_mode: 'sum', boost_mode: 'sum' },
    });
  });
});

/* --------------------------------------------------------------- the bodies */

describe('the search bodies under a ranking', () => {
  const ranked = plan({ weights: weights({ quality: 2 }) });

  it('wraps the keyword query and leaves the sort alone, so `search_after` still works', () => {
    const body = buildSearchBody(query(), context({ ranking: ranked }));

    expect(functionsOf(body)).toHaveLength(2);
    // The filters are still inside, so the ranking changed the order and not
    // the result set…
    expect(wrapperOf(body)?.['query']).toMatchObject({
      bool: { filter: [{ term: { searchable: true } }] },
    });
    // …and the sort still ends in the id, which is what makes the cursor exact.
    expect(body['sort']).toEqual([{ _score: { order: 'desc' } }, { id: { order: 'asc' } }]);
  });

  it('produces the pre-SRCH-4 body when there is no ranking', () => {
    const body = buildSearchBody(query(), context());
    expect(body['query']).toHaveProperty('bool');
    expect(body['query']).not.toHaveProperty('function_score');
  });

  it('wraps both hybrid sub-queries, because a `hybrid` cannot be wrapped as a whole', () => {
    // OpenSearch refuses the outer wrap outright — "hybrid query must be a top
    // level query" — and its suggested alternative, a `bool` with `should`, is
    // the shape ADR-092 rejected. Both halves carry it rather than only the
    // keyword one, so a document the vector half alone retrieves is ranked too.
    const body = buildHybridBody(
      query(),
      context({ ranking: ranked }),
      {
        enabled: true,
        normalization: 'min_max',
        combination: 'arithmetic_mean',
        weights: { keyword: 0.7, semantic: 0.3 },
        knnK: 100,
        paginationDepth: 200,
        minQueryLength: 3,
      },
      [0.1, 0.2, 0.3],
      0,
    );

    const queries = (body['query'] as { hybrid: { queries: Record<string, unknown>[] } }).hybrid
      .queries;
    expect(queries[0]).toHaveProperty('function_score');
    expect(queries[1]).toHaveProperty('function_score');
    // The `hybrid` itself is still the top-level query.
    expect(body['query']).not.toHaveProperty('function_score');
    // And the halves are still in the order the blend's weights are matched to.
    expect(
      (queries[0] as { function_score: { query: unknown } }).function_score.query,
    ).toHaveProperty('bool');
    expect(
      (queries[1] as { function_score: { query: unknown } }).function_score.query,
    ).toHaveProperty('knn');
  });
});

/* ------------------------------------------------------------ the registry */

describe('ViewerAffinityRegistry', () => {
  it('unions its contributors and sorts, so one reader’s signature is stable', () => {
    const registry = new ViewerAffinityRegistry();
    registry.register({
      name: 'group',
      affinityOf: async () => ({ categoryIds: [], topicIds: ['t-b', 't-a'] }),
    });
    registry.register({
      name: 'event',
      affinityOf: async () => ({ categoryIds: ['c-1'], topicIds: ['t-a'] }),
    });

    return expect(registry.affinityOf('user-1')).resolves.toEqual({
      categoryIds: ['c-1'],
      topicIds: ['t-a', 't-b'],
    });
  });

  it('leaves out a contributor that throws, because one module’s outage is not a broken search', async () => {
    const registry = new ViewerAffinityRegistry();
    registry.register({
      name: 'broken',
      affinityOf: async () => {
        throw new Error('down');
      },
    });
    registry.register({
      name: 'group',
      affinityOf: async () => ({ categoryIds: [], topicIds: ['t-a'] }),
    });

    await expect(registry.affinityOf('user-1')).resolves.toEqual({
      categoryIds: [],
      topicIds: ['t-a'],
    });
  });

  it('refuses a second source under one name', () => {
    const registry = new ViewerAffinityRegistry();
    const contributor = { name: 'group', affinityOf: async () => EMPTY_VIEWER_AFFINITY };
    registry.register(contributor);
    expect(() => {
      registry.register(contributor);
    }).toThrow(/already registered/u);
  });
});

describe('the affinity a search actually uses', () => {
  it('caps each vocabulary, and keeps the same head every time', () => {
    const many = Array.from(
      { length: VIEWER_AFFINITY_MAX_TERMS + 25 },
      (_entry, index) => `t-${String(index).padStart(3, '0')}`,
    );
    const capped = capAffinity({ categoryIds: [], topicIds: many });

    expect(capped.topicIds).toHaveLength(VIEWER_AFFINITY_MAX_TERMS);
    // The head rather than a sample: a random cut would change the signature on
    // every request and expire every cursor it minted.
    expect(capped.topicIds[0]).toBe('t-000');
  });

  it('signs nothing for a viewer with no affinity, so a visitor’s cursor is the pre-SRCH-4 one', () => {
    expect(affinitySignature(EMPTY_VIEWER_AFFINITY)).toBe('');
  });

  it('signs differently once a reader joins something', () => {
    const before = affinitySignature({ categoryIds: [], topicIds: ['t-a'] });
    const after = affinitySignature({ categoryIds: [], topicIds: ['t-a', 't-b'] });
    expect(before).not.toBe(after);
    // And a cursor never carries what somebody is interested in: it is a
    // shareable URL parameter.
    expect(after).not.toContain('t-a');
  });

  it('ranks without affinity rather than failing when a module is slow', async () => {
    const registry = new ViewerAffinityRegistry();
    registry.register({
      name: 'slow',
      affinityOf: async () =>
        new Promise((resolve) => {
          const timer = setTimeout(() => {
            resolve({ categoryIds: [], topicIds: ['t-late'] });
          }, 5_000);
          timer.unref?.();
        }),
    });
    const cache = { get: async () => null, set: async () => 'OK' };
    const service = new ViewerAffinityService(cache as never, registry);

    await expect(service.affinityOf('user-1')).resolves.toEqual(EMPTY_VIEWER_AFFINITY);
  });

  it('answers nothing for a visitor without asking anybody', async () => {
    const registry = new ViewerAffinityRegistry();
    const asked = vi.fn(async () => EMPTY_VIEWER_AFFINITY);
    registry.register({ name: 'group', affinityOf: asked });
    const cache = { get: async () => null, set: async () => 'OK' };

    await expect(
      new ViewerAffinityService(cache as never, registry).affinityOf(undefined),
    ).resolves.toEqual(EMPTY_VIEWER_AFFINITY);
    expect(asked).not.toHaveBeenCalled();
  });

  it('survives a cache holding something of the wrong shape', async () => {
    const registry = new ViewerAffinityRegistry();
    registry.register({
      name: 'group',
      affinityOf: async () => ({ categoryIds: [], topicIds: ['t-a'] }),
    });
    const cache = { get: async () => '{"categoryIds":[1,2]}', set: async () => 'OK' };

    // Read back defensively rather than cast: a value of the wrong shape would
    // otherwise reach a `terms` clause and 400 the whole search.
    await expect(
      new ViewerAffinityService(cache as never, registry).affinityOf('user-1'),
    ).resolves.toEqual({ categoryIds: [], topicIds: ['t-a'] });
  });
});

/* -------------------------------------------------------------- the cursor */

describe('the cursor under a ranking', () => {
  it('is unchanged where no ranking runs, so cursors survive the deploy that added one', () => {
    expect(rankingSignatureOf(null, DEFAULT_SEARCH_RANKING_SCALES, 5, 'abc')).toBe('');
  });

  it('changes when a weight changes, when a scale changes, and when the reader does', () => {
    const base = rankingSignatureOf(weights({ quality: 1 }), DEFAULT_SEARCH_RANKING_SCALES, 5, '');
    expect(
      rankingSignatureOf(weights({ quality: 2 }), DEFAULT_SEARCH_RANKING_SCALES, 5, ''),
    ).not.toBe(base);
    expect(
      rankingSignatureOf(
        weights({ quality: 1 }),
        { ...DEFAULT_SEARCH_RANKING_SCALES, recencyScaleDays: 7 },
        5,
        '',
      ),
    ).not.toBe(base);
    expect(
      rankingSignatureOf(weights({ quality: 1 }), DEFAULT_SEARCH_RANKING_SCALES, 5, 'joined'),
    ).not.toBe(base);
  });

  it('is part of the fingerprint, beside the mode rather than inside the query', () => {
    expect(fingerprintOf(query(), 'keyword', 'sig-a')).not.toBe(
      fingerprintOf(query(), 'keyword', 'sig-b'),
    );
    // And the default is the pre-P83c fingerprint's shape, so the two callers
    // that pass nothing agree.
    expect(fingerprintOf(query(), 'keyword')).toBe(fingerprintOf(query(), 'keyword', ''));
  });

  it('refuses a cursor minted under different weights, and serves page one', async () => {
    const config = new FakeSearchConfig();
    const index = new FakeSearchIndex();
    index.hits = {
      total: 500,
      hits: Array.from({ length: 21 }, (_entry, position) => ({
        id: `doc-${String(position)}`,
        index: 'business',
        score: 1,
        sort: [1, `doc-${String(position)}`],
        source: { id: `doc-${String(position)}` },
        highlight: {},
      })),
    };
    const service = new SearchService(
      index as never,
      config as never,
      { tree: async () => [] } as never,
      {} as never,
      {} as never,
      { liveSlots: async () => [] } as never,
      { record: async () => undefined } as never,
    );

    config.set('ranking.weights', weights({ quality: 1 }));
    const first = await service.search(query({ limit: 20 }), { now: NOW });
    expect(first.nextCursor).not.toBeNull();

    // An administrator edits the weights while somebody is scrolling.
    config.set('ranking.weights', weights({ quality: 50 }));
    index.searches.length = 0;
    await service.search(query({ limit: 20, cursor: first.nextCursor as string }), { now: NOW });

    // The cursor belongs to an ordering that no longer exists, so page one is
    // served rather than an old position in a new order.
    expect(index.searches[0]?.body).not.toHaveProperty('search_after');
  });
});

/* -------------------------------------------------------------- the switch */

describe('rankingUsesSignals', () => {
  it('is false for no weights and for weights that are all zero', () => {
    expect(rankingUsesSignals(null)).toBe(false);
    expect(rankingUsesSignals(OFF)).toBe(false);
  });

  it('is true as soon as one term is worth something', () => {
    expect(rankingUsesSignals(weights({ sponsorship: 0.5 }))).toBe(true);
  });
});
