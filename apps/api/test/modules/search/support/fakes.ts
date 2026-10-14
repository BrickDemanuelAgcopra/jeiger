/**
 * In-memory stand-ins for what `modules/search` reaches outside itself.
 *
 * Every one of these is a narrow port in production too — `SearchIndexService`'s
 * six methods, `SearchDocumentSource`'s two, `ConfigStore.get`,
 * `AttributeService.tree` — which is what makes each a few lines rather than a
 * Testcontainers boot. The integration suite covers the cluster and the SQL;
 * these cover the rules.
 *
 * `FakeSearchIndex` records what it was *asked* to do rather than pretending to
 * be OpenSearch. The reindex tests are about which documents were written and
 * which were swept, and a fake that tried to answer queries would be a second,
 * worse search engine whose disagreements with the real one would look like
 * test failures in the code under test.
 */

import type {
  AttributeGroupWithAttributes,
  ConfigKey,
  ConfigValueOf,
  SearchEntityType,
} from '@jeiger/contracts';
import { CONFIG_KEYS } from '@jeiger/contracts';

import { ConfigValueUnavailableError } from '../../../../src/modules/config/config-store.types.js';

import type {
  DocumentScanPage,
  SearchDocumentSource,
} from '../../../../src/modules/search/index/document-source.registry.js';
import type { SearchDocument } from '../../../../src/modules/search/index/search-document.types.js';
import type {
  SearchHit,
  SearchHits,
} from '../../../../src/modules/search/index/search-index.service.js';

export const BUSINESS = '11111111-2222-4333-8444-555555555555';
export const OTHER_BUSINESS = '22222222-2222-4333-8444-555555555555';
export const PRODUCT = '33333333-2222-4333-8444-555555555555';
export const CATEGORY = '44444444-2222-4333-8444-555555555555';
export const LOCATION = '55555555-2222-4333-8444-555555555555';
export const ACTOR = '66666666-2222-4333-8444-555555555555';

