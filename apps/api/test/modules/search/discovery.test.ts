/**
 * `SRCH-4` · P83e — the discovery shelves (ADR-094; feature map §5 row 6).
 *
 * The bodies are the design, so most of this reads them: a shelf's pool is what
 * its name promises, and a mistake in one is a shelf that lies without failing.
 * The cluster-side halves — that `random_score` actually shuffles and that a
 * weight actually reorders — are `test/integration/search-discovery.integration.test.ts`,
 * because neither can be proved by inspecting a query.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DISCOVERY_SHELVES,
  DEFAULT_SEARCH_RANKING_SCALES,
  discoverySeedOf,
  type DiscoveryShelfKey,
  type SearchEntityType,
} from '@jeiger/contracts';

import {
  buildPoolFilters,
  buildShelfBody,
  indexesFor,
  shelfIsDrawable,
  shelfNeedsLocation,
  type DiscoveryPlan,
} from '../../../src/modules/search/discovery/discovery-pools.js';
import { rankPairs } from '../../../src/modules/search/discovery/related-queries.builder.js';
import { DiscoveryService } from '../../../src/modules/search/discovery/discovery.service.js';
import { SuggestedInterestsService } from '../../../src/modules/search/discovery/suggested-interests.service.js';
import { RelatedQueriesService } from '../../../src/modules/search/discovery/related-queries.service.js';
import { EMPTY_VIEWER_AFFINITY } from '../../../src/modules/search/ranking/viewer-affinity.registry.js';
import type { SearchRankingPlan } from '../../../src/modules/search/ranking/ranking-functions.js';
import { FakeSearchConfig, FakeSearchIndex, searchDocument } from './support/fakes.js';

const NOW = new Date('2026-09-20T12:00:00.000Z');
const ALL_TYPES: SearchEntityType[] = ['business', 'product', 'group', 'event'];

function plan(overrides: Partial<DiscoveryPlan> = {}): DiscoveryPlan {
  return {
    ranking: null,
    scales: DEFAULT_SEARCH_RANKING_SCALES,
    point: null,
    region: 'gb',
    seedDay: '2026-09-20',
    now: NOW,
    limit: 10,
    enabledTypes: ALL_TYPES,
    ...overrides,
  };
}

function rankingPlan(
  weights: Partial<SearchRankingPlan['weights']> = {},
  affinity = EMPTY_VIEWER_AFFINITY,
): SearchRankingPlan {
  return {
    weights: {
      location: 0,
      interest: 0,
      date: 0,
      popularity: 0,
      quality: 0,
      sponsorship: 0,
      ...weights,
    },
    scales: DEFAULT_SEARCH_RANKING_SCALES,
    ratingScaleMax: 5,
    affinity,
    point: null,
    now: NOW,
    signature: 'sig',
  };
}

/** The filter clauses of a shelf's body, for reading. */
function filtersOf(shelf: DiscoveryShelfKey, discovery = plan()): Record<string, unknown>[] {
  return buildPoolFilters(shelf, discovery);
}

describe('a shelf draws only what this deployment serves', () => {
  it('narrows its own catalogue by `search.index_rules`', () => {
    expect(indexesFor('hot_and_new', plan())).toEqual(ALL_TYPES);
    expect(indexesFor('hot_and_new', plan({ enabledTypes: ['business'] }))).toEqual(['business']);
  });

  it('is not drawable at all when every type it wants is turned off', () => {
    expect(shelfIsDrawable('suggested_groups', plan({ enabledTypes: ['business'] }))).toBe(false);
    // And says nothing about why: an administrator's decision is not a reader's
    // problem to solve, unlike a missing location. `near_you` draws from all
    // four, so turning every one of them off is what silences it.
    expect(shelfIsDrawable('near_you', plan({ enabledTypes: [] }))).toBe(false);
    expect(shelfNeedsLocation('near_you', plan({ enabledTypes: [] }))).toBe(false);
  });

  it('filters on `entityType` as well as choosing indexes', () => {
    // The belt that matters: a type turned off must stop being returned even
    // though its index still exists and still holds documents.
    expect(filtersOf('popular')).toContainEqual({
      terms: { entityType: ['business', 'product', 'group'] },
    });
  });

  it('filters every shelf on `searchable`', () => {
    for (const shelf of DISCOVERY_SHELVES) {
      expect(filtersOf(shelf)).toContainEqual({ term: { searchable: true } });
    }
  });
});

