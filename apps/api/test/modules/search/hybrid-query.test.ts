/**
 * The hybrid query body, and the mode-and-cursor machinery around it
 * (`SRCH-2`; P83b · TASK-083b; ADR-092).
 *
 * The acceptance criterion is "hybrid query tests", and the integration suite
 * proves the *ranking* against a real cluster. What is proved here is the
 * things a cluster cannot tell you, each of which is a way for the feature to
 * be quietly wrong rather than broken:
 *
 *  - **the pipeline travels with every hybrid query.** Verified on the 3.8
 *    cluster: without it, `hybrid` returns the sub-queries concatenated, with
 *    sentinel scores and duplicate documents. A search that shipped without
 *    the pipeline would not error — it would return nonsense.
 *  - **the weights come out in the sub-queries' order.** The processor matches
 *    them positionally and nothing in the request says which is which, so a
 *    swap is the administrator's setting applied backwards, silently.
 *  - **the filters are inside the kNN clause as well as beside it.** Without
 *    them the vector half spends its whole `k` on documents the search
 *    excludes, and a city search gets semantic results from another city that
 *    are then thrown away.
 *  - **a cursor never crosses modes.** A keyword ordering and a hybrid
 *    ordering of the same query are different orderings, so resuming one in
 *    the other is results randomly going missing.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  SearchHybridSchema,
  SearchQuerySchema,
  type SearchHybrid,
  type SearchQuery,
} from '@jeiger/contracts';

import {
  buildHybridBody,
  type QueryBuildContext,
} from '../../../src/modules/search/query/query-builder.js';
import { SearchService, fingerprintOf } from '../../../src/modules/search/query/search.service.js';
import { FakeSearchConfig, FakeSearchIndex, searchDocument } from './support/fakes.js';

const NOW = new Date('2026-09-20T12:00:00.000Z');

const hybrid = (over: Partial<SearchHybrid> = {}): SearchHybrid =>
  SearchHybridSchema.parse({
    enabled: true,
    normalization: 'min_max',
    combination: 'arithmetic_mean',
    weights: { keyword: 0.7, semantic: 0.3 },
    knnK: 100,
    paginationDepth: 200,
    minQueryLength: 3,
    ...over,
  });

const context = (over: Partial<QueryBuildContext> = {}): QueryBuildContext => ({
  point: null,
  radiusKm: null,
  attributes: new Map(),
  typo: { enabled: false, minTermLength: 4, fuzziness: 'AUTO', prefixLength: 1, maxExpansions: 50 },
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
});

const query = (over: Partial<SearchQuery> = {}): SearchQuery =>
  SearchQuerySchema.parse({ q: 'coffee', ...over });

const VECTOR = [0.1, 0.2, 0.3];

/** The two sub-queries, in the order the weights are matched to them. */
function subQueriesOf(body: Record<string, unknown>): Record<string, unknown>[] {
  return (body['query'] as { hybrid: { queries: Record<string, unknown>[] } }).hybrid.queries;
}

/** The blend the inline pipeline carries. */
function weightsOf(body: Record<string, unknown>): number[] {
  const processors = (
    body['search_pipeline'] as {
      phase_results_processors: {
        'normalization-processor': { combination: { parameters: { weights: number[] } } };
      }[];
    }
  ).phase_results_processors;
  return processors[0]?.['normalization-processor'].combination.parameters.weights ?? [];
}

/* -------------------------------------------------------------- the body */

