/**
 * `SearchIndexService` over a recording OpenSearch client (PDD §11; ADR-004,
 * ADR-092): boot never throws, writes reach every live target (the alias and,
 * during a rebuild, the building index), a rejected bulk item surfaces, and a
 * 404 is not an error where the service says it is not. The cluster's own
 * behaviour is `search.integration.test.ts`'s.
 */

import { describe, expect, it } from 'vitest';
import { SEARCH_ENTITY_TYPES } from '@jeiger/contracts';

import { SearchIndexService } from '../../../src/modules/search/index/search-index.service.js';
import type { SearchDocument } from '../../../src/modules/search/index/search-document.types.js';
import { searchDocument } from './support/fakes.js';

interface Call {
  readonly method: string;
  readonly params: Record<string, unknown>;
}

const httpError = (statusCode: number) =>
  Object.assign(new Error(`status ${String(statusCode)}`), { statusCode });

class FakeClient {
  readonly calls: Call[] = [];
  /** Per method, answers or errors in order; a function is called with the params. */
  readonly answers = new Map<string, unknown[]>();

  private async answer(method: string, params: Record<string, unknown>): Promise<unknown> {
    this.calls.push({ method, params });
    const queue = this.answers.get(method) ?? [];
    const next = queue.shift();
    if (next instanceof Error) throw next;
    if (typeof next === 'function') return (next as (p: unknown) => unknown)(params);
    return next ?? { body: {} };
  }

  readonly index = (params: Record<string, unknown>) => this.answer('index', params);
  readonly delete = (params: Record<string, unknown>) => this.answer('delete', params);
  readonly bulk = (params: Record<string, unknown>) => this.answer('bulk', params);
  readonly deleteByQuery = (params: Record<string, unknown>) =>
    this.answer('deleteByQuery', params);
  readonly search = (params: Record<string, unknown>) => this.answer('search', params);
  readonly indices = {
    refresh: (params: Record<string, unknown>) => this.answer('refresh', params),
    create: (params: Record<string, unknown>) => this.answer('create', params),
    delete: (params: Record<string, unknown>) => this.answer('indices.delete', params),
    getAlias: (params: Record<string, unknown>) => this.answer('getAlias', params),
    updateAliases: (params: Record<string, unknown>) => this.answer('updateAliases', params),
    putIndexTemplate: (params: Record<string, unknown>) => this.answer('putIndexTemplate', params),
    existsAlias: (params: Record<string, unknown>) => this.answer('existsAlias', params),
  };

  on(method: string, ...answers: unknown[]): void {
    this.answers.set(method, [...(this.answers.get(method) ?? []), ...answers]);
  }

  of(method: string): Call[] {
    return this.calls.filter((call) => call.method === method);
  }
}

function harness(options: { embedded?: number; configFails?: boolean } = {}) {
  const client = new FakeClient();
  const opensearch = {
    client,
    nameOf: (index: string) => `t_${index}`,
    templateNameOf: (index: string) => `t_${index}_template`,
    patternOf: (index: string) => `t_${index}*`,
  };
  const config = {
    get: async (key: string) => {
      if (options.configFails === true) throw new Error('config down');
      return key === 'search.synonyms' ? [] : { enabled: false, dimension: null };
    },
  };
  const embedder = {
    attach: async (_index: string, documents: readonly SearchDocument[]) => ({
      documents,
      outcome: { embedded: options.embedded ?? 0, reused: 0, skipped: 0 },
    }),
  };
  const service = new SearchIndexService(opensearch as never, config as never, embedder as never);
  return { service, client };
}