/** A document with the fields every index carries, overridable per test. */
export function searchDocument(overrides: Partial<SearchDocument> = {}): SearchDocument {
  return {
    id: BUSINESS,
    entityType: 'business',
    searchable: true,
    slug: 'blue-bottle',
    name: 'Blue Bottle',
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

/** One call `FakeSearchIndex` recorded. */
export interface RecordedBulk {
  readonly index: SearchEntityType;
  readonly documents: readonly SearchDocument[];
  readonly deletions: readonly string[];
  readonly runId: string | undefined;
  /** P83b: the one index a rebuild's walk writes into, or `undefined` to dual-write. */
  readonly target: string | undefined;
}

export class FakeSearchIndex {
  readonly upserts: { index: SearchEntityType; document: SearchDocument }[] = [];
  readonly removals: { index: SearchEntityType; id: string }[] = [];
  readonly bulks: RecordedBulk[] = [];
  readonly sweeps: { index: SearchEntityType; runId: string; before: Date }[] = [];
  readonly refreshes: SearchEntityType[] = [];
  /** `ensureIndexes` calls — the migration job's, which put templates. */
  templatesPut = 0;
  /** `createMissing` calls, plus the one inside each `ensureIndexes`. */
  ensured = 0;

  /** What `search()` answers with. Set per test; defaults to nothing found. */
  hits: SearchHits = { total: 0, hits: [] };
  /**
   * Hits addressable by id, for the second query a search makes.
   *
   * `SearchService` resolves editorial slots by fetching them *through the
   * index*, which is a `terms: { id: [...] }` lookup rather than the organic
   * query. A fake that answered both with the same array would make a slot
   * appear only when its entity also happened to be an organic hit — and the
   * test for "a slot whose entity is not in the index does not appear" would
   * pass for the wrong reason.
   */
  readonly pool = new Map<string, SearchHit>();
  /** Every body `search()` was given, so a test can assert the query it built. */
  readonly searches: { indexes: readonly SearchEntityType[]; body: Record<string, unknown> }[] = [];
  /** How many documents the next sweep should claim to have deleted. */
  sweptCount = 0;

  aliasOf(index: SearchEntityType): string {
    return `test_${index}_index`;
  }

  async ensureIndexes(): Promise<readonly SearchEntityType[]> {
    this.templatesPut += 1;
    return this.createMissing();
  }

  async createMissing(): Promise<readonly SearchEntityType[]> {
    this.ensured += 1;
    return [];
  }

  async upsert(index: SearchEntityType, document: SearchDocument): Promise<void> {
    this.upserts.push({ index, document });
  }

  async remove(index: SearchEntityType, id: string): Promise<void> {
    this.removals.push({ index, id });
  }

  async bulk(
    index: SearchEntityType,
    documents: readonly SearchDocument[],
    deletions: readonly string[] = [],
    runId?: string,
    target?: string,
  ): Promise<{ indexed: number; deleted: number; embedded: number }> {
    this.bulks.push({ index, documents, deletions, runId, target });
    return {
      indexed: documents.length,
      deleted: deletions.length,
      // What the real service reports after `DocumentEmbedder` has run. The
      // rebuild's log line reads it, so it has to be a number rather than
      // absent — zero is "nothing was embedded", which is the fake's truth.
      embedded: documents.filter((document) => document.embedding !== undefined).length,
    };
  }

  async removeStaleBefore(index: SearchEntityType, runId: string, before: Date): Promise<number> {
    this.sweeps.push({ index, runId, before });
    return this.sweptCount;
  }

  async search(
    indexes: readonly SearchEntityType[],
    body: Record<string, unknown>,
  ): Promise<SearchHits> {
    this.searches.push({ indexes, body });

    const wanted = idsRequestedBy(body);
    if (wanted === undefined) return this.hits;

    const found = wanted
      .map((id) => this.pool.get(id))
      .filter((entry): entry is SearchHit => entry !== undefined);
    return { total: found.length, hits: found };
  }

  async refresh(index: SearchEntityType): Promise<void> {
    this.refreshes.push(index);
  }
}

/** The ids a `terms: { id: [...] }` filter names, or `undefined` for any other query. */
function idsRequestedBy(body: Record<string, unknown>): string[] | undefined {
  const filters = (body.query as { bool?: { filter?: unknown[] } } | undefined)?.bool?.filter ?? [];
  for (const filter of filters) {
    const terms = (filter as { terms?: Record<string, unknown> }).terms;
    if (Array.isArray(terms?.id)) return terms.id as string[];
  }
  return undefined;
}

/**
 * A document source over a fixed set of documents.
 *
 * `missing` is the set of ids it answers `null` for — an unpublished listing,
 * an archived product — which is how a deletion is expressed to the indexer.
 */
export class FakeDocumentSource implements SearchDocumentSource {
  readonly loads: string[][] = [];
  scanCalls = 0;

  constructor(
    readonly index: SearchEntityType,
    private readonly documents: SearchDocument[],
    private readonly missing: Set<string> = new Set(),
  ) {}

  async load(ids: readonly string[]): Promise<(SearchDocument | null)[]> {
    this.loads.push([...ids]);
    return ids.map((id) => {
      if (this.missing.has(id)) return null;
      return this.documents.find((document) => document.id === id) ?? null;
    });
  }

  async scan(cursor: string | null, size: number): Promise<DocumentScanPage> {
    this.scanCalls += 1;
    const all = [...this.documents.map((document) => document.id), ...this.missing];
    const start = cursor === null ? 0 : all.indexOf(cursor) + 1;
    const page = all.slice(start, start + size);
    return { ids: page, cursor: page.length < size ? null : (page.at(-1) ?? null) };
  }
}

/**
 * A `ConfigStore` that resolves the catalogue's own defaults.
 *
 * The catalogue rather than a hand-written map, so a test never asserts against
 * a default that has since changed — the arrangement `FakeConfigStore` in the
 * business fakes uses, restated here because importing across two test module
 * folders would couple two suites that are otherwise independent.
 */
export class FakeSearchConfig {
  readonly overrides = new Map<string, unknown>();

  set<TKey extends ConfigKey>(key: TKey, value: ConfigValueOf<TKey>): void {
    this.overrides.set(key, value);
  }

  async get<TKey extends ConfigKey>(key: TKey): Promise<ConfigValueOf<TKey>> {
    if (this.overrides.has(key)) return this.overrides.get(key) as ConfigValueOf<TKey>;

    const definition = CONFIG_KEYS.find((entry) => entry.key === key);
    if (definition?.default === undefined) {
      /*
       * The **real** error, not a plain one (P83c).
       *
       * `ConfigStore.get` throws `ConfigValueUnavailableError` for a key in
       * `CONFIG_KEYS_WITHOUT_DEFAULT`, and callers on this path catch exactly
       * that type to degrade — `SearchService.rankingWeights` answers `null`
       * and ranks by relevance. A fake that threw something else would make
       * every one of those catches untestable here, and would fail a suite for
       * a case production handles.
       */
      throw new ConfigValueUnavailableError(key);
    }
    return definition.default as ConfigValueOf<TKey>;
  }
}

/** An `AttributeService` that answers with a fixed tree. */
export class FakeAttributeService {
  constructor(private readonly groups: AttributeGroupWithAttributes[] = []) {}

  async tree(): Promise<AttributeGroupWithAttributes[]> {
    return this.groups;
  }
}