describe('each shelf is the pool its name promises', () => {
  it('Hot & New is what appeared inside the recency scale', () => {
    expect(filtersOf('hot_and_new')).toContainEqual({
      // 90 days before NOW.
      range: { createdAt: { gte: '2026-06-22T12:00:00.000Z' } },
    });
  });

  it('Popular is what enough people reviewed or joined', () => {
    expect(filtersOf('popular')).toContainEqual({
      bool: {
        should: [{ range: { reviewCount: { gte: 50 } } }, { range: { memberCount: { gte: 50 } } }],
        minimum_should_match: 1,
      },
    });
  });

  it('Near you is what is inside the location scale of the caller', () => {
    const near = plan({ point: { lat: 51.5, lon: -0.1 } });
    expect(filtersOf('near_you', near)).toContainEqual({
      geo_distance: { distance: '50km', location: { lat: 51.5, lon: -0.1 } },
    });
  });

  it('suggested events are ahead of now and inside the upcoming scale', () => {
    expect(filtersOf('suggested_events')).toContainEqual({
      range: {
        startsAt: { gte: '2026-09-20T12:00:00.000Z', lte: '2026-10-20T12:00:00.000Z' },
      },
    });
  });

  /**
   * The guarantee the whole design exists for: a weight cannot rename a shelf.
   * Hot & New under a huge `popularity` weight is still only new things.
   */
  it('keeps its pool whatever the administrator weighted', () => {
    const weighted = plan({ ranking: rankingPlan({ popularity: 100 }) });
    expect(filtersOf('hot_and_new', weighted)).toContainEqual({
      range: { createdAt: { gte: '2026-06-22T12:00:00.000Z' } },
    });
  });
});

describe('Recommended is the only shelf the viewer narrows', () => {
  const affinity = { categoryIds: ['cat-1'], topicIds: ['topic-1'] };

  it('filters to what the viewer has shown affinity for', () => {
    const viewer = plan({ ranking: rankingPlan({ interest: 5 }, affinity) });
    expect(filtersOf('recommended', viewer)).toContainEqual({
      bool: {
        should: [{ terms: { categoryIds: ['cat-1'] } }, { terms: { topicIds: ['topic-1'] } }],
        minimum_should_match: 1,
      },
    });
  });

  /**
   * A reader the platform knows nothing about must not be shown an empty
   * Recommended shelf: the honest answer is the market's own selection.
   */
  it('is the whole directory for a viewer with no affinity', () => {
    const anonymous = filtersOf('recommended');
    expect(anonymous).toHaveLength(2);
    expect(anonymous).toContainEqual({ term: { searchable: true } });
  });

  it('does not narrow Hot & New, Popular or Near you by the viewer', () => {
    const viewer = plan({
      ranking: rankingPlan({ interest: 5 }, affinity),
      point: { lat: 1, lon: 2 },
    });
    for (const shelf of ['hot_and_new', 'popular', 'near_you'] as const) {
      expect(JSON.stringify(filtersOf(shelf, viewer))).not.toContain('cat-1');
    }
  });
});

describe('Near you needs a point', () => {
  it('is not drawable without one, and says so', () => {
    expect(shelfIsDrawable('near_you', plan())).toBe(false);
    expect(shelfNeedsLocation('near_you', plan())).toBe(true);
  });

  it('is drawable with one', () => {
    const near = plan({ point: { lat: 51.5, lon: -0.1 } });
    expect(shelfIsDrawable('near_you', near)).toBe(true);
    expect(shelfNeedsLocation('near_you', near)).toBe(false);
  });

  /** Belt and braces: a body built past the guard is still not the whole index. */
  it('adds no geo clause with no point, rather than a wrong one', () => {
    expect(JSON.stringify(filtersOf('near_you'))).not.toContain('geo_distance');
  });
});