describe('SearchIndexService — boot', () => {
  it('ensureIndexes puts every template and creates only the indexes whose alias is missing', async () => {
    const { service, client } = harness();
    client.on(
      'existsAlias',
      { body: true },
      { body: false },
      { body: false },
      { body: false },
      { body: false },
    );
    // One replica lost the creation race: a 400 is the right outcome.
    client.on('create', { body: {} }, httpError(400));
    const prepared = await service.ensureIndexes();
    expect(prepared).toEqual([...SEARCH_ENTITY_TYPES]);
    expect(client.of('putIndexTemplate')).toHaveLength(SEARCH_ENTITY_TYPES.length);
    expect(client.of('putIndexTemplate')[0]?.params).toMatchObject({
      name: 't_business_template',
      body: { index_patterns: ['t_business*'], priority: 100 },
    });
    // Asked within the index's own pattern: a cluster-wide alias lookup is 403
    // for a role holding only `jeiger-*` (the v0.6.0-rc.3 staging failure).
    expect(client.of('existsAlias').map((call) => call.params)).toEqual(
      SEARCH_ENTITY_TYPES.map((index) => ({ index: `t_${index}*`, name: `t_${index}` })),
    );
    expect(client.of('create')).toHaveLength(SEARCH_ENTITY_TYPES.length - 1);
    expect(client.of('create')[0]?.params).toMatchObject({
      index: 't_product-000001',
      body: { aliases: { t_product: {} } },
    });
  });

  it('boot and createMissing put no template, and create with the mapping in the request', async () => {
    // TASK-108n: the indexer's OpenSearch user is refused a template put, so
    // only the migration job's `ensureIndexes` may make one — and an index
    // created here must be mapped whether or not that template exists.
    const { service, client } = harness();
    client.on('existsAlias', { body: true }, { body: false });
    await service.onApplicationBootstrap();
    expect(await service.createMissing()).toEqual([...SEARCH_ENTITY_TYPES]);

    expect(client.of('putIndexTemplate')).toHaveLength(0);
    // Boot created four (the first alias existed); the second pass all five.
    expect(client.of('create')).toHaveLength(2 * SEARCH_ENTITY_TYPES.length - 1);
    for (const call of client.of('create')) {
      const body = call.params['body'] as Record<string, unknown>;
      expect(body).toHaveProperty('settings.analysis');
      expect(body).toHaveProperty('mappings.dynamic', 'strict');
    }
  });

  it('raises any other creation failure, and boot swallows it', async () => {
    const { service, client } = harness();
    client.on('existsAlias', { body: false });
    client.on('create', httpError(500));
    await expect(service.ensureIndexes()).rejects.toThrow('status 500');

    client.on('existsAlias', { body: false });
    client.on('create', httpError(500));
    await expect(service.onApplicationBootstrap()).resolves.toBeUndefined();

    const failing = harness({ configFails: true });
    await expect(failing.service.onApplicationBootstrap()).resolves.toBeUndefined();
    const throwsString = harness();
    Object.assign(throwsString.client.indices, {
      existsAlias: () => Promise.reject('not an error'),
    });
    await expect(throwsString.service.onApplicationBootstrap()).resolves.toBeUndefined();
  });

  it('names the alias and its building twin', () => {
    const { service } = harness();
    expect(service.aliasOf('group')).toBe('t_group');
    expect(service.buildingAliasOf('group')).toBe('t_group-building');
  });
});

