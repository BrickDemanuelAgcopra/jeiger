/**
 * `SRCH-2` against a real OpenSearch cluster — TASK-083b's acceptance
 * criterion, "hybrid query tests" (ADR-092).
 *
 * Everything here is something only the cluster can answer, and each one is a
 * claim about the *ranking* rather than about the request body:
 *
 * 1. **The blend actually blends.** A document that matches the words and a
 *    document that is semantically near are both returned, and **moving the
 *    administrator's weights reorders them**. That is the requirement — "hybrid
 *    BM25 + kNN scoring with admin-tunable blend" — and no fake can demonstrate
 *    it, because the thing under test is two score distributions being
 *    normalized and combined by Lucene.
 * 2. **kNN finds what BM25 cannot.** A listing that never says "coffee" but
 *    whose vector is near the query's is found by the hybrid query and *not* by
 *    the keyword one. This is the whole point of the feature and it is the one
 *    assertion that fails if the vector field, the mapping, the `space_type` or
 *    the clause is wrong.
 * 3. **The filters bind the vector half too.** A semantically perfect document
 *    that fails a filter is absent, not merely ranked low.
 * 4. **The offset cursor pages without repeating or skipping**, which is the
 *    property `search_after` gives the keyword path for free and this one has
 *    to earn.
 * 5. **A rebuild changes the mapping, keeps CDC writes, and swaps atomically.**
 *    Turning `search.vector` on is the operation P83b exists for; the
 *    interesting part is the write that lands *while the walk is running*,
 *    which is exactly what `reindex.service.ts` says an alias swap loses.
 *
 * The vectors are supplied by a stand-in engine rather than a vendor: what is
 * under test is the cluster's scoring and the rebuild's bookkeeping, and a real
 * embedding model would make the assertions depend on a third party's opinion
 * about the word "coffee".
 */

import { Client as OpenSearchClient } from '@opensearch-project/opensearch';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  SearchHybridSchema,
  type SearchHybrid,
  type SearchQuery,
  type TimeOfDayBands,
  type TypoTolerance,
} from '@jeiger/contracts';

import type { EnvService } from '../../src/env/env.service.js';
import { OpenSearchService } from '../../src/infra/opensearch/opensearch.service.js';
import type { ConfigStore } from '../../src/modules/config/config-store.service.js';
import { DocumentEmbedder } from '../../src/modules/search/index/document-embedder.service.js';
import { SearchDocumentRegistry } from '../../src/modules/search/index/document-source.registry.js';
import { SearchIndexService } from '../../src/modules/search/index/search-index.service.js';
import type { SearchDocument } from '../../src/modules/search/index/search-document.types.js';
import { buildHybridBody, buildSearchBody } from '../../src/modules/search/query/query-builder.js';
import { RebuildService } from '../../src/modules/search/reindex/rebuild.service.js';
import type {
  DocumentScanPage,
  SearchDocumentSource,
} from '../../src/modules/search/index/document-source.registry.js';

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

const DIMENSION = 3;
const NOW = new Date('2026-09-20T12:00:00.000Z');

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

/**
 * The query's vector, and the three documents' vectors.
 *
 * Deliberately a tiny, hand-chosen space rather than a model's: `COFFEE_ISH` is
 * the axis the query points along, so "Roastery" — which never says the word —
 * is the nearest neighbour, while "Coffee House" matches the words and points
 * somewhere else. That separation is what makes assertion 2 meaningful: a
 * document that *both* halves like would prove nothing about either.
 */
const QUERY_VECTOR = [1, 0, 0];
const NEAR_VECTOR = [0.98, 0.2, 0];
const FAR_VECTOR = [0, 0, 1];

function hybrid(over: Partial<SearchHybrid> = {}): SearchHybrid {
  return SearchHybridSchema.parse({
    enabled: true,
    normalization: 'min_max',
    combination: 'arithmetic_mean',
    weights: { keyword: 0.5, semantic: 0.5 },
    knnK: 50,
    paginationDepth: 100,
    minQueryLength: 3,
    ...over,
  });
}

const query = (over: Partial<SearchQuery> = {}) => ({ q: 'coffee', ...over }) as SearchQuery;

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

