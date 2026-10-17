/**
 * "People also search for" end to end — PostgreSQL and OpenSearch together
 * (`SRCH-4` · P83e; ADR-094 §4).
 *
 * Its own file beside `search-discovery.integration.test.ts`, because that
 * suite needs no relational database and this one needs the migration chain and
 * a cluster at the same time — the build reads an aggregate out of Postgres,
 * searches each phrase in OpenSearch, and writes the relation back.
 *
 * Four things a unit test cannot prove:
 *
 * 1. **The population query.** The volume floor is a `HAVING` over a `SUM`
 *    across days and entity types, so a phrase searched twice on three days
 *    clears a floor of five. Getting that wrong publishes phrases one person
 *    typed once — which is exactly what the floor exists to prevent.
 * 2. **The scrubber actually excludes.** A phrase that clears the floor and
 *    carries a phone number must not reach the table, and neither rule is
 *    sufficient alone.
 * 3. **The migration's own constraints.** A self-relation, a score outside
 *    `(0, 1]` and a phrase that is not lower-case all have to be refused by the
 *    database, whatever reaches it.
 * 4. **Replace-whole.** A second build must leave exactly its own rows — a
 *    phrase that has dropped below the floor must stop being answered, which an
 *    upsert would never do.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { Client as OpenSearchClient } from '@opensearch-project/opensearch';
import { DataSource, type QueryFailedError } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreateIdentityTables1789000300000 } from '../../src/migrations/1789000300000-CreateIdentityTables.js';
import { CreatePhoneOauthAndProfiles1789000400000 } from '../../src/migrations/1789000400000-CreatePhoneOauthAndProfiles.js';
import { CreateGeoHierarchy1789000800000 } from '../../src/migrations/1789000800000-CreateGeoHierarchy.js';
import { CreateTaxonomyAndCatalogs1789000900000 } from '../../src/migrations/1789000900000-CreateTaxonomyAndCatalogs.js';
import { CreateSearchTables1789001400000 } from '../../src/migrations/1789001400000-CreateSearchTables.js';
import { CreateSearchRelatedQueries1789006500000 } from '../../src/migrations/1789006500000-CreateSearchRelatedQueries.js';
import type { EnvService } from '../../src/env/env.service.js';
import { OpenSearchService } from '../../src/infra/opensearch/opensearch.service.js';
import { SearchIndexService } from '../../src/modules/search/index/search-index.service.js';
import { DocumentEmbedder } from '../../src/modules/search/index/document-embedder.service.js';
import type { SearchDocument } from '../../src/modules/search/index/search-document.types.js';
import { RelatedQueriesBuilder } from '../../src/modules/search/discovery/related-queries.builder.js';
import { RelatedQueriesService } from '../../src/modules/search/discovery/related-queries.service.js';
import { SearchDiscoveryProcessor } from '../../src/modules/search/discovery/related-queries.jobs.js';
import { SEARCH_DISCOVERY_JOBS } from '../../src/modules/search/search.constants.js';
import type { ConfigStore } from '../../src/modules/config/config-store.service.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const realEnv = {
  get: (key: string) => {
    const value = process.env[key];
    if (value === undefined) throw new Error(`integration env has no ${key}`);
    return key === 'OPENSEARCH_TLS_REJECT_UNAUTHORIZED' ? value === 'true' : value;
  },
  optional: (key: string) => process.env[key],
  isProduction: false,
} as unknown as EnvService;

const NOW = new Date('2026-09-10T12:00:00.000Z');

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
  'search.typo_tolerance': {
    enabled: false,
    minTermLength: 4,
    fuzziness: 'AUTO',
    prefixLength: 1,
    maxExpansions: 50,
  },
  'search.suggestions': {
    enabled: true,
    maxResults: 8,
    minPrefixLength: 3,
    minSearches: 5,
    trendingDays: 7,
    trendingMinSearches: 5,
    trendingMax: 10,
  },
  'recommendation.related': {
    enabled: true,
    phraseLimit: 200,
    sampleSize: 50,
    minOverlap: 0.1,
    maxPerQuery: 8,
  },
};

function configStore(values: Record<string, unknown> = settings): ConfigStore {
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
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    ...overrides,
  };
}

/** The message of a constraint violation, or `''` when the write succeeded. */
async function refusal(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
    return '';
  } catch (error) {
    return (error as QueryFailedError).message;
  }
}

