/**
 * Three thin search seams called directly: the discovery routes (P83e), the
 * venue finder the restaurant module asks (P44), and the `indexer` queue's
 * dispatcher (P41 · P83b · P83e).
 */

import { UnrecoverableError } from 'bullmq';
import { describe, expect, it } from 'vitest';

import { DiscoveryController } from '../../../src/modules/search/discovery/discovery.controller.js';
import type { DiscoveryService } from '../../../src/modules/search/discovery/discovery.service.js';
import type { RelatedQueriesService } from '../../../src/modules/search/discovery/related-queries.service.js';
import type { SuggestedInterestsService } from '../../../src/modules/search/discovery/suggested-interests.service.js';
import { VenueIndexService } from '../../../src/modules/search/query/venue-index.service.js';
import type { SearchIndexService } from '../../../src/modules/search/index/search-index.service.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import { IndexerProcessor } from '../../../src/modules/search/reindex/indexer.processor.js';
import type { ReindexService } from '../../../src/modules/search/reindex/reindex.service.js';
import type { RebuildService } from '../../../src/modules/search/reindex/rebuild.service.js';
import type { RelatedQueriesBuilder } from '../../../src/modules/search/discovery/related-queries.builder.js';
import { INDEXER_JOBS } from '../../../src/modules/search/search.constants.js';
import { FakeQueues } from '../notification/support/fakes.js';
import { ACTOR, CATEGORY } from './support/fakes.js';

/* -------------------------------------------------------------- discovery */

function controller() {
  const seen: unknown[][] = [];
  const record =
    (name: string, answer: unknown) =>
    async (...args: unknown[]) => {
      seen.push([name, ...args]);
      return answer;
    };
  const instance = new DiscoveryController(
    { shelves: record('shelves', { shelves: [] }) } as unknown as DiscoveryService,
    { suggest: record('interests', ['t-1']) } as unknown as SuggestedInterestsService,
    { relatedTo: record('related', { related: [] }) } as unknown as RelatedQueriesService,
  );
  return { instance, seen };
}

describe('DiscoveryController', () => {
  it('passes shelves, limit, region, viewer and a whole point', async () => {
    const { instance, seen } = controller();
    await instance.shelves(
      { shelves: ['popular'], limit: 6, lat: 51.5, lon: -0.1 } as never,
      { geo: { country: 'GB' }, user: { id: ACTOR } } as never,
    );
    expect(seen[0]).toEqual([
      'shelves',
      { shelves: ['popular'], limit: 6 },
      { region: 'GB', userId: ACTOR, point: { lat: 51.5, lon: -0.1 } },
    ]);
  });

  it('drops half a point, and every absent field', async () => {
    const { instance, seen } = controller();
    await instance.shelves({ lat: 51.5 } as never, {} as never);
    expect(seen[0]).toEqual(['shelves', {}, { point: null }]);
  });

  it('suggests interests for a signed-in reader or a visitor', async () => {
    const { instance, seen } = controller();
    expect(
      await instance.suggestedInterests(
        { limit: 5 } as never,
        {
          geo: { country: 'FR' },
          user: { id: ACTOR },
        } as never,
      ),
    ).toEqual({ interests: ['t-1'] });
    await instance.suggestedInterests({} as never, {} as never);
    expect(seen[0]).toEqual(['interests', { region: 'FR', userId: ACTOR }, 5]);
    expect(seen[1]).toEqual(['interests', {}, undefined]);
  });

  it('answers the related phrases for a query', async () => {
    const { instance, seen } = controller();
    expect(await instance.relatedQueries({ q: 'tea' } as never)).toEqual({ related: [] });
    expect(seen[0]).toEqual(['related', 'tea']);
  });
});

/* ------------------------------------------------------------ venue index */

function service() {
  const bodies: Record<string, unknown>[] = [];
  const index = {
    search: async (indexes: readonly string[], body: Record<string, unknown>) => {
      expect(indexes).toEqual(['business']);
      bodies.push(body);
      return { total: 2, hits: [{ id: 'b-1' }, { id: 'b-2' }] };
    },
  } as unknown as SearchIndexService;
  const config = {
    get: async () => ({ enabled: true, minWordLengthOneTypo: 4, minWordLengthTwoTypos: 8 }),
  } as unknown as ConfigStore;
  return { venues: new VenueIndexService(index, config), bodies };
}