describe('buildHybridBody', () => {
  it('carries its normalization pipeline inline, because a hybrid query without one is nonsense', () => {
    const body = buildHybridBody(query(), context(), hybrid(), VECTOR, 0);

    const processors = (
      body['search_pipeline'] as { phase_results_processors?: Record<string, unknown>[] }
    ).phase_results_processors;
    expect(processors).toHaveLength(1);
    expect(processors?.[0]).toMatchObject({
      'normalization-processor': {
        normalization: { technique: 'min_max' },
        combination: { technique: 'arithmetic_mean' },
      },
    });
  });

  it('sends the keyword weight first, which is the order the sub-queries are in', () => {
    const body = buildHybridBody(
      query(),
      context(),
      hybrid({ weights: { keyword: 0.9, semantic: 0.1 } }),
      VECTOR,
      0,
    );

    const queries = subQueriesOf(body);
    // The first sub-query is the text one, the second is the vector one…
    expect(queries[0]).toHaveProperty('bool');
    expect(queries[1]).toHaveProperty('knn');
    // …so these weights mean "mostly keyword", which is what was configured.
    expect(weightsOf(body)).toEqual([0.9, 0.1]);
  });

  it('puts the same filters inside the kNN clause, so `k` is not spent on excluded documents', () => {
    const body = buildHybridBody(query({ openNow: true }), context(), hybrid(), VECTOR, 0);

    const queries = subQueriesOf(body);
    const textFilters = (queries[0] as { bool: { filter: unknown[] } }).bool.filter;
    const knnFilters = (
      queries[1] as { knn: { embedding: { filter: { bool: { filter: unknown[] } } } } }
    ).knn.embedding.filter.bool.filter;
    expect(knnFilters).toEqual(textFilters);
    // And the filters are the real ones, not an empty array that would make
    // this assertion vacuously true.
    expect(textFilters).toContainEqual({ term: { searchable: true } });
  });

  it('declares its pagination depth and pages with an offset, because `search_after` is refused', () => {
    const body = buildHybridBody(query(), context(), hybrid({ paginationDepth: 120 }), VECTOR, 40);

    expect(body['from']).toBe(40);
    expect(body['size']).toBe(21);
    expect(
      (body['query'] as { hybrid: { pagination_depth: number } }).hybrid.pagination_depth,
    ).toBe(120);
    // No sort at all: `hybrid` rejects `_score` beside any other criterion, and
    // the processor's combined score is the ordering.
    expect(body).not.toHaveProperty('sort');
    expect(body).not.toHaveProperty('search_after');
  });

  it('asks for `k` nearest, so the depth bound and the vector reach are separate numbers', () => {
    const body = buildHybridBody(query(), context(), hybrid({ knnK: 64 }), VECTOR, 0);
    const knn = subQueriesOf(body)[1] as { knn: { embedding: Record<string, unknown> } };
    expect(knn.knn.embedding).toMatchObject({ k: 64, vector: VECTOR });
  });

  it('still highlights, so a hybrid result renders the same card as a keyword one', () => {
    expect(buildHybridBody(query(), context(), hybrid(), VECTOR, 0)).toHaveProperty('highlight');
  });
});

/** A full page, so `hasMore` is true and a cursor is minted. */
function fullPage(index: FakeSearchIndex, size: number): void {
  index.hits = {
    total: 500,
    hits: Array.from({ length: size + 1 }, (_entry, position) => ({
      id: `doc-${String(position)}`,
      index: 'business',
      score: 1,
      sort: [1, `doc-${String(position)}`],
      source: { ...searchDocument(), id: `doc-${String(position)}` },
      highlight: {},
    })),
  };
}

/* ------------------------------------------------- the mode and the cursor */