describe('what orders a shelf', () => {
  it('is a seeded shuffle when nothing is weighted', () => {
    const body = buildShelfBody('popular', plan()) as {
      query: { function_score: { random_score: { seed: number; field: string } } };
    };
    expect(body.query.function_score.random_score).toEqual({
      seed: discoverySeedOf('popular', 'gb', '2026-09-20'),
      field: 'id',
    });
  });

  it('is the administrator’s weights when something is', () => {
    const body = buildShelfBody('popular', plan({ ranking: rankingPlan({ quality: 10 }) })) as {
      query: { function_score: { functions: unknown[]; boost_mode: string } };
    };
    // A wordless query has no relevance to modulate, so the terms *are* the
    // order — ADR-093's fourth cluster fact.
    expect(body.query.function_score.boost_mode).toBe('sum');
    expect(body.query.function_score.functions).toContainEqual({
      field_value_factor: { field: 'rating', missing: 0, factor: 0.2 },
      weight: 10,
    });
    expect(JSON.stringify(body)).not.toContain('random_score');
  });

  /**
   * The case a re-derived condition would get wrong: weights are set, but the
   * only weighted term cannot be answered for this request, so `applyRanking`
   * hands the query back and the pool would score 0.0 for everything.
   */
  it('falls back to the shuffle when every weighted term is unanswerable', () => {
    const body = buildShelfBody(
      'popular',
      // A location weight with no point: nothing to decay from.
      plan({ ranking: rankingPlan({ location: 10 }) }),
    );
    expect(JSON.stringify(body)).toContain('random_score');
  });

  it('gives two shelves of one page different shuffles', () => {
    const seeds = DISCOVERY_SHELVES.map((shelf) => {
      const body = buildShelfBody(shelf, plan()) as {
        query: { function_score: { random_score: { seed: number } } };
      };
      return body.query.function_score.random_score.seed;
    });
    expect(new Set(seeds).size).toBe(DISCOVERY_SHELVES.length);
  });

  it('sorts by score and then by id, so the order is total', () => {
    const body = buildShelfBody('popular', plan()) as { sort: unknown[]; size: number };
    expect(body.sort).toEqual([{ _score: { order: 'desc' } }, { id: { order: 'asc' } }]);
    // A shelf is a shelf: no `size + 1`, because there is no next page to report.
    expect(body.size).toBe(10);
  });
});

/* -------------------------------------------------------------- the service */

describe('DiscoveryService', () => {
  let index: FakeSearchIndex;
  let config: FakeSearchConfig;
  let service: DiscoveryService;

  beforeEach(() => {
    index = new FakeSearchIndex();
    config = new FakeSearchConfig();
    service = new DiscoveryService(
      index as never,
      config as never,
      { affinityOf: async () => EMPTY_VIEWER_AFFINITY } as never,
    );
  });

  it('draws every shelf when the caller names none', async () => {
    const response = await service.shelves({}, { region: 'gb', now: NOW });
    expect(response.shelves.map((shelf) => shelf.key)).toEqual([...DISCOVERY_SHELVES]);
    expect(response.seedDay).toBe('2026-09-20');
  });

  it('draws only the shelves the caller names, in the order asked', async () => {
    const response = await service.shelves(
      { shelves: ['popular', 'recommended'] },
      { region: 'gb', now: NOW },
    );
    expect(response.shelves.map((shelf) => shelf.key)).toEqual(['popular', 'recommended']);
  });

  it('never searches the people index, whatever `search.index_rules` says', async () => {
    config.set('search.index_rules', {
      business: true,
      product: true,
      group: true,
      event: true,
      people: true,
    });
    await service.shelves({}, { region: 'gb', now: NOW });
    const searched = index.searches.flatMap((search) => [...search.indexes]);
    expect(searched).not.toContain('people');
    expect(searched.length).toBeGreaterThan(0);
  });

  it('reports a missing location on Near you rather than drawing the world', async () => {
    const response = await service.shelves({ shelves: ['near_you'] }, { region: 'gb', now: NOW });
    expect(response.shelves[0]).toEqual({
      key: 'near_you',
      items: [],
      unavailableReason: 'location_required',
    });
    expect(index.searches).toHaveLength(0);
  });

  /**
   * A discovery page is several independent questions, and a reader is better
   * served by five bands than by an error.
   */
  it('loses one shelf rather than the page when a query fails', async () => {
    let call = 0;
    vi.spyOn(index, 'search').mockImplementation(async () => {
      call += 1;
      if (call === 1) throw new Error('cluster said no');
      return { total: 0, hits: [] };
    });

    const response = await service.shelves(
      { shelves: ['recommended', 'popular'] },
      { region: 'gb', now: NOW },
    );
    expect(response.shelves).toHaveLength(2);
    expect(response.shelves.every((shelf) => shelf.items.length === 0)).toBe(true);
  });

  it('presents hits as result cards, and never as sponsored', async () => {
    index.hits = {
      total: 1,
      hits: [
        {
          id: 'doc-1',
          index: 'business_index',
          score: 1,
          sort: null,
          source: searchDocument({ id: 'doc-1', name: 'The Bar' }) as unknown as Record<
            string,
            unknown
          >,
          highlight: {},
        },
      ],
    };

    const response = await service.shelves({ shelves: ['popular'] }, { region: 'gb', now: NOW });
    const card = response.shelves[0]?.items[0] as { name: string; sponsored: boolean };
    expect(card.name).toBe('The Bar');
    // A shelf pins no editorial slot and runs no auction.
    expect(card.sponsored).toBe(false);
  });

  it('caps the caller’s limit at `search.max_result_count`', async () => {
    config.set('search.max_result_count', 5);
    await service.shelves({ shelves: ['popular'], limit: 500 }, { region: 'gb', now: NOW });
    expect((index.searches[0]?.body as { size: number } | undefined)?.size).toBe(5);
  });

  it('ranks by `recommendation.weights` once an administrator sets them', async () => {
    config.set('recommendation.weights', {
      location: 0,
      interest: 0,
      date: 0,
      popularity: 0,
      quality: 7,
      sponsorship: 0,
    });

    await service.shelves({ shelves: ['popular'] }, { region: 'gb', now: NOW });
    const body = JSON.stringify(index.searches[0]?.body);
    expect(body).toContain('"weight":7');
    expect(body).not.toContain('random_score');
  });

  /** The shipped state: no row, no ranking, and a stable daily selection. */
  it('shuffles when `recommendation.weights` is unset', async () => {
    await service.shelves({ shelves: ['popular'] }, { region: 'gb', now: NOW });
    expect(JSON.stringify(index.searches[0]?.body)).toContain('random_score');
  });
});