describe('SearchIndexService — writes', () => {
  it('upserts into the alias alone when nothing is being built, stamping indexedAt', async () => {
    const { service, client } = harness();
    client.on('getAlias', httpError(404));
    await service.upsert('business', searchDocument({ id: 'doc-1' }));
    const [call] = client.of('index');
    expect(call?.params).toMatchObject({ index: 't_business', id: 'doc-1', refresh: false });
    const body = (call?.params['body'] ?? {}) as { indexedAt?: unknown };
    expect(typeof body.indexedAt).toBe('string');
  });

  it('dual-writes during a rebuild and caches the answer', async () => {
    const { service, client } = harness();
    client.on('getAlias', { body: { 't_business-2026': {}, 't_business-2025': {} } });
    await service.upsert('business', searchDocument({ id: 'doc-1' }));
    await service.upsert('business', searchDocument({ id: 'doc-2' }));
    expect(client.of('index').map((call) => call.params['index'])).toEqual([
      't_business',
      't_business-2025',
      't_business',
      't_business-2025',
    ]);
    // Asked once; the second write read the cache.
    expect(client.of('getAlias').map((call) => call.params)).toEqual([
      { index: 't_business*', name: 't_business-building' },
    ]);
  });

  it('writes to the live index alone when the build target cannot be resolved', async () => {
    const { service, client } = harness();
    client.on('getAlias', httpError(503));
    await service.remove('product', 'doc-1');
    expect(client.of('delete').map((call) => call.params['index'])).toEqual(['t_product']);

    const other = harness();
    Object.assign(other.client.indices, { getAlias: () => Promise.reject('plain') });
    await other.service.remove('product', 'doc-1');
    expect(other.client.of('delete')).toHaveLength(1);
  });

  it('treats a missing document as removed, and raises anything else', async () => {
    const { service, client } = harness();
    client.on('getAlias', httpError(404));
    client.on('delete', httpError(404), httpError(500));
    await expect(service.remove('group', 'gone')).resolves.toBeUndefined();
    await expect(service.remove('group', 'broken')).rejects.toThrow('status 500');
    // A thrown thing that is not an object has no status.
    Object.assign(client, { delete: () => Promise.reject('weird') });
    await expect(service.remove('group', 'x')).rejects.toBe('weird');
  });

  it('bulk-writes documents and deletions, reporting what landed', async () => {
    const { service, client } = harness({ embedded: 1 });
    expect(await service.bulk('event', [])).toEqual({ indexed: 0, deleted: 0, embedded: 0 });
    expect(client.calls).toHaveLength(0);

    client.on('bulk', { body: { errors: false } });
    const outcome = await service.bulk(
      'event',
      [searchDocument({ id: 'a' })],
      ['b'],
      'run-1',
      't_event-new',
    );
    expect(outcome).toEqual({ indexed: 1, deleted: 1, embedded: 1 });
    const body = client.of('bulk')[0]?.params['body'] as Record<string, unknown>[];
    expect(body[0]).toEqual({ index: { _index: 't_event-new', _id: 'a' } });
    expect(body[1]).toMatchObject({ id: 'a', indexRun: 'run-1' });
    expect(body[2]).toEqual({ delete: { _index: 't_event-new', _id: 'b' } });
  });

  it('bulk-writes to every live target when none is named, without a run stamp', async () => {
    const { service, client } = harness();
    client.on('getAlias', httpError(404));
    client.on('bulk', { body: { errors: false } });
    await service.bulk('event', [searchDocument({ id: 'a' })]);
    const body = client.of('bulk')[0]?.params['body'] as Record<string, unknown>[];
    expect(body[0]).toEqual({ index: { _index: 't_event', _id: 'a' } });
    expect(body[1]).not.toHaveProperty('indexRun');
  });

  it('throws the first rejected item’s reason', async () => {
    const { service, client } = harness();
    client.on('bulk', {
      body: {
        errors: true,
        items: [
          { index: { status: 201 } },
          { index: { error: { reason: 'strict mapping refused [extra]' } } },
        ],
      },
    });
    await expect(service.bulk('event', [searchDocument()], [], undefined, 'x')).rejects.toThrow(
      'Bulk write to x was rejected: strict mapping refused [extra]',
    );
  });

  it('sweeps stale documents and reads the deleted count', async () => {
    const { service, client } = harness();
    client.on('deleteByQuery', { body: { deleted: 7 } }, { body: {} });
    const before = new Date('2026-09-01T00:00:00.000Z');
    expect(await service.removeStaleBefore('business', 'run-1', before)).toBe(7);
    expect(await service.removeStaleBefore('business', 'run-1', before)).toBe(0);
    expect(client.of('deleteByQuery')[0]?.params).toMatchObject({
      index: 't_business',
      conflicts: 'proceed',
    });
  });
});