/**
 * TASK-108z · the grants `infra/k8s/data/base/postgres/bootstrap.sql` gives the
 * two roles that could run the build, read from that file rather than copied,
 * with the role renamed for a throwaway login. The indexer's is SELECT-only on
 * purpose, and every build on prod and staging was refused under it.
 */
const BOOTSTRAP = readFileSync(
  resolve(import.meta.dirname, '../../../../infra/k8s/data/base/postgres/bootstrap.sql'),
  'utf8',
);
type Role = 'jeiger_worker' | 'jeiger_indexer';

/**
 * Every `GRANT … ON ALL TABLES IN SCHEMA public TO …` in bootstrap.sql that
 * names `role`, re-addressed to `login`. All of them, so a grant added later
 * that widens the role is applied here too.
 */
function grantsFor(role: Role, login: string): string[] {
  const statements = [
    ...BOOTSTRAP.matchAll(/GRANT ([A-Z, ]+) ON ALL TABLES IN SCHEMA public\s+TO ([a-z_, ]+);/gu),
  ]
    .filter((match) => (match[2] ?? '').split(/,\s*/u).includes(role))
    .map((match) => `GRANT ${match[1] ?? ''} ON ALL TABLES IN SCHEMA public TO ${login}`);
  if (statements.length === 0) throw new Error(`bootstrap.sql grants ${role} no table privilege`);
  return statements;
}