/* --------------------------------------------------- suggested interests */

/** A taxonomy row, in the shape `TopicService.list()` answers with. */
const topic = (id: string, name: string, status = 'active'): unknown => ({
  id,
  name,
  slug: name.toLowerCase(),
  description: null,
  status,
  mergedIntoId: null,
  createdAt: NOW.toISOString(),
  updatedAt: NOW.toISOString(),
});

function buildInterests(
  buckets: { key: string; doc_count: number }[],
  topics: unknown[],
  affinityTopicIds: string[] = [],
): { service: SuggestedInterestsService; bodies: Record<string, unknown>[] } {
  const bodies: Record<string, unknown>[] = [];
  const index = {
    aggregate: async (_types: unknown, body: Record<string, unknown>) => {
      bodies.push(body);
      return { topics: { buckets } };
    },
  };
  const service = new SuggestedInterestsService(
    index as never,
    new FakeSearchConfig() as never,
    { list: async () => topics } as never,
    {
      affinityOf: async () => ({ categoryIds: [], topicIds: affinityTopicIds }),
    } as never,
  );
  return { service, bodies };
}

describe('SuggestedInterestsService', () => {
  it('counts the topics on the documents the viewer’s topics appear on', async () => {
    const { service, bodies } = buildInterests(
      [{ key: 't2', doc_count: 9 }],
      [topic('t2', 'Jazz')],
      ['t1'],
    );
    const interests = await service.suggest({ userId: 'user-1' });

    expect(JSON.stringify(bodies[0])).toContain('"topicIds":["t1"]');
    expect(interests).toEqual([{ topicId: 't2', slug: 'jazz', label: 'Jazz', documentCount: 9 }]);
  });

  it('removes the topics the viewer already has', async () => {
    const { service } = buildInterests(
      [
        { key: 't1', doc_count: 20 },
        { key: 't2', doc_count: 9 },
      ],
      [topic('t1', 'Rock'), topic('t2', 'Jazz')],
      ['t1'],
    );
    const interests = await service.suggest({ userId: 'user-1' });
    expect(interests.map((interest) => interest.topicId)).toEqual(['t2']);
  });

  /** A visitor gets the market's topics: the pool is every searchable row. */
  it('counts the whole directory for a reader with no affinity', async () => {
    const { service, bodies } = buildInterests(
      [{ key: 't1', doc_count: 3 }],
      [topic('t1', 'Rock')],
    );
    await service.suggest({});

    // The pool is every searchable row — no `terms` clause narrowing it to the
    // viewer's topics. Asserted on the query rather than the whole body,
    // because the aggregation itself names `topicIds` as the field it counts.
    expect(bodies[0]?.query).toEqual({ bool: { filter: [{ term: { searchable: true } }] } });
  });

  it('drops a topic the catalogue no longer lists, rather than showing its id', async () => {
    const { service } = buildInterests([{ key: 'gone', doc_count: 4 }], []);
    expect(await service.suggest({})).toEqual([]);
  });

  /** Inviting somebody into a switched-off topic is worse than one fewer. */
  it('drops a disabled topic', async () => {
    const { service } = buildInterests(
      [{ key: 't1', doc_count: 4 }],
      [topic('t1', 'Retired', 'disabled')],
    );
    expect(await service.suggest({})).toEqual([]);
  });
});