describe('SearchIndexService — reads', () => {
  it('maps hits, with a numeric or an object total and every field defaulted', async () => {
    const { service, client } = harness();
    client.on(
      'search',
      {
        body: {
          hits: {
            total: { value: 2 },
            hits: [
              {
                _id: 'a',
                _index: 't_business',
                _score: 1.5,
                sort: [1, 'a'],
                _source: { name: 'A' },
                highlight: { name: ['<em>A</em>'] },
              },
              { _id: 'b', _index: 't_group' },
            ],
          },
        },
      },
      { body: { hits: { total: 5 } } },
      { body: { hits: { total: {} } } },
    );
    const first = await service.search(['business', 'group'], { query: {} });
    expect(client.of('search')[0]?.params).toMatchObject({
      index: ['t_business', 't_group'],
      ignore_unavailable: true,
      allow_no_indices: true,
    });
    expect(first).toEqual({
      total: 2,
      hits: [
        {
          id: 'a',
          index: 't_business',
          score: 1.5,
          sort: [1, 'a'],
          source: { name: 'A' },
          highlight: { name: ['<em>A</em>'] },
        },
        { id: 'b', index: 't_group', score: null, sort: null, source: {}, highlight: {} },
      ],
    });
    expect(await service.search(['business'], {})).toEqual({ total: 5, hits: [] });
    expect((await service.search(['business'], {})).total).toBe(0);
  });

  it('answers only the aggregations of an aggregation query', async () => {
    const { service, client } = harness();
    client.on('search', { body: { aggregations: { top: { buckets: [] } } } });
    expect(await service.aggregate(['business'], { size: 0 })).toEqual({ top: { buckets: [] } });
  });

  it('refreshes an alias or a concrete index', async () => {
    const { service, client } = harness();
    await service.refresh('people');
    await service.refreshIndex('t_people-x');
    expect(client.of('refresh').map((call) => call.params['index'])).toEqual([
      't_people',
      't_people-x',
    ]);
  });
});

describe('SearchIndexService — the rebuild’s plumbing', () => {
  it('creates a build target claimed by the building alias, and forgets the cached answer', async () => {
    const { service, client } = harness();
    client.on('getAlias', httpError(404), { body: { 't_group-new': {} } });
    await service.upsert('group', searchDocument({ id: 'x' }));
    const name = await service.createBuildTarget('group');
    expect(name).toMatch(/^t_group-\d{4}-/u);
    expect(client.of('create')[0]?.params).toMatchObject({
      index: name,
      body: { aliases: { 't_group-building': {} } },
    });
    // The next write asks again and now dual-writes.
    await service.upsert('group', searchDocument({ id: 'y' }));
    expect(client.of('index').map((call) => call.params['index'])).toEqual([
      't_group',
      't_group',
      't_group-new',
    ]);
  });

  it('promotes a build target in one alias call and reports what it replaced', async () => {
    const { service, client } = harness();
    client.on('getAlias', { body: { 't_group-old': {}, 't_group-new': {} } });
    expect(await service.promoteBuildTarget('group', 't_group-new')).toEqual(['t_group-old']);
    expect(client.of('getAlias')[0]?.params).toEqual({ index: 't_group*', name: 't_group' });
    expect(client.of('updateAliases')[0]?.params).toEqual({
      body: {
        actions: [
          { remove: { index: 't_group-old', alias: 't_group' } },
          { add: { index: 't_group-new', alias: 't_group' } },
          { remove: { index: 't_group-new', alias: 't_group-building' } },
        ],
      },
    });
  });

  it('drops an index, treating a missing one as dropped', async () => {
    const { service, client } = harness();
    client.on('indices.delete', { body: {} }, httpError(404), httpError(500));
    await service.dropIndex('a');
    await service.abandonBuildTarget('group', 'b');
    await expect(service.dropIndex('c')).rejects.toThrow('status 500');
  });

  it('lists the indices behind an alias, oldest name first; none when it does not exist', async () => {
    const { service, client } = harness();
    client.on('getAlias', { body: { b: {}, a: {} } }, httpError(404), httpError(500));
    expect(await service.indicesBehind('event')).toEqual(['a', 'b']);
    expect(await service.indicesBehind('event', 't_event-building')).toEqual([]);
    await expect(service.indicesBehind('event')).rejects.toThrow('status 500');
    expect(client.of('getAlias').map((call) => call.params)).toEqual([
      { index: 't_event*', name: 't_event' },
      { index: 't_event*', name: 't_event-building' },
      { index: 't_event*', name: 't_event' },
    ]);
  });
});
