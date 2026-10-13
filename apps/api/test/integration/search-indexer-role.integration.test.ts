/**
 * TASK-108k · the indexer's work, run as the indexer's own OpenSearch user.
 *
 * Every other search suite talks to a node with the security plugin off, as
 * `admin` in effect, so none of them can see a role that is too narrow for the
 * code that uses it — and that is how `v0.6.0-rc.3` shipped an indexer whose
 * reindex sweep, hours refresh, related-query build and rebuild were all
 * refused `403` on the cluster (PRD §12 q1214).
 *
 * This suite starts its own node with the plugin **on**, loads `jeiger_indexer`
 * **from `infra/k8s/data/values/opensearch.values.yaml`** — the file
 * `securityadmin.sh` applies, not a copy — and runs the real services as a user
 * holding that role and nothing else. The templates are put as `admin`, which
 * stands in for the migrate job's `jeiger_api`.
 *
 * It also holds the other half of the decision: the role reaches `jeiger-*`
 * and nothing outside it.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

import { Client } from '@opensearch-project/opensearch';
import { OpenSearchContainer, type StartedOpenSearchContainer } from '@testcontainers/opensearch';
import { parse } from 'yaml';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { CONTAINER_IMAGES } from '../setup/containers.js';
import type { EnvService } from '../../src/env/env.service.js';
import { OpenSearchService } from '../../src/infra/opensearch/opensearch.service.js';
import { SearchDocumentRegistry } from '../../src/modules/search/index/document-source.registry.js';
import { SearchIndexService } from '../../src/modules/search/index/search-index.service.js';
import { DocumentEmbedder } from '../../src/modules/search/index/document-embedder.service.js';
import type { SearchDocument } from '../../src/modules/search/index/search-document.types.js';
import { ReindexService } from '../../src/modules/search/reindex/reindex.service.js';
import { RebuildService } from '../../src/modules/search/reindex/rebuild.service.js';
import type { ConfigStore } from '../../src/modules/config/config-store.service.js';

const VALUES_FILE = resolve(
  import.meta.dirname,
  '../../../../infra/k8s/data/values/opensearch.values.yaml',
);

/** Inside `jeiger-*`, as every deployed prefix is (`jeiger-staging`, `jeiger-prod`). */
const PREFIX = `jeiger-roletest-${process.pid}`;

/** Strong enough for the security plugin's password rules; never leaves the container. */
const ADMIN_PASSWORD = `Kv9#qT${randomBytes(12).toString('hex')}`;
const INDEXER_PASSWORD = `Rw4%pZ${randomBytes(12).toString('hex')}`;

interface RoleDefinition {
  cluster_permissions?: string[];
  index_permissions?: { index_patterns: string[]; allowed_actions: string[] }[];
}

/** One role, as `securityadmin.sh` would load it from the values file. */
function roleFromValues(name: string): RoleDefinition {
  const values = parse(readFileSync(VALUES_FILE, 'utf8')) as {
    securityConfig: { config: { data: Record<string, string> } };
  };
  const roles = parse(values.securityConfig.config.data['roles.yml'] ?? '') as Record<
    string,
    RoleDefinition & { reserved?: boolean }
  >;
  const role = roles[name];
  if (role === undefined) throw new Error(`${VALUES_FILE} has no role ${name}`);
  // `reserved` is the file's bookkeeping, not a permission.
  const { reserved: _reserved, ...permissions } = role;
  return permissions;
}

function envFor(url: string, username: string, password: string): EnvService {
  const values: Record<string, unknown> = {
    OPENSEARCH_URL: url,
    OPENSEARCH_USERNAME: username,
    OPENSEARCH_PASSWORD: password,
    // The plugin's self-signed demo certificate, in a container this file owns.
    OPENSEARCH_TLS_REJECT_UNAUTHORIZED: false,
    OPENSEARCH_INDEX_PREFIX: PREFIX,
  };
  return {
    get: (key: string) => {
      if (!(key in values)) throw new Error(`role suite env has no ${key}`);
      return values[key];
    },
    optional: (key: string) => values[key],
    isProduction: false,
  } as unknown as EnvService;
}

const settings: Record<string, unknown> = {
  'search.synonyms': [],
  'search.vector': { enabled: false, dimension: null },
  'search.index_rules': { business: true, product: true, group: true, event: true, people: false },
};

function configStore(): ConfigStore {
  return {
    get: async (key: string) => {
      if (!(key in settings)) throw new Error(`role suite config has no ${key}`);
      return settings[key];
    },
  } as unknown as ConfigStore;
}

