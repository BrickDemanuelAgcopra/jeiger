/**
 * Search against a real OpenSearch cluster — TASK-021's five acceptance
 * criteria (`SRCH-1`, `SRCH-3`, `SRCH-5`, `BIZ-6`).
 *
 * Everything here is something a fake cannot prove, because in every case the
 * *cluster* is the thing under test:
 *
 * 1. **Geo radius and filter combinations.** A `geo_distance` filter beside a
 *    `date_range` term and two `attributes.*` clauses either narrows to the
 *    right documents or it does not, and only Lucene can say. The combination
 *    matters more than any one clause: a filter that silently matched
 *    everything would still pass a test that asked for it alone.
 * 2. **A synonym hit.** The whole point of a `synonym_graph` in the *search*
 *    analyzer is that "tea" finds a document indexed as "chai" without the
 *    document carrying both words. Nothing but the analyzer chain can
 *    demonstrate that.
 * 3. **A typo hit.** `fuzziness: AUTO` is a Lucene edit-distance calculation,
 *    and the assertion that "cofee" finds "Coffee" while an exact match still
 *    ranks first is a statement about scoring.
 * 4. **A private entity is excluded**, rather than merely unranked. This is the
 *    one with a real consequence if it is wrong.
 * 5. **A reindex is idempotent.** Two runs leave the identical set of
 *    documents, and a document written by change-data capture *during* a run
 *    survives its sweep — the property that makes a rebuild safe to run against
 *    a live index, and the one that is easy to get subtly wrong.
 *
 * The index is created through the real `SearchIndexService`, so what is tested
 * is the mapping the application actually puts, not a copy in a test file.
 * Every write is followed by an explicit refresh: OpenSearch's own refresh
 * interval is what keeps indexing cheap in production, and a suite that relied
 * on it would be flaky by construction.
 */

import { Client as OpenSearchClient } from '@opensearch-project/opensearch';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { SearchQuery, TimeOfDayBands, TypoTolerance } from '@jeiger/contracts';

import type { EnvService } from '../../src/env/env.service.js';
import { OpenSearchService } from '../../src/infra/opensearch/opensearch.service.js';
import { SearchDocumentRegistry } from '../../src/modules/search/index/document-source.registry.js';
import { SearchIndexService } from '../../src/modules/search/index/search-index.service.js';
import { DocumentEmbedder } from '../../src/modules/search/index/document-embedder.service.js';
import type { SearchDocument } from '../../src/modules/search/index/search-document.types.js';
import { buildSearchBody } from '../../src/modules/search/query/query-builder.js';
import { ReindexService } from '../../src/modules/search/reindex/reindex.service.js';
import type { ConfigStore } from '../../src/modules/config/config-store.service.js';

/** The env keys the real `OpenSearchService` reads. */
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
  enabled: true,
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
/** ~1 km north of London; well inside a 5 km radius. */
const NEARBY = { lat: 51.5164, lon: -0.1278 };
/** Edinburgh — 530 km away, so outside any radius this suite asks for. */
const FAR = { lat: 55.9533, lon: -3.1883 };

const NOW = new Date('2026-09-10T12:00:00.000Z');

/** A `ConfigStore` over a mutable map; only `get` is reached. */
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
    name: 'Nameless',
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