/* ------------------------------------------------------- related queries */

function buildRelated(rows: { related: string; score: number }[]): {
  service: RelatedQueriesService;
  queries: unknown[][];
} {
  const queries: unknown[][] = [];
  const dataSource = {
    query: async (_sql: string, parameters: unknown[]) => {
      queries.push(parameters);
      return rows;
    },
  };
  return {
    service: new RelatedQueriesService(dataSource as never, new FakeSearchConfig() as never),
    queries,
  };
}

describe('RelatedQueriesService', () => {
  it('normalises the phrase before looking it up, and says which it answered', async () => {
    const { service, queries } = buildRelated([{ related: 'thai', score: 0.4 }]);
    const response = await service.relatedTo('  Thai   Food ');

    expect(queries[0]?.[0]).toBe('thai food');
    expect(response.query).toBe('thai food');
    expect(response.related).toEqual([{ text: 'thai', score: 0.4 }]);
  });

  it('answers nothing for an empty phrase without touching the database', async () => {
    const { service, queries } = buildRelated([]);
    expect(await service.relatedTo('   ')).toEqual({ query: '', related: [] });
    expect(queries).toHaveLength(0);
  });
});

/* ------------------------------------------------ the nightly build's rule */

describe('rankPairs', () => {
  const found = new Map<string, string[]>([
    ['coffee', ['a', 'b', 'c']],
    ['espresso', ['a', 'b', 'd']],
    ['plumber', ['x', 'y', 'z']],
  ]);

  it('relates phrases whose results overlap, in both directions', () => {
    const pairs = rankPairs(found, 0.1, 8);
    expect(pairs).toContainEqual({ query: 'coffee', related: 'espresso', score: 0.5, rank: 1 });
    expect(pairs).toContainEqual({ query: 'espresso', related: 'coffee', score: 0.5, rank: 1 });
  });

  it('relates nothing to a phrase that finds different things', () => {
    const pairs = rankPairs(found, 0.1, 8);
    expect(pairs.some((pair) => pair.query === 'plumber')).toBe(false);
    expect(pairs.some((pair) => pair.related === 'plumber')).toBe(false);
  });

  it('drops a pair below the overlap floor', () => {
    expect(rankPairs(found, 0.9, 8)).toEqual([]);
  });

  it('keeps each phrase’s best `maxPerQuery`, strongest first', () => {
    const many = new Map<string, string[]>([
      ['seed', ['a', 'b', 'c', 'd']],
      ['near', ['a', 'b', 'c', 'd']],
      ['far', ['a', 'b', 'c', 'z']],
      ['further', ['a', 'b', 'y', 'z']],
    ]);
    const pairs = rankPairs(many, 0.1, 2).filter((pair) => pair.query === 'seed');

    expect(pairs.map((pair) => pair.related)).toEqual(['near', 'far']);
    expect(pairs.map((pair) => pair.rank)).toEqual([1, 2]);
    expect(pairs[0]!.score).toBeGreaterThan(pairs[1]!.score);
  });

  /**
   * The top N of a symmetric relation is not symmetric: with room for one
   * relation each, a phrase may keep a partner that did not keep it.
   */
  it('lets each phrase keep its own best, which need not agree', () => {
    const asymmetric = new Map<string, string[]>([
      ['broad', ['a', 'b', 'c', 'd', 'e', 'f']],
      ['narrow', ['a', 'b', 'c']],
      ['twin', ['a', 'b', 'c', 'd', 'e', 'g']],
    ]);
    const pairs = rankPairs(asymmetric, 0.05, 1);

    expect(pairs.find((pair) => pair.query === 'narrow')?.related).toBe('broad');
    expect(pairs.find((pair) => pair.query === 'broad')?.related).toBe('twin');
  });

  it('is deterministic, so two builds of the same data agree', () => {
    expect(rankPairs(found, 0.1, 8)).toEqual(rankPairs(found, 0.1, 8));
  });
});