function document(id: string, overrides: Partial<SearchDocument> = {}): SearchDocument {
  return {
    id,
    entityType: 'business',
    searchable: true,
    slug: id,
    name: `Listing ${id}`,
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

/** The status a refused call carries, or `undefined` when it was not refused. */
async function statusOf(call: Promise<unknown>): Promise<number | undefined> {
  try {
    await call;
    return undefined;
  } catch (error) {
    return (error as { meta?: { statusCode?: number } }).meta?.statusCode;
  }
}

describe('the indexer, as jeiger_indexer, against a secured OpenSearch (TASK-108k)', () => {
  let container: StartedOpenSearchContainer;
  let admin: Client;
  let asAdmin: OpenSearchService;
  let asIndexer: OpenSearchService;
  let index: SearchIndexService;
  /** The same service as `admin`, for looking at what the indexer left. */
  let adminIndex: SearchIndexService;

  /** The indexer's documents: what its source would say exists right now. */
  let documents: SearchDocument[] = [];

  function registry(): SearchDocumentRegistry {
    const registered = new SearchDocumentRegistry();
    registered.register({
      index: 'business',
      load: async (ids) => ids.map((id) => documents.find((entry) => entry.id === id) ?? null),
      scan: async (cursor) =>
        cursor === null
          ? { ids: documents.map((entry) => entry.id), cursor: null }
          : { ids: [], cursor: null },
    });
    return registered;
  }

  function embedder(): DocumentEmbedder {
    return new DocumentEmbedder(configStore() as never, asIndexer, null);
  }

  beforeAll(async () => {
    container = await new OpenSearchContainer(CONTAINER_IMAGES.opensearch)
      .withSecurityEnabled(true)
      .withPassword(ADMIN_PASSWORD)
      // As `test/setup/containers.ts` does: a throwaway node on a full CI disk.
      .withEnvironment({ 'cluster.routing.allocation.disk.threshold_enabled': 'false' })
      .withStartupTimeout(240_000)
      .start();

    const url = container.getHttpUrl();
    admin = new Client({
      node: url,
      auth: { username: 'admin', password: ADMIN_PASSWORD },
      ssl: { rejectUnauthorized: false },
    });

    await admin.transport.request({
      method: 'PUT',
      path: '/_plugins/_security/api/roles/jeiger_indexer',
      body: roleFromValues('jeiger_indexer'),
    });
    await admin.transport.request({
      method: 'PUT',
      path: '/_plugins/_security/api/internalusers/jeiger_indexer',
      body: { password: INDEXER_PASSWORD, backend_roles: ['jeiger_indexer'] },
    });
    await admin.transport.request({
      method: 'PUT',
      path: '/_plugins/_security/api/rolesmapping/jeiger_indexer',
      body: { backend_roles: ['jeiger_indexer'] },
    });

    asAdmin = new OpenSearchService(envFor(url, 'admin', ADMIN_PASSWORD));
    asIndexer = new OpenSearchService(envFor(url, 'jeiger_indexer', INDEXER_PASSWORD));

    // The migrate job's half, as the API's user: templates, and the first
    // concrete index behind each alias.
    adminIndex = new SearchIndexService(
      asAdmin,
      configStore(),
      new DocumentEmbedder(configStore() as never, asAdmin, null),
    );
    await adminIndex.ensureIndexes();

    index = new SearchIndexService(asIndexer, configStore(), embedder());
  }, 300_000);

  afterAll(async () => {
    await asIndexer?.client.close();
    await asAdmin?.client.close();
    await admin?.close();
    await container?.stop();
  });

  beforeEach(async () => {
    documents = [];
    // A test's last bulk is unrefreshed (`refresh: false`), and deleting a
    // document the searcher has not seen rewritten is a version conflict.
    await admin.indices.refresh({ index: asAdmin.nameOf('business') });
    await admin.deleteByQuery({
      index: asAdmin.nameOf('business'),
      conflicts: 'proceed',
      refresh: true,
      body: { query: { match_all: {} } },
    });
  });

  it('runs a reindex to the end, sweep included', async () => {
    // Written before the run and never mentioned by it: what the sweep exists
    // to remove, and the call `jeiger_indexer` was refused.
    await index.bulk('business', [document('deleted-while-down')]);
    await index.refresh('business');

    documents = [document('a'), document('b')];
    const outcome = await new ReindexService(registry(), index, configStore(), embedder()).reindex(
      'business',
    );

    expect(outcome).toMatchObject({ indexed: 2, swept: 1 });
    const left = await adminIndex.search(['business'], { size: 10 });
    expect(left.hits.map((hit) => hit.id).toSorted()).toEqual(['a', 'b']);
  });

  it('runs the scheduled opening-hours refresh, which starts with a search', async () => {
    const soon = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    documents = [document('closing-soon', { openWindowsUntil: soon })];
    await index.bulk('business', documents);
    await index.refresh('business');

    const refreshed = await new ReindexService(
      registry(),
      index,
      configStore(),
      embedder(),
    ).refreshOpenWindows();

    expect(refreshed).toBe(1);
  });

  it('runs a rebuild to the end, old index dropped', async () => {
    documents = [document('a')];
    const before = await index.indicesBehind('business');

    const outcome = await new RebuildService(registry(), index, embedder(), configStore()).rebuild(
      'business',
      0,
    );

    expect(outcome.replaced).toEqual(before);
    const stillThere = await Promise.all(
      before.map(async (old) => (await admin.indices.exists({ index: old })).body),
    );
    expect(stillThere).toEqual(before.map(() => false));
    expect(await index.indicesBehind('business')).toEqual([outcome.target]);
  });

  it('reads back what it wrote: the search the related-query build runs and the vectors mget', async () => {
    await index.bulk('business', [document('a', { name: 'Blue Bottle' })]);
    await index.refresh('business');

    const found = await index.search(['business'], { query: { match: { name: 'blue' } } });
    expect(found.hits.map((hit) => hit.id)).toEqual(['a']);

    // `knownVectors` swallows an error as "nothing known", so assert the call
    // itself: a refused mget answers per document, not with a thrown error.
    const fetched = await asIndexer.client.mget({
      index: asIndexer.nameOf('business'),
      body: { ids: ['a'] },
    });
    expect((fetched.body as { docs: { found?: boolean }[] }).docs).toEqual([
      expect.objectContaining({ found: true }),
    ]);
  });

  it('reaches nothing outside jeiger-*', async () => {
    await admin.indices.create({ index: 'roletest-outside' });

    expect(await statusOf(asIndexer.client.indices.create({ index: 'roletest-mine' }))).toBe(403);
    expect(await statusOf(asIndexer.client.search({ index: 'roletest-outside' }))).toBe(403);
    expect(await statusOf(asIndexer.client.indices.delete({ index: 'roletest-outside' }))).toBe(
      403,
    );
    expect(await statusOf(asIndexer.client.search({ index: '.opendistro_security' }))).toBe(403);
  });
});