describe('SearchService in hybrid mode', () => {
  const vectors = { vectorFor: vi.fn<() => Promise<readonly number[] | null>>() };

  function build(config: FakeSearchConfig, index: FakeSearchIndex): SearchService {
    return new SearchService(
      index as never,
      config as never,
      { tree: async () => [] } as never,
      {} as never,
      {} as never,
      { liveSlots: async () => [] } as never,
      { record: async () => undefined } as never,
      undefined,
      vectors as never,
    );
  }

  function ready(over: Partial<SearchHybrid> = {}): {
    config: FakeSearchConfig;
    index: FakeSearchIndex;
    service: SearchService;
  } {
    const config = new FakeSearchConfig();
    config.set('search.hybrid', hybrid(over));
    config.set('search.vector', { enabled: true, dimension: 3 });
    const index = new FakeSearchIndex();
    return { config, index, service: build(config, index) };
  }

  it('runs the hybrid body when a vector is available', async () => {
    const { index, service } = ready();
    vectors.vectorFor.mockResolvedValue(VECTOR);

    await service.search(query(), { now: NOW });

    expect(index.searches[0]?.body).toHaveProperty('search_pipeline');
  });

  it('runs the keyword body when the vendor could not answer, which is what it always did', async () => {
    const { index, service } = ready();
    vectors.vectorFor.mockResolvedValue(null);

    await service.search(query(), { now: NOW });

    expect(index.searches[0]?.body).not.toHaveProperty('search_pipeline');
    expect(index.searches[0]?.body).toHaveProperty('sort');
  });

  it('never buys an embedding for a blend that weights it at zero', async () => {
    const { service } = ready({ weights: { keyword: 1, semantic: 0 } });
    vectors.vectorFor.mockClear();

    await service.search(query(), { now: NOW });

    expect(vectors.vectorFor).not.toHaveBeenCalled();
  });

  it('never buys one for a caller who asked for a different ordering', async () => {
    const { service } = ready();
    vectors.vectorFor.mockClear();

    await service.search(query({ sort: 'rating' }), { now: NOW });

    expect(vectors.vectorFor).not.toHaveBeenCalled();
  });

  it('mints an offset cursor, and resumes it at the right page', async () => {
    const { index, service } = ready();
    vectors.vectorFor.mockResolvedValue(VECTOR);
    fullPage(index, 20);

    const first = await service.search(query({ limit: 20 }), { now: NOW });
    expect(first.nextCursor).not.toBeNull();

    await service.search(query({ limit: 20, cursor: first.nextCursor as string }), { now: NOW });
    expect(index.searches[1]?.body['from']).toBe(20);
  });

  it('ends the scroll rather than resuming a keyword ordering when the vector is gone', async () => {
    const { index, service } = ready();
    vectors.vectorFor.mockResolvedValue(VECTOR);
    fullPage(index, 20);

    const first = await service.search(query({ limit: 20 }), { now: NOW });

    // The cache expired, the vendor went down, an operator flipped the blend —
    // from here the platform cannot reproduce the ordering this cursor is a
    // position in.
    vectors.vectorFor.mockResolvedValue(null);
    const second = await service.search(query({ limit: 20, cursor: first.nextCursor as string }), {
      now: NOW,
    });

    expect(second).toMatchObject({ items: [], hasMore: false, nextCursor: null });
    // And nothing was searched for: serving page one again would read as an
    // infinite scroll that jumped to the top.
    expect(index.searches).toHaveLength(1);
  });

  it('stops at the configured depth, because that is as far as the shape can page', async () => {
    const { index, service } = ready({ knnK: 40, paginationDepth: 40 });
    vectors.vectorFor.mockResolvedValue(VECTOR);
    fullPage(index, 20);

    const first = await service.search(query({ limit: 20 }), { now: NOW });
    expect(first.hasMore).toBe(true);

    const second = await service.search(query({ limit: 20, cursor: first.nextCursor as string }), {
      now: NOW,
    });
    // `from` would be 40, which is the depth: there is no page after this one
    // even though the cluster still has hits.
    expect(second.hasMore).toBe(false);
    expect(second.nextCursor).toBeNull();
  });

  it('asks for sponsored slots on the first page and not on the second', async () => {
    const config = new FakeSearchConfig();
    config.set('search.hybrid', hybrid());
    config.set('search.vector', { enabled: true, dimension: 3 });
    const index = new FakeSearchIndex();
    const slots: unknown[] = [];
    const service = new SearchService(
      index as never,
      config as never,
      { tree: async () => [] } as never,
      {} as never,
      {} as never,
      {
        liveSlots: async (type: string) => {
          slots.push(type);
          return [];
        },
      } as never,
      { record: async () => undefined } as never,
      undefined,
      vectors as never,
    );

    vectors.vectorFor.mockResolvedValue(VECTOR);
    fullPage(index, 20);

    const first = await service.search(query({ limit: 20 }), { now: NOW });
    const asked = slots.length;
    expect(asked).toBeGreaterThan(0);

    await service.search(query({ limit: 20, cursor: first.nextCursor as string }), { now: NOW });
    // A pinned result repeated at every scroll step would be one placement
    // shown ten times — the rule the keyword path already follows, and the
    // offset cursor must not lose it.
    expect(slots).toHaveLength(asked);
  });
});

/* ----------------------------------------------------------- fingerprints */

describe('fingerprintOf', () => {
  it('distinguishes the two modes, so a cursor cannot cross between them', () => {
    expect(fingerprintOf(query(), 'keyword')).not.toBe(fingerprintOf(query(), 'hybrid'));
  });

  it('still distinguishes two different queries in one mode', () => {
    expect(fingerprintOf(query({ q: 'coffee' }), 'hybrid')).not.toBe(
      fingerprintOf(query({ q: 'tea' }), 'hybrid'),
    );
  });

  it('ignores the page size and the cursor, which are about paging rather than ordering', () => {
    const base = fingerprintOf(query({ limit: 20 }), 'hybrid');
    expect(fingerprintOf(query({ limit: 50 }), 'hybrid')).toBe(base);
  });

  it('defaults to keyword, so every caller that predates P83b still agrees with itself', () => {
    expect(fingerprintOf(query())).toBe(fingerprintOf(query(), 'keyword'));
  });
});
