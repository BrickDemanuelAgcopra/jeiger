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
 * holding that role and nothing else. The templates are put as `jeiger_api`,
 * also loaded from that file, as the migrate job puts them.
 *
 * TASK-108n: the reindex job and the boot hook run as `jeiger_indexer` with no
 * template put inside the call — `indices:admin/index_template/put` is
 * `jeiger_api`'s alone, and the indexer used to ask for it on every boot and
 * every console-triggered reindex.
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
import type { Logger } from '@nestjs/common';
import { SEARCH_ENTITY_TYPES } from '@jeiger/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { CONTAINER_IMAGES } from '../setup/containers.js';
import type { EnvService } from '../../src/env/env.service.js';
import { OpenSearchService } from '../../src/infra/opensearch/opensearch.service.js';
import { SearchDocumentRegistry } from '../../src/modules/search/index/document-source.registry.js';
import { SearchIndexService } from '../../src/modules/search/index/search-index.service.js';
import { DocumentEmbedder } from '../../src/modules/search/index/document-embedder.service.js';
import type { SearchDocument } from '../../src/modules/search/index/search-document.types.js';
import { ReindexService } from '../../src/modules/search/reindex/reindex.service.js';
import { RebuildService } from '../../src/modules/search/reindex/rebuild.service.js';
import { IndexerProcessor } from '../../src/modules/search/reindex/indexer.processor.js';
import { INDEXER_JOBS } from '../../src/modules/search/search.constants.js';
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
const API_PASSWORD = `Hm7&xB${randomBytes(12).toString('hex')}`;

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
  let asApi: OpenSearchService;
  let index: SearchIndexService;
  /** The same service as `admin`, for looking at what the indexer left. */
  let adminIndex: SearchIndexService;
  /** As `jeiger_api`: the migrate job's half (`db:migrate:search`). */
  let apiIndex: SearchIndexService;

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

    // One at a time: the Security REST API keeps each type (`roles`,
    // `rolesmapping`…) as one document, and a parallel version of this loop
    // failed the setup with a bodiless refusal.
    for (const [user, password] of [
      ['jeiger_indexer', INDEXER_PASSWORD],
      ['jeiger_api', API_PASSWORD],
    ] as const) {
      /* oxlint-disable no-await-in-loop -- sequential on purpose, see above */
      await admin.transport.request({
        method: 'PUT',
        path: `/_plugins/_security/api/roles/${user}`,
        body: roleFromValues(user),
      });
      await admin.transport.request({
        method: 'PUT',
        path: `/_plugins/_security/api/internalusers/${user}`,
        body: { password, backend_roles: [user] },
      });
      await admin.transport.request({
        method: 'PUT',
        path: `/_plugins/_security/api/rolesmapping/${user}`,
        body: { backend_roles: [user] },
      });
      /* oxlint-enable no-await-in-loop */
    }

    asAdmin = new OpenSearchService(envFor(url, 'admin', ADMIN_PASSWORD));
    asIndexer = new OpenSearchService(envFor(url, 'jeiger_indexer', INDEXER_PASSWORD));
    asApi = new OpenSearchService(envFor(url, 'jeiger_api', API_PASSWORD));

    adminIndex = new SearchIndexService(
      asAdmin,
      configStore(),
      new DocumentEmbedder(configStore() as never, asAdmin, null),
    );
    // The migrate job's half, as the API's user: templates, and the first
    // concrete index behind each alias.
    apiIndex = new SearchIndexService(
      asApi,
      configStore(),
      new DocumentEmbedder(configStore() as never, asApi, null),
    );
    await apiIndex.ensureIndexes();

    index = new SearchIndexService(asIndexer, configStore(), embedder());
  }, 300_000);

  afterAll(async () => {
    await asIndexer?.client.close();
    await asApi?.client.close();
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

  it('puts all five templates as jeiger_api, the migrate job', async () => {
    const templates = await Promise.all(
      SEARCH_ENTITY_TYPES.map(
        async (type) =>
          (await admin.indices.existsIndexTemplate({ name: asAdmin.templateNameOf(type) })).body,
      ),
    );
    expect(templates).toEqual(SEARCH_ENTITY_TYPES.map(() => true));
  });

  it('runs the search.reindex job, re-creating a deleted index with no template', async () => {
    // What a console reindex has to recover from — an operator deleted the
    // index — made harder: the template is gone too, so the index the job
    // creates is mapped only if the create request carries the mapping.
    const template = asAdmin.templateNameOf('business');
    await Promise.all(
      (await adminIndex.indicesBehind('business')).map((old) =>
        admin.indices.delete({ index: old }),
      ),
    );
    await admin.indices.deleteIndexTemplate({ name: template });

    try {
      documents = [document('a'), document('b')];
      const reindex = new ReindexService(registry(), index, configStore(), embedder());
      const processor = new IndexerProcessor(
        { deadLetter: async () => undefined } as never,
        reindex,
        {} as never,
      );

      // Through the processor, as the console's job reaches it; before
      // TASK-108n this was refused `indices:admin/index_template/put`.
      const result = await processor.process({
        name: INDEXER_JOBS.reindex,
        data: { indexes: ['business'] },
        attemptsMade: 0,
        opts: { attempts: 1 },
        id: 'role-reindex',
      } as never);

      expect(result.outcomes).toEqual([expect.objectContaining({ index: 'business', indexed: 2 })]);
      expect((await admin.indices.existsIndexTemplate({ name: template })).body).toBe(false);
      const [created] = await adminIndex.indicesBehind('business');
      const mapping = await admin.indices.getMapping({ index: created ?? '' });
      expect(Object.values(mapping.body)[0]?.mappings).toMatchObject({ dynamic: 'strict' });
    } finally {
      await apiIndex.ensureIndexes();
    }
  });

  it('boots as jeiger_indexer without an error, creating what is missing', async () => {
    await Promise.all(
      (await adminIndex.indicesBehind('group')).map((old) => admin.indices.delete({ index: old })),
    );
    const booted = new SearchIndexService(asIndexer, configStore(), embedder());
    const errors = vi.spyOn(Reflect.get(booted, 'logger') as Logger, 'error');

    await booted.onApplicationBootstrap();

    expect(errors).not.toHaveBeenCalled();
    expect(await adminIndex.indicesBehind('group')).toHaveLength(1);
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

  it('reads back what it wrote: the hours refresh search, the related-query build search (as jeiger_api) and the vectors mget', async () => {
    await index.bulk('business', [document('a', { name: 'Blue Bottle' })]);
    await index.refresh('business');

    const found = await index.search(['business'], { query: { match: { name: 'blue' } } });
    expect(found.hits.map((hit) => hit.id)).toEqual(['a']);
    // TASK-108z: the related-query build runs in api-worker, whose OpenSearch
    // user is jeiger_api; its search must still be answered there.
    const asWorker = await apiIndex.search(['business'], { query: { match: { name: 'blue' } } });
    expect(asWorker.hits.map((hit) => hit.id)).toEqual(['a']);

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