describe('search against OpenSearch', () => {
  let opensearch: OpenSearchService;
  let client: OpenSearchClient;
  let index: SearchIndexService;
  const settings: Record<string, unknown> = {
    'search.synonyms': ['tea, chai', 'takeaway => takeout'],
    'search.vector': { enabled: false, dimension: null },
    'search.index_rules': {
      business: true,
      product: true,
      group: true,
      event: true,
      people: false,
    },
  };

  /** Run a query built by the real builder, and answer with the ids it found. */
  async function idsFor(query: SearchQuery): Promise<string[]> {
    const body = buildSearchBody(query, {
      point:
        query.near === undefined ? null : { lat: query.near.latitude, lon: query.near.longitude },
      radiusKm: query.radiusKm ?? null,
      attributes: new Map([
        ['wifi', { field: 'wifi', kind: 'boolean', control: 'toggle', position: 0 }],
        ['parking', { field: 'parking', kind: 'terms', control: 'checkbox', position: 1 }],
        ['capacity', { field: 'capacity', kind: 'range', control: 'slider', position: 2 }],
      ]),
      typo: TYPO,
      bands: BANDS,
      ranking: null,
      limit: 50,
      searchAfter: null,
      now: NOW,
    });

    const found = await index.search(['business'], body);
    return found.hits.map((hit) => hit.id);
  }

  beforeAll(async () => {
    opensearch = new OpenSearchService(realEnv);
    client = opensearch.client;
    index = new SearchIndexService(
      opensearch,
      configStore(settings),
      new DocumentEmbedder(configStore(settings) as never, opensearch),
    );

    // The application's own mapping, not a copy: a `CREATE INDEX` written here
    // could drift from the one production puts, and then this suite would be
    // testing something that does not ship.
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

  /* ------------------------------------------ 1 · geo radius + filter combos */

  describe('geo radius and filter combinations', () => {
    beforeEach(async () => {
      await index.bulk('business', [
        document({
          id: 'near-open-wifi',
          name: 'Blue Bottle',
          location: NEARBY,
          priceLevel: 2,
          rating: 4.5,
          attributes: {
            bool: { wifi: true },
            terms: { parking: ['street'] },
            number: { capacity: 40 },
          },
          openWindows: [{ gte: '2026-09-10T08:00:00.000Z', lt: '2026-09-10T17:00:00.000Z' }],
        }),
        document({
          id: 'near-closed-wifi',
          name: 'Night Owl',
          location: NEARBY,
          priceLevel: 2,
          rating: 4.9,
          attributes: { bool: { wifi: true }, terms: {}, number: {} },
          // Open this evening, so it is *not* open at noon.
          openWindows: [{ gte: '2026-09-10T18:00:00.000Z', lt: '2026-09-10T23:00:00.000Z' }],
        }),
        document({
          id: 'near-open-no-wifi',
          name: 'Quiet Room',
          location: NEARBY,
          priceLevel: 4,
          rating: 3,
          attributes: {
            bool: { wifi: false },
            terms: { parking: ['lot'] },
            number: { capacity: 200 },
          },
          openWindows: [{ gte: '2026-09-10T08:00:00.000Z', lt: '2026-09-10T17:00:00.000Z' }],
        }),
        document({
          id: 'far-open-wifi',
          name: 'Distant Roast',
          location: FAR,
          priceLevel: 2,
          rating: 5,
          attributes: {
            bool: { wifi: true },
            terms: { parking: ['street'] },
            number: { capacity: 40 },
          },
          openWindows: [{ gte: '2026-09-10T08:00:00.000Z', lt: '2026-09-10T17:00:00.000Z' }],
        }),
      ]);
      await index.refresh('business');
    });

    it('narrows to a radius', async () => {
      const near = await idsFor({
        near: { latitude: LONDON.lat, longitude: LONDON.lon },
        radiusKm: 5,
      });

      expect(near.toSorted()).toEqual(
        ['near-open-wifi', 'near-closed-wifi', 'near-open-no-wifi'].toSorted(),
      );
    });

    it('answers "open now" from the expanded ranges, exactly', async () => {
      // The whole point of indexing `date_range` rather than a boolean: this is
      // evaluated against `now`, per query, with no per-document time-zone
      // arithmetic and nothing to refresh.
      const open = await idsFor({ openNow: true });

      expect(open.toSorted()).toEqual(
        ['near-open-wifi', 'near-open-no-wifi', 'far-open-wifi'].toSorted(),
      );
    });

    it('combines a radius, open-now, an attribute and a price level', async () => {
      // The combination is the test: a clause that silently matched everything
      // would still pass a test that asked for it on its own.
      const found = await idsFor({
        near: { latitude: LONDON.lat, longitude: LONDON.lon },
        radiusKm: 5,
        openNow: true,
        priceLevels: [1, 2],
        attributes: { wifi: true },
      });

      expect(found).toEqual(['near-open-wifi']);
    });

    it('narrows by a terms attribute and by a range attribute', async () => {
      expect(await idsFor({ attributes: { parking: ['lot'] } })).toEqual(['near-open-no-wifi']);
      expect((await idsFor({ attributes: { capacity: { min: 100 } } })).toSorted()).toEqual([
        'near-open-no-wifi',
      ]);
      expect((await idsFor({ attributes: { capacity: { max: 50 } } })).toSorted()).toEqual(
        ['near-open-wifi', 'far-open-wifi'].toSorted(),
      );
    });

    it('sorts by distance from the point the caller gave', async () => {
      const nearest = await idsFor({
        sort: 'distance',
        near: { latitude: LONDON.lat, longitude: LONDON.lon },
      });

      expect(nearest.at(-1)).toBe('far-open-wifi');
    });

    it('sorts an unrated document last, not first', async () => {
      await index.bulk('business', [document({ id: 'unrated', location: NEARBY })]);
      await index.refresh('business');

      expect((await idsFor({ sort: 'rating' })).at(-1)).toBe('unrated');
    });
  });

  /* ------------------------------------------------------- 2 · synonym hit */

  describe('synonyms', () => {
    beforeEach(async () => {
      await index.bulk('business', [
        document({ id: 'chai-house', name: 'Chai House' }),
        document({ id: 'takeout-only', name: 'Takeout Only' }),
        document({ id: 'unrelated', name: 'Hardware Store' }),
      ]);
      await index.refresh('business');
    });

    it('finds a document indexed as "chai" when the caller searches "tea"', async () => {
      // Search-time expansion: the document was never indexed with the word
      // "tea", and it did not have to be reindexed for the rule to apply.
      expect(await idsFor({ q: 'tea' })).toEqual(['chai-house']);
    });

    it('applies a one-way rule in the direction it was written', async () => {
      // `takeaway => takeout` replaces the query term, so searching "takeaway"
      // finds "Takeout Only" — and searching "takeout" does not become
      // "takeaway".
      expect(await idsFor({ q: 'takeaway' })).toEqual(['takeout-only']);
    });

    it('does not expand a word no rule mentions', async () => {
      expect(await idsFor({ q: 'hardware' })).toEqual(['unrelated']);
    });
  });

  /* --------------------------------------------------------- 3 · typo hit */

  describe('typo tolerance', () => {
    beforeEach(async () => {
      await index.bulk('business', [
        document({ id: 'coffee-bar', name: 'Coffee Bar' }),
        document({ id: 'toffee-shop', name: 'Toffee Shop' }),
      ]);
      await index.refresh('business');
    });

    it('finds a misspelt term', async () => {
      expect(await idsFor({ q: 'cofee' })).toContain('coffee-bar');
    });

    it('ranks the exact match above the near miss', async () => {
      // Two `should` clauses rather than one fuzzy one: a document matching
      // both scores higher, so an exact hit wins with no boost saying so.
      expect((await idsFor({ q: 'coffee' }))[0]).toBe('coffee-bar');
    });

    it('does not fuzz a term too short for an edit to be meaningful', async () => {
      // "bar" would otherwise match "car", "bat" and "far".
      await index.bulk('business', [document({ id: 'the-car', name: 'The Car' })]);
      await index.refresh('business');

      expect(await idsFor({ q: 'bar' })).not.toContain('the-car');
    });
  });

  /* --------------------------------------------- 4 · private entity excluded */

  describe('search visibility', () => {
    it('excludes a document that says it is not searchable, rather than ranking it low', async () => {
      // Feature map §5's "search visibility toggles (group/event/private)". A
      // private group is a document that says `false`, and this module never
      // learns what "private" means.
      await index.bulk('business', [
        document({ id: 'public-group', name: 'Sunday Runners', entityType: 'business' }),
        document({
          id: 'private-group',
          name: 'Sunday Runners',
          entityType: 'business',
          searchable: false,
        }),
      ]);
      await index.refresh('business');

      const found = await idsFor({ q: 'sunday runners' });

      expect(found).toEqual(['public-group']);
      // And it really is in the index — this is an exclusion by filter, not a
      // document that was never written.
      const raw = await client.get({ index: index.aliasOf('business'), id: 'private-group' });
      expect(raw.body.found).toBe(true);
    });

    it('excludes it from a filter-only browse too', async () => {
      await index.bulk('business', [
        document({ id: 'hidden', location: NEARBY, searchable: false }),
      ]);
      await index.refresh('business');

      expect(
        await idsFor({ near: { latitude: LONDON.lat, longitude: LONDON.lon }, radiusKm: 5 }),
      ).toEqual([]);
    });
  });

  /* ------------------------------------------------- 5 · reindex idempotent */

  describe('reindex', () => {
    /** Every document in the index, by id, with the fields a comparison needs. */
    async function snapshot(): Promise<Record<string, unknown>> {
      await index.refresh('business');
      const found = await index.search(['business'], {
        size: 100,
        query: { match_all: {} },
        sort: [{ id: { order: 'asc' } }],
      });

      return Object.fromEntries(
        found.hits.map((hit) => {
          // `indexedAt` and `indexRun` change every run by design; everything
          // else has to be identical.
          const { indexedAt: _at, indexRun: _run, ...rest } = hit.source;
          return [hit.id, rest];
        }),
      );
    }

    function reindexService(documents: SearchDocument[], missing: string[] = []): ReindexService {
      const registry = new SearchDocumentRegistry();
      const all = [...documents.map((entry) => entry.id), ...missing];

      registry.register({
        index: 'business',
        load: async (ids) => ids.map((id) => documents.find((entry) => entry.id === id) ?? null),
        scan: async (cursor, size) => {
          const start = cursor === null ? 0 : all.indexOf(cursor) + 1;
          const page = all.slice(start, start + size);
          return { ids: page, cursor: page.length < size ? null : (page.at(-1) ?? null) };
        },
      });

      return new ReindexService(
        registry,
        index,
        configStore(settings),
        new DocumentEmbedder(configStore(settings) as never, opensearch),
      );
    }

    it('leaves the identical set of documents when run twice', async () => {
      const service = reindexService([
        document({ id: 'a', name: 'Alpha', location: NEARBY }),
        document({ id: 'b', name: 'Beta' }),
      ]);

      await service.reindex('business');
      const first = await snapshot();

      await service.reindex('business');
      const second = await snapshot();

      expect(second).toEqual(first);
      expect(Object.keys(second).toSorted()).toEqual(['a', 'b']);
    });

    it('removes a document whose source no longer answers for it', async () => {
      // Without the sweep, an entity deleted while search was down would stay
      // in the index forever — nothing would ever mention it again.
      await reindexService([
        document({ id: 'a', name: 'Alpha' }),
        document({ id: 'stale', name: 'Gone' }),
      ]).reindex('business');
      expect(Object.keys(await snapshot()).toSorted()).toEqual(['a', 'stale']);

      await reindexService([document({ id: 'a', name: 'Alpha' })]).reindex('business');

      expect(Object.keys(await snapshot())).toEqual(['a']);
    });

    it('keeps a document written by change-data capture while the run was in flight', async () => {
      /*
       * The property that makes a rebuild safe to run against a live index, and
       * it has to be staged precisely: the CDC write must land *after* the run
       * started, because that is what distinguishes it from a document the
       * source has legitimately stopped answering for. A write made before the
       * run is stale by definition and the sweep is right to remove it — the
       * test below asserts that half too.
       *
       * So the source writes it, from inside `load`, while the walk is in
       * progress. The CDC write carries no run stamp, so a sweep scoped only by
       * the stamp would delete it; the `indexedAt` bound is what saves it.
       */
      const registry = new SearchDocumentRegistry();
      const alpha = document({ id: 'a', name: 'Alpha' });
      let wrote = false;

      registry.register({
        index: 'business',
        load: async (ids) => {
          if (!wrote) {
            wrote = true;
            await index.upsert('business', document({ id: 'live', name: 'Written mid-run' }));
          }
          return ids.map((id) => (id === alpha.id ? alpha : null));
        },
        scan: async (cursor) =>
          cursor === null ? { ids: [alpha.id], cursor: null } : { ids: [], cursor: null },
      });

      await new ReindexService(
        registry,
        index,
        configStore(settings),
        new DocumentEmbedder(configStore(settings) as never, opensearch),
      ).reindex('business');

      expect(Object.keys(await snapshot()).toSorted()).toEqual(['a', 'live'].toSorted());
    });

    it('removes a document written before the run that the source no longer answers for', async () => {
      // The other half, and the reason the bound is `indexedAt` rather than the
      // stamp alone: a document that predates the run and that the source has
      // stopped answering for is exactly what a rebuild exists to remove.
      await index.upsert('business', document({ id: 'orphan', name: 'Orphan' }));
      await index.refresh('business');

      await reindexService([document({ id: 'a', name: 'Alpha' })]).reindex('business');

      expect(Object.keys(await snapshot())).toEqual(['a']);
    });

    it('does not touch an index the administrator turned off', async () => {
      await index.bulk('business', [document({ id: 'kept', name: 'Kept' })]);
      await index.refresh('business');

      const disabled = { ...settings };
      disabled['search.index_rules'] = {
        business: false,
        product: true,
        group: true,
        event: true,
        people: false,
      };
      const registry = new SearchDocumentRegistry();
      registry.register({
        index: 'business',
        load: async (ids) => ids.map(() => null),
        scan: async () => ({ ids: [], cursor: null }),
      });

      const outcome = await new ReindexService(
        registry,
        index,
        configStore(disabled),
        new DocumentEmbedder(configStore(disabled) as never, opensearch),
      ).reindex('business');

      expect(outcome.skipped).toBe('disabled');
      // Turning a type off should not require a data recovery to turn it back on.
      expect(Object.keys(await snapshot())).toEqual(['kept']);
    });
  });

  /* ---------------------------------------------------- the mapping itself */

  describe('the mapping', () => {
    it('refuses a document with a field it does not know about', async () => {
      // `dynamic: 'strict'`. A source that started writing an unexpected field
      // fails loudly at the indexer rather than having the value guessed at,
      // where the first sign would be a filter that stopped matching.
      const rogue = { ...document({ id: 'rogue' }), unexpectedField: 'surprise' };

      await expect(index.bulk('business', [rogue as unknown as SearchDocument])).rejects.toThrow(
        /rejected/iu,
      );
    });

    it('accepts any attribute under the three buckets, with no mapping change', async () => {
      // PDD §11: "admin-added attributes become filterable without code
      // changes". An attribute nobody has ever catalogued in this suite.
      await index.bulk('business', [
        document({
          id: 'jacuzzi',
          attributes: {
            bool: { jacuzzi_on_roof: true },
            terms: { newly_invented: ['yes'] },
            number: { another_new_one: 12 },
          },
        }),
      ]);
      await index.refresh('business');

      const found = await index.search(['business'], {
        size: 10,
        query: {
          bool: { filter: [{ term: { 'attributes.bool.jacuzzi_on_roof': true } }] },
        },
      });

      expect(found.hits.map((hit) => hit.id)).toEqual(['jacuzzi']);
    });

    it('puts the index behind an alias, so a future mapping change has somewhere to go', async () => {
      const alias = index.aliasOf('business');
      const resolved = await client.indices.getAlias({ name: alias });

      expect(Object.keys(resolved.body)).toEqual([`${alias}-000001`]);
    });
  });
});