describe('VenueIndexService.find', () => {
  it('filters to venue-capable listings and ranks by relevance with no centre', async () => {
    const { venues, bodies } = service();
    expect(await venues.find({ limit: 10 })).toEqual(['b-1', 'b-2']);
    const body = bodies[0] as {
      size: number;
      query: { bool: Record<string, unknown> };
      sort: unknown[];
    };
    expect(body.size).toBe(10);
    expect(body.query.bool['filter']).toEqual([{ term: { venueCapable: true } }]);
    expect(body.query.bool).not.toHaveProperty('should');
    expect(body.sort[0]).toEqual({ _score: { order: 'desc' } });
  });

  it('adds capacity, category, distance and text, and sorts nearest first', async () => {
    const { venues, bodies } = service();
    await venues.find({
      limit: 5,
      minCapacity: 40,
      categoryId: CATEGORY,
      center: { latitude: 51.5, longitude: -0.1 },
      radiusKm: 3,
      text: 'rooftop',
    });
    const body = bodies[0] as { query: { bool: Record<string, unknown> }; sort: unknown[] };
    expect(body.query.bool['filter']).toEqual([
      { term: { venueCapable: true } },
      { range: { venueCapacity: { gte: 40 } } },
      { term: { categoryIds: CATEGORY } },
      { geo_distance: { distance: '3km', location: { lat: 51.5, lon: -0.1 } } },
    ]);
    expect(body.query.bool['minimum_should_match']).toBe(1);
    expect((body.query.bool['should'] as unknown[]).length).toBeGreaterThan(0);
    expect(body.sort[0]).toEqual({
      _geo_distance: { location: { lat: 51.5, lon: -0.1 }, order: 'asc', unit: 'km' },
    });
  });

  it('sorts by distance with a centre but no radius, filtering on no distance', async () => {
    const { venues, bodies } = service();
    await venues.find({ limit: 5, center: { latitude: 1, longitude: 2 } });
    const body = bodies[0] as { query: { bool: { filter: unknown[] } }; sort: unknown[] };
    expect(body.query.bool.filter).toHaveLength(1);
    expect(body.sort[0]).toHaveProperty('_geo_distance');
  });
});

/* -------------------------------------------------------------- processor */

function processor(
  over: {
    rebuild?: () => Promise<unknown>;
  } = {},
) {
  const queues = new FakeQueues();
  const instance = new IndexerProcessor(
    queues as never,
    {
      refreshOpenWindows: async () => 4,
      reindexAll: async (indexes?: readonly string[]) => [{ indexes: indexes ?? 'all' }],
    } as unknown as ReindexService,
    {
      rebuildAll: over.rebuild ?? (async () => [{ index: 'business' }]),
    } as unknown as RebuildService,
    { build: async () => ({ phrases: 3 }) } as unknown as RelatedQueriesBuilder,
  );
  return { instance, queues };
}

const job = (name: string, data: Record<string, unknown> = {}) =>
  ({ name, data, attemptsMade: 0, opts: { attempts: 3 }, id: 'j-1' }) as never;

describe('IndexerProcessor', () => {
  it('dispatches each job name to its service', async () => {
    const { instance } = processor();
    expect(await instance.process(job(INDEXER_JOBS.refreshOpenWindows))).toEqual({
      refreshed: 4,
    });
    expect(await instance.process(job(INDEXER_JOBS.relatedQueries))).toEqual({
      related: { phrases: 3 },
    });
    expect(await instance.process(job(INDEXER_JOBS.rebuild, { indexes: ['business'] }))).toEqual({
      rebuilt: [{ index: 'business' }],
    });
    expect(await instance.process(job(INDEXER_JOBS.reindex))).toEqual({
      outcomes: [{ indexes: 'all' }],
    });
  });

  it('dead-letters an unknown job name or index at once', async () => {
    const { instance, queues } = processor();
    await expect(instance.process(job('search.nope'))).rejects.toBeInstanceOf(UnrecoverableError);
    await expect(
      instance.process(job(INDEXER_JOBS.reindex, { indexes: ['business', 'planets'] })),
    ).rejects.toThrow('does not exist');
    await expect(
      instance.process(job(INDEXER_JOBS.rebuild, { indexes: ['planets'] })),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    expect(queues.deadLettered).toHaveLength(3);
  });

  it('never retries a failed rebuild, whatever it threw', async () => {
    const failing = processor({
      rebuild: async () => {
        throw new Error('cluster red');
      },
    });
    await expect(failing.instance.process(job(INDEXER_JOBS.rebuild))).rejects.toThrow(
      'Rebuild failed; the alias is unchanged: cluster red',
    );
    const odd = processor({ rebuild: () => Promise.reject('plain') });
    await expect(odd.instance.process(job(INDEXER_JOBS.rebuild))).rejects.toThrow(
      'unchanged: plain',
    );
  });
});
