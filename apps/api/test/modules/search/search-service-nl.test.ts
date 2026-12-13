/**
 * `SearchService.searchFromParams` with natural language asked for (P83b ·
 * `SRCH-2`): the interpretation is asked with who and where, merged before
 * validation, and returned beside the results — and every way of not having
 * one is an ordinary search with no `interpreted` field.
 */

import { describe, expect, it } from 'vitest';
import type { SearchInterpretation } from '@jeiger/contracts';

import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import type { LocationService } from '../../../src/modules/geo/locations/location.service.js';
import type { AttributeService } from '../../../src/modules/taxonomy/attributes/attribute.service.js';
import type { CategoryService } from '../../../src/modules/taxonomy/categories/category.service.js';
import type { SearchAnalyticsService } from '../../../src/modules/search/analytics/search-analytics.service.js';
import type { FeaturedSlotService } from '../../../src/modules/search/featured/featured-slot.service.js';
import type { SearchIndexService } from '../../../src/modules/search/index/search-index.service.js';
import type { NaturalLanguageQueryService } from '../../../src/modules/search/query/nl-query.service.js';
import { SearchService } from '../../../src/modules/search/query/search.service.js';
import { ACTOR, FakeSearchConfig, FakeSearchIndex, LOCATION } from './support/fakes.js';

const NOW = new Date('2026-09-10T12:00:00.000Z');

function harness(interpretation: SearchInterpretation | null | undefined) {
  const index = new FakeSearchIndex();
  const asked: unknown[][] = [];
  const naturalLanguage =
    interpretation === undefined
      ? undefined
      : ({
          interpret: async (...args: unknown[]) => {
            asked.push(args);
            return interpretation;
          },
        } as unknown as NaturalLanguageQueryService);
  const service = new SearchService(
    index as unknown as SearchIndexService,
    new FakeSearchConfig() as unknown as ConfigStore,
    { tree: async () => [] } as unknown as AttributeService,
    {
      attributeScope: async () => ({ categoryPath: [], groupIds: [], attributeLinks: [] }),
    } as unknown as CategoryService,
    {
      get: async () => ({ centroid: { latitude: 51.5, longitude: -0.12 } }),
      ancestors: async () => [{ id: LOCATION, kind: 'city' }],
    } as unknown as LocationService,
    { liveSlots: async () => [] } as unknown as FeaturedSlotService,
    { record: async () => undefined } as unknown as SearchAnalyticsService,
    undefined,
    undefined,
    naturalLanguage,
  );
  return { service, index, asked };
}

describe('SearchService.searchFromParams — natural language', () => {
  it('asks with the viewer and the region, merges the filters and returns what it assumed', async () => {
    const interpretation: SearchInterpretation = {
      text: 'coffee',
      openNow: true,
      inferred: ['openNow'],
    };
    const { service, index, asked } = harness(interpretation);
    const response = await service.searchFromParams(
      { q: 'coffee open now' },
      [],
      { now: NOW, region: 'GB', viewer: { userId: ACTOR, entitlement: {}, flags: {} } },
      true,
    );
    expect(asked[0]).toEqual([
      'coffee open now',
      { userId: ACTOR, audience: 'consumer', country: 'GB' },
      'GB',
    ]);
    expect(response).toHaveProperty('interpreted', interpretation);
    expect(JSON.stringify(index.searches[0]?.body)).toContain('coffee');
  });

  it('asks anonymously and regionless, and runs a plain search when nothing was understood', async () => {
    const { service, asked } = harness(null);
    const response = await service.searchFromParams({ q: 'coffee' }, [], { now: NOW }, true);
    expect(asked[0]?.[1]).toEqual({ audience: 'consumer' });
    expect(asked[0]?.[2]).toBeUndefined();
    expect(response).not.toHaveProperty('interpreted');
  });

  it('asks nothing without a phrase or without the service', async () => {
    const withService = harness(null);
    await withService.service.searchFromParams({}, [], { now: NOW }, true);
    expect(withService.asked).toHaveLength(0);

    const without = harness(undefined);
    const response = await without.service.searchFromParams(
      { q: 'coffee' },
      [],
      { now: NOW },
      true,
    );
    expect(response).not.toHaveProperty('interpreted');
  });
});