describe('People also search for', () => {
  let dataSource: DataSource;
  let opensearch: OpenSearchService;
  let client: OpenSearchClient;
  let index: SearchIndexService;
  let builder: RelatedQueriesBuilder;
  let reader: RelatedQueriesService;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();

    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    // `DROP SCHEMA` takes PostGIS with it, and the geo migration needs it back.
    await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');

    /*
     * The chain `search_featured_slots` needs, not the whole of it: its scope
     * columns are foreign keys to `categories` and `locations`. Hand-listed the
     * way `search-featured-slots.integration.test.ts` lists them — which P57
     * records as a thing that drifts, so a module adding a column to a table
     * borrowed here is what breaks it.
     */
    const runner = dataSource.createQueryRunner();
    try {
      await new CreateConfigAndAdminAudit1789000000000().up(runner);
      await new CreateIdentityTables1789000300000().up(runner);
      await new CreatePhoneOauthAndProfiles1789000400000().up(runner);
      await new CreateGeoHierarchy1789000800000().up(runner);
      await new CreateTaxonomyAndCatalogs1789000900000().up(runner);
      await new CreateSearchTables1789001400000().up(runner);
      await new CreateSearchRelatedQueries1789006500000().up(runner);
    } finally {
      await runner.release();
    }

    opensearch = new OpenSearchService(realEnv);
    client = opensearch.client;
    index = new SearchIndexService(
      opensearch,
      configStore(),
      new DocumentEmbedder(configStore() as never, opensearch),
    );
    await index.ensureIndexes();

    builder = new RelatedQueriesBuilder(dataSource, index, configStore());
    reader = new RelatedQueriesService(dataSource, configStore());
  }, 180_000);

  afterAll(async () => {
    // Guarded: a failure in `beforeAll` leaves these undefined, and a teardown
    // that throws hides the error that actually caused it.
    if (client !== undefined) {
      await client.indices.delete({
        index: `${index.aliasOf('business')}*`,
        ignore_unavailable: true,
      });
      await client.close();
    }
    if (dataSource?.isInitialized) await dataSource.destroy();
  });

  beforeEach(async () => {
    await dataSource.query('TRUNCATE search_query_stats, search_related_queries');
    await client.deleteByQuery({
      index: index.aliasOf('business'),
      refresh: true,
      body: { query: { match_all: {} } },
    });
  });

  /** Record `searches` of a phrase on a day inside the trending window. */
  async function searched(query: string, searches: number, daysAgo = 1): Promise<void> {
    const day = new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);
    await dataSource.query(
      `INSERT INTO search_query_stats (day, query, entity_type, searches)
            VALUES ($1::date, $2, 'all', $3)`,
      [day, query, searches],
    );
  }

  async function put(documents: SearchDocument[]): Promise<void> {
    await index.bulk('business', documents);
    await index.refresh('business');
  }

  /* ------------------------------------------------------------ the relation */

  it('relates two phrases that find the same listings, and not one that does not', async () => {
    await put([
      document({ id: 'cafe-1', name: 'Blue Bottle coffee espresso bar' }),
      document({ id: 'cafe-2', name: 'Monmouth coffee espresso roastery' }),
      document({ id: 'plumb-1', name: 'Ace emergency plumber' }),
    ]);
    await searched('coffee', 40);
    await searched('espresso', 30);
    await searched('plumber', 20);

    const outcome = await builder.build(NOW);
    expect(outcome.skipped).toBeNull();
    expect(outcome.phrases).toBe(3);

    const coffee = await reader.relatedTo('coffee');
    expect(coffee.related.map((entry) => entry.text)).toEqual(['espresso']);
    expect(coffee.related[0]?.score).toBeGreaterThan(0);

    // The relation is stored in both directions.
    expect((await reader.relatedTo('espresso')).related.map((entry) => entry.text)).toEqual([
      'coffee',
    ]);

    // And a phrase that finds different things is related to nothing.
    expect((await reader.relatedTo('plumber')).related).toEqual([]);
  });

  /* ------------------------------------------------ the two publication rules */

  it('sums a phrase across days, so the floor is a total rather than a best day', async () => {
    await put([document({ id: 'cafe-1', name: 'Blue Bottle coffee espresso bar' })]);
    // Two a day for three days — below the floor on every single day, and above
    // it in total. An implementation that read one day would publish neither.
    await searched('coffee', 2, 1);
    await searched('coffee', 2, 2);
    await searched('coffee', 2, 3);
    await searched('espresso', 30);

    expect((await builder.build(NOW)).phrases).toBe(2);
  });

  it('never considers a phrase below the volume floor', async () => {
    await put([document({ id: 'cafe-1', name: 'Blue Bottle coffee espresso bar' })]);
    await searched('coffee', 40);
    // One search: overwhelmingly likely to be one person's.
    await searched('espresso', 1);

    expect((await builder.build(NOW)).phrases).toBe(1);
    expect((await reader.relatedTo('coffee')).related).toEqual([]);
  });

  /**
   * The half no count can do. A phone number two hundred people searched for is
   * still a phone number, so the scrubber runs on what the floor let through.
   */
  it('never publishes a phrase the PII scrubber changes, however many searched it', async () => {
    await put([
      document({ id: 'cafe-1', name: 'Blue Bottle coffee espresso bar 555-123-4567' }),
      document({ id: 'cafe-2', name: 'Monmouth coffee espresso 555-123-4567' }),
    ]);
    await searched('coffee', 400);
    await searched('555-123-4567', 400);

    await builder.build(NOW);

    expect((await reader.relatedTo('coffee')).related).toEqual([]);
    const rows = (await dataSource.query(
      `SELECT query, related FROM search_related_queries`,
    )) as unknown[];
    expect(rows).toEqual([]);
  });

  /**
   * **The gap, asserted rather than hidden** — PRD §12 q578.
   *
   * `scrubPii`'s `PHONE` pattern caps its first digit block at four
   * (`\d{1,4}(?:[\s.-]\d{2,4}){1,4}`), so a number written the way most of
   * the world writes one — a five-digit UK mobile prefix, `07700 900123` —
   * is not recognised and the phrase is published.
   *
   * This is not P83e's to fix: `scrubPii` is the AI prompt scrubber, the
   * suggestion panel's second rule and OTel's query redaction all at once, and
   * `GET /search/suggest` has had exactly this exposure since P83b. Widening
   * the pattern is a change with that whole blast radius and its own false
   * positives (a five-digit postcode and a six-digit date would start matching).
   *
   * So the behaviour is pinned here: a test that fails the day somebody fixes
   * it, pointing at the question that says what to do.
   */
  it('does not recognise an international phone shape, and publishes it (q578)', async () => {
    await put([
      document({ id: 'cafe-1', name: 'Blue Bottle coffee espresso bar 07700 900123' }),
      document({ id: 'cafe-2', name: 'Monmouth coffee espresso 07700 900123' }),
    ]);
    await searched('coffee', 400);
    await searched('07700 900123', 400);

    await builder.build(NOW);

    expect((await reader.relatedTo('coffee')).related.map((entry) => entry.text)).toEqual([
      '07700 900123',
    ]);
  });

  /* ------------------------------------------------------------- replace whole */

  it('replaces the whole set, so a phrase that fell below the floor stops answering', async () => {
    await put([
      document({ id: 'cafe-1', name: 'Blue Bottle coffee espresso bar' }),
      document({ id: 'cafe-2', name: 'Monmouth coffee espresso roastery' }),
    ]);
    await searched('coffee', 40);
    await searched('espresso', 30);
    await builder.build(NOW);
    expect((await reader.relatedTo('coffee')).related).toHaveLength(1);

    // The next night, `espresso` has dropped out of the window.
    await dataSource.query(`DELETE FROM search_query_stats WHERE query = 'espresso'`);
    await builder.build(NOW);

    expect((await reader.relatedTo('coffee')).related).toEqual([]);
    expect((await reader.relatedTo('espresso')).related).toEqual([]);
  });

  it('leaves yesterday’s relations alone when the setting is turned off', async () => {
    await put([
      document({ id: 'cafe-1', name: 'Blue Bottle coffee espresso bar' }),
      document({ id: 'cafe-2', name: 'Monmouth coffee espresso roastery' }),
    ]);
    await searched('coffee', 40);
    await searched('espresso', 30);
    await builder.build(NOW);

    const off = new RelatedQueriesBuilder(
      dataSource,
      index,
      configStore({
        ...settings,
        'recommendation.related': {
          ...(settings['recommendation.related'] as object),
          enabled: false,
        },
      }),
    );
    expect((await off.build(NOW)).skipped).toBe('disabled');

    // Yesterday's relations survive a disabled build: turning the feature off
    // stops it being *shown* (the reader checks the same flag) rather than
    // destroying work that would take a night to recompute.
    const rows = (await dataSource.query(
      `SELECT count(*)::int AS count FROM search_related_queries`,
    )) as { count: number }[];
    expect(rows[0]?.count).toBeGreaterThan(0);
  });

  it('answers nothing while the setting is off, whatever the table holds', async () => {
    await put([
      document({ id: 'cafe-1', name: 'Blue Bottle coffee espresso bar' }),
      document({ id: 'cafe-2', name: 'Monmouth coffee espresso roastery' }),
    ]);
    await searched('coffee', 40);
    await searched('espresso', 30);
    await builder.build(NOW);

    const off = new RelatedQueriesService(
      dataSource,
      configStore({
        ...settings,
        'recommendation.related': {
          ...(settings['recommendation.related'] as object),
          enabled: false,
        },
      }),
    );
    expect((await off.relatedTo('coffee')).related).toEqual([]);
  });

  /* --------------------------------------------------- the migration's rules */

  it('refuses a phrase related to itself', async () => {
    const message = await refusal(async () =>
      dataSource.query(
        `INSERT INTO search_related_queries (query, related, score, rank)
              VALUES ('coffee', 'coffee', 0.5, 1)`,
      ),
    );
    expect(message).toContain('search_related_queries_distinct_check');
  });

  it('refuses a score outside (0, 1]', async () => {
    const messages = await Promise.all(
      [0, 1.5, -0.2].map(async (score) =>
        refusal(async () =>
          dataSource.query(
            `INSERT INTO search_related_queries (query, related, score, rank)
                  VALUES ('coffee', $1, $2, 1)`,
            [`other-${String(score)}`, score],
          ),
        ),
      ),
    );
    for (const message of messages) {
      expect(message).toContain('search_related_queries_score_check');
    }
  });

  it('refuses a phrase that is not lower-case, so it could never be found', async () => {
    const message = await refusal(async () =>
      dataSource.query(
        `INSERT INTO search_related_queries (query, related, score, rank)
              VALUES ('Coffee', 'espresso', 0.5, 1)`,
      ),
    );
    expect(message).toContain('search_related_queries_query_check');
  });

  it('refuses a rank below one', async () => {
    const message = await refusal(async () =>
      dataSource.query(
        `INSERT INTO search_related_queries (query, related, score, rank)
              VALUES ('coffee', 'espresso', 0.5, 0)`,
      ),
    );
    expect(message).toContain('search_related_queries_rank_check');
  });

  /* ------------------------------------------------- the role that runs it */

  describe('as the role of the deployable that runs it (TASK-108z)', () => {
    const logins: string[] = [];
    const sources: DataSource[] = [];

    /** A login holding exactly `role`'s grants from bootstrap.sql. */
    async function connectAs(role: Role): Promise<DataSource> {
      const login = `t108z_${role}`;
      await dataSource.query(`DROP ROLE IF EXISTS ${login}`);
      await dataSource.query(`CREATE ROLE ${login} LOGIN PASSWORD 't108z'`);
      await dataSource.query(`GRANT USAGE ON SCHEMA public TO ${login}`);
      // One simple-protocol query: no parameters, so several statements are fine.
      await dataSource.query(grantsFor(role, login).join('; '));
      logins.push(login);
      const url = new URL(env.DATABASE_URL);
      url.username = login;
      url.password = 't108z';
      const source = new DataSource(
        dataSourceOptionsFrom({ ...env, DATABASE_URL: url.toString() }),
      );
      await source.initialize();
      sources.push(source);
      return source;
    }

    afterAll(async () => {
      await Promise.all(sources.filter((s) => s.isInitialized).map(async (s) => s.destroy()));
      if (logins.length > 0) {
        const all = logins.join(', ');
        await dataSource.query(`DROP OWNED BY ${all}; DROP ROLE IF EXISTS ${all}`);
      }
    });

    async function seeded(): Promise<void> {
      await put([
        document({ id: 'cafe-1', name: 'Blue Bottle coffee espresso bar' }),
        document({ id: 'cafe-2', name: 'Monmouth coffee espresso roastery' }),
      ]);
      await searched('coffee', 40);
      await searched('espresso', 30);
    }

    const due = {
      name: SEARCH_DISCOVERY_JOBS.relatedQueries,
      data: {},
      attemptsMade: 0,
      opts: { attempts: 1 },
      id: 'role-related',
    } as never;

    it("api-worker's jeiger_worker runs the job end to end through its processor", async () => {
      await seeded();
      const worker = await connectAs('jeiger_worker');
      const processor = new SearchDiscoveryProcessor(
        { deadLetter: async () => undefined } as never,
        new RelatedQueriesBuilder(worker, index, configStore()),
      );

      const outcome = await processor.process(due);

      expect(outcome).toMatchObject({ skipped: null, phrases: 2 });
      expect((await reader.relatedTo('coffee')).related.map((entry) => entry.text)).toEqual([
        'espresso',
      ]);
    });

    it("the indexer's jeiger_indexer is refused the write, which is why it no longer runs it", async () => {
      await seeded();
      const indexer = await connectAs('jeiger_indexer');

      await expect(
        new RelatedQueriesBuilder(indexer, index, configStore()).build(NOW),
      ).rejects.toThrow('permission denied for table search_related_queries');
      // Its reads still work: the role is narrow, not broken.
      expect(await indexer.query('SELECT count(*)::int AS n FROM search_query_stats')).toEqual([
        { n: 2 },
      ]);
    });
  });
});