describe('semantic search against OpenSearch', () => {
  let opensearch: OpenSearchService;
  let client: OpenSearchClient;
  let index: SearchIndexService;

  const settings: Record<string, unknown> = {
    'search.synonyms': [],
    'search.vector': { enabled: true, dimension: DIMENSION },
    'search.index_rules': {
      business: true,
      product: true,
      group: true,
      event: true,
      people: false,
    },
  };

  /** Run a body the real builder produced, and answer with the ids in order. */
  async function idsFor(body: Record<string, unknown>): Promise<string[]> {
    const found = await index.search(['business'], body);
    return found.hits.map((hit) => hit.id);
  }

  function context(limit = 50) {
    return {
      point: null,
      radiusKm: null,
      attributes: new Map(),
      typo: TYPO,
      bands: BANDS,
      ranking: null,
      limit,
      searchAfter: null,
      now: NOW,
    };
  }

  beforeAll(async () => {
    opensearch = new OpenSearchService(realEnv);
    client = opensearch.client;
    index = new SearchIndexService(
      opensearch,
      configStore(settings),
      new DocumentEmbedder(configStore(settings) as never, opensearch, null),
    );

    // A clean slate: the sibling suite leaves an index built with
    // `search.vector` *off*, and a `knn_vector` field cannot be added to one
    // that exists — which is the whole reason `RebuildService` exists.
    await client.indices.delete({
      index: `${opensearch.nameOf('business')}*`,
      ignore_unavailable: true,
    });
    await index.ensureIndexes();
  }, 180_000);

  afterAll(async () => {
    await client.indices.delete({
      index: `${opensearch.nameOf('business')}*`,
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

  /* ----------------------------------------------------- 1 · the blend */

  describe('the admin-tunable blend', () => {
    beforeEach(async () => {
      await index.bulk('business', [
        // Says the word, points elsewhere.
        document({ id: 'wordy', name: 'Coffee House', embedding: FAR_VECTOR }),
        // Never says it, points at the query.
        document({ id: 'nearby', name: 'The Roastery', embedding: NEAR_VECTOR }),
      ]);
      await index.refresh('business');
    });

    it('returns both halves’ documents, and the weights decide which leads', async () => {
      const mostlyKeyword = await idsFor(
        buildHybridBody(
          query(),
          context(),
          hybrid({ weights: { keyword: 0.9, semantic: 0.1 } }),
          QUERY_VECTOR,
          0,
        ),
      );
      const mostlySemantic = await idsFor(
        buildHybridBody(
          query(),
          context(),
          hybrid({ weights: { keyword: 0.1, semantic: 0.9 } }),
          QUERY_VECTOR,
          0,
        ),
      );

      // Both blends see both documents — that is what "hybrid" means…
      expect(mostlyKeyword.toSorted()).toEqual(['nearby', 'wordy']);
      expect(mostlySemantic.toSorted()).toEqual(['nearby', 'wordy']);
      // …and the administrator's setting is what decides the order. This is the
      // acceptance criterion, and it is a statement about Lucene rather than
      // about the body: nothing a fake produces can be wrong in a way this
      // assertion would not catch.
      expect(mostlyKeyword[0]).toBe('wordy');
      expect(mostlySemantic[0]).toBe('nearby');
    });
  });

  /* --------------------------------------- 2 · kNN finds what BM25 cannot */

  describe('the vector half', () => {
    beforeEach(async () => {
      await index.bulk('business', [
        document({ id: 'nearby', name: 'The Roastery', embedding: NEAR_VECTOR }),
        document({ id: 'unrelated', name: 'Shoe Repair', embedding: FAR_VECTOR }),
      ]);
      await index.refresh('business');
    });

    it('finds a listing that never says the word, which the keyword query cannot', async () => {
      // The whole point of `SRCH-2`. If the mapping, the `space_type`, the
      // clause or the dimension is wrong, this is what says so.
      expect(await idsFor(buildSearchBody(query(), context()))).toEqual([]);

      const found = await idsFor(buildHybridBody(query(), context(), hybrid(), QUERY_VECTOR, 0));
      expect(found[0]).toBe('nearby');
    });

    it('ranks the near vector above the far one', async () => {
      const found = await idsFor(buildHybridBody(query(), context(), hybrid(), QUERY_VECTOR, 0));
      expect(found).toEqual(['nearby', 'unrelated']);
    });
  });

  /* ------------------------------------------- 3 · filters bind both halves */

  describe('the filters', () => {
    it('excludes a semantically perfect document that fails one, rather than ranking it low', async () => {
      await index.bulk('business', [
        document({
          id: 'hidden',
          name: 'The Roastery',
          embedding: QUERY_VECTOR,
          searchable: false,
        }),
        document({ id: 'visible', name: 'Other Roastery', embedding: NEAR_VECTOR }),
      ]);
      await index.refresh('business');

      const found = await idsFor(buildHybridBody(query(), context(), hybrid(), QUERY_VECTOR, 0));

      // `hidden` is the *nearest* document there is. Absent, not last.
      expect(found).toEqual(['visible']);
    });

    it('applies a structural filter to the vector half too', async () => {
      await index.bulk('business', [
        document({ id: 'cheap', name: 'Roastery', embedding: QUERY_VECTOR, priceLevel: 1 }),
        document({ id: 'dear', name: 'Roastery', embedding: NEAR_VECTOR, priceLevel: 4 }),
      ]);
      await index.refresh('business');

      const found = await idsFor(
        buildHybridBody(query({ priceLevels: [4] }), context(), hybrid(), QUERY_VECTOR, 0),
      );

      expect(found).toEqual(['dear']);
    });
  });

  /* ------------------------------------------------------- 4 · the paging */

  describe('the offset cursor', () => {
    beforeEach(async () => {
      await index.bulk(
        'business',
        Array.from({ length: 12 }, (_entry, position) =>
          document({
            id: `doc-${String(position).padStart(2, '0')}`,
            name: `Coffee ${String(position)}`,
            // Spread along the query axis so the ordering is deterministic and
            // not a tie the shard breaks however it likes.
            embedding: [1 - position / 100, position / 100, 0],
          }),
        ),
      );
      await index.refresh('business');
    });

    it('pages without repeating a document or skipping one', async () => {
      const page = async (offset: number) =>
        idsFor(buildHybridBody(query(), context(4), hybrid(), QUERY_VECTOR, offset));

      // Four per page plus the extra hit `hasMore` is answered from.
      const first = (await page(0)).slice(0, 4);
      const second = (await page(4)).slice(0, 4);
      const third = (await page(8)).slice(0, 4);

      const seen = [...first, ...second, ...third];
      expect(new Set(seen).size).toBe(seen.length);
      expect(seen).toHaveLength(12);
    });
  });

  /* ------------------------------------------------------ 5 · the rebuild */

  describe('the alias-swap rebuild', () => {
    /** A source whose walk pauses once, so a CDC write can land mid-run. */
    class PausingSource implements SearchDocumentSource {
      readonly index = 'business' as const;
      constructor(
        private readonly documents: SearchDocument[],
        private readonly onFirstPage?: () => Promise<void>,
      ) {}

      async load(ids: readonly string[]): Promise<(SearchDocument | null)[]> {
        return ids.map((id) => this.documents.find((entry) => entry.id === id) ?? null);
      }

      async scan(cursor: string | null): Promise<DocumentScanPage> {
        if (cursor !== null) return { ids: [], cursor: null };
        if (this.onFirstPage !== undefined) await this.onFirstPage();
        return { ids: this.documents.map((entry) => entry.id), cursor: null };
      }
    }

    function rebuilder(source: SearchDocumentSource): RebuildService {
      const registry = new SearchDocumentRegistry();
      registry.register(source);
      return new RebuildService(
        registry,
        index,
        new DocumentEmbedder(configStore(settings) as never, opensearch, null),
        configStore(settings),
      );
    }

    it('moves the alias onto a new index and drops the old one', async () => {
      await index.bulk('business', [document({ id: 'a', name: 'Alpha' })]);
      await index.refresh('business');
      const before = await index.indicesBehind(index.aliasOf('business'));

      const outcome = await rebuilder(
        new PausingSource([document({ id: 'a', name: 'Alpha' })]),
      ).rebuild('business', 0);

      const after = await index.indicesBehind(index.aliasOf('business'));
      expect(after).toEqual([outcome.target]);
      expect(after).not.toEqual(before);
      // The old index is gone, so nothing is paying for two copies.
      expect(await client.indices.exists({ index: before[0] as string })).toMatchObject({
        body: false,
      });
      // And the building marker is gone with it, so nothing dual-writes.
      expect(await index.indicesBehind(index.buildingAliasOf('business'))).toEqual([]);
    });

    it('keeps a change-data-capture write that lands while the walk is running', async () => {
      await index.bulk('business', [document({ id: 'a', name: 'Alpha' })]);
      await index.refresh('business');

      /*
       * The failure `reindex.service.ts` cites as the reason it does not swap:
       * "documents written by change-data capture *during* the build go to the
       * old index, and the alias swap throws them away." `upsert` resolves the
       * building alias before every write, so this one lands in both.
       */
      const source = new PausingSource([document({ id: 'a', name: 'Alpha' })], async () => {
        await index.upsert('business', document({ id: 'b', name: 'Beta, written mid-run' }));
      });

      await rebuilder(source).rebuild('business', 0);
      await index.refresh('business');

      const found = await idsFor(buildSearchBody({} as SearchQuery, context()));
      expect(found.toSorted()).toEqual(['a', 'b']);
    });

    it('waits long enough that another replica’s cached write target has expired', async () => {
      /*
       * The one race the design closes by arithmetic, and the only way to see
       * it is with **two** `SearchIndexService` instances — which is exactly
       * what two indexer replicas are. The second one resolves "no rebuild is
       * running" and caches it for `BUILD_TARGET_CACHE_MS`; the first then
       * claims a target and, because it waits twice that, the second's entry
       * has expired by the time the walk begins. Without the wait, the second
       * replica writes only to the live index and the alias swap throws the
       * write away — which is the failure `reindex.service.ts` cites.
       *
       * `createBuildTarget` clears the *local* cache, so a single-instance test
       * would pass whether or not the wait existed.
       */
      const otherReplica = new SearchIndexService(
        opensearch,
        configStore(settings),
        new DocumentEmbedder(configStore(settings) as never, opensearch, null),
      );

      await index.bulk('business', [document({ id: 'a', name: 'Alpha' })]);
      await index.refresh('business');
      // Populates the second replica's target cache with "nothing is building".
      await otherReplica.upsert('business', document({ id: 'a', name: 'Alpha' }));

      const source = new PausingSource([document({ id: 'a', name: 'Alpha' })], async () => {
        await otherReplica.upsert(
          'business',
          document({ id: 'b', name: 'Beta, from the other replica' }),
        );
      });

      // The real settle, which is what this case is about.
      await rebuilder(source).rebuild('business');
      await index.refresh('business');

      expect((await idsFor(buildSearchBody({} as SearchQuery, context()))).toSorted()).toEqual([
        'a',
        'b',
      ]);
    }, 30_000);

    it('never shows a half-built index to a reader', async () => {
      await index.bulk('business', [document({ id: 'a', name: 'Alpha' })]);
      await index.refresh('business');

      let midRun: string[] = [];
      const source = new PausingSource([document({ id: 'a', name: 'Alpha' })], async () => {
        // The live alias must still resolve to exactly one index while the new
        // one is being built — two would mean every document returned twice.
        midRun = await index.indicesBehind(index.aliasOf('business'));
      });

      await rebuilder(source).rebuild('business', 0);
      expect(midRun).toHaveLength(1);
    });

    it('builds the new index with the mapping as it is configured now', async () => {
      // The operation P83b exists for. `search.vector` is on here, so the
      // rebuilt index must carry the `knn_vector` field — which cannot be added
      // to a live index, and whose absence would make every embedded document a
      // rejected write under `dynamic: 'strict'`.
      const outcome = await rebuilder(
        new PausingSource([document({ id: 'a', name: 'Alpha' })]),
      ).rebuild('business', 0);

      const mapping = await client.indices.getMapping({ index: outcome.target });
      const properties = (
        mapping.body as Record<string, { mappings: { properties: Record<string, unknown> } }>
      )[outcome.target]?.mappings.properties;

      expect(properties?.['embedding']).toMatchObject({
        type: 'knn_vector',
        dimension: DIMENSION,
        space_type: 'cosinesimil',
      });
    });
  });
});
