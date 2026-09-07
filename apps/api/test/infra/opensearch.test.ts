/**
 * Index naming and the index-template runner (ADR-004).
 *
 * The prefix is what lets a laptop, CI and staging share a cluster without one
 * reindex wiping another's data, so the tests are mostly about the prefix being
 * inescapable.
 */

import { describe, expect, it, vi } from 'vitest';

import {
  allIndexNames,
  indexName,
  indexPattern,
  indexTemplateName,
  SEARCH_INDEXES,
} from '../../src/infra/opensearch/index-names.js';
import {
  IndexTemplateRunner,
  INDEX_TEMPLATES,
  type IndexTemplateClient,
  type IndexTemplateDefinition,
} from '../../src/infra/opensearch/index-template.runner.js';
import { OpenSearchHealthIndicator } from '../../src/infra/opensearch/opensearch.health.js';
import type { OpenSearchService } from '../../src/infra/opensearch/opensearch.service.js';
import { healthIndicatorService } from './support/health.js';

describe('index names', () => {
  it('covers exactly the five ADR-004 indexes', () => {
    expect([...SEARCH_INDEXES]).toEqual(['business', 'product', 'group', 'event', 'people']);
  });

  it('prefixes and suffixes every name', () => {
    expect(indexName('jeiger_local', 'business')).toBe('jeiger_local_business_index');
  });

  it('derives the template name and the pattern from the same prefix', () => {
    expect(indexTemplateName('jeiger_local', 'people')).toBe('jeiger_local_people_template');
    // Trailing `*`, because the reindex strategy writes to dated concrete
    // indexes and moves an alias.
    expect(indexPattern('jeiger_local', 'people')).toBe('jeiger_local_people_index*');
  });

  it('lists every index this deployment owns', () => {
    const names = allIndexNames('t');

    expect(names).toHaveLength(SEARCH_INDEXES.length);
    expect(new Set(names).size).toBe(names.length);
    expect(names.every((name) => name.startsWith('t_'))).toBe(true);
  });
});

function fakeClient(): { client: IndexTemplateClient; put: ReturnType<typeof vi.fn> } {
  const put = vi.fn().mockResolvedValue({});
  return { client: { indices: { putIndexTemplate: put } }, put };
}

/** The indicator only ever calls `client.cluster.health`, so that is the whole fake. */
function serviceWith(health: () => Promise<{ body: { status: string } }>): OpenSearchService {
  return { client: { cluster: { health } } } as unknown as OpenSearchService;
}

describe('IndexTemplateRunner', () => {
  it('writes nothing while the registry is empty', async () => {
    // Mappings are a search design decision and belong to P21; inventing one
    // here would fix an embedding dimension before the model exists.
    const { client, put } = fakeClient();

    await expect(new IndexTemplateRunner(client, 'jeiger_local').run()).resolves.toEqual([]);
    expect(put).not.toHaveBeenCalled();
    expect(INDEX_TEMPLATES).toEqual([]);
  });

  it('writes each definition under its prefixed name and pattern', async () => {
    const { client, put } = fakeClient();
    const definitions: IndexTemplateDefinition[] = [
      { index: 'product', priority: 100, template: { settings: { number_of_shards: 1 } } },
    ];

    await expect(new IndexTemplateRunner(client, 'jeiger_test').run(definitions)).resolves.toEqual([
      'jeiger_test_product_template',
    ]);
    expect(put).toHaveBeenCalledWith({
      name: 'jeiger_test_product_template',
      body: {
        index_patterns: ['jeiger_test_product_index*'],
        priority: 100,
        template: { settings: { number_of_shards: 1 } },
      },
    });
  });

  it('is safe to run on every boot', async () => {
    const { client, put } = fakeClient();
    const definitions: IndexTemplateDefinition[] = [
      { index: 'event', priority: 10, template: { mappings: { dynamic: 'strict' } } },
    ];
    const runner = new IndexTemplateRunner(client, 'p');

    await runner.run(definitions);
    await runner.run(definitions);

    // `putIndexTemplate` is idempotent, so the second call sends the same body
    // rather than the runner having to track what it already wrote.
    expect(put).toHaveBeenCalledTimes(2);
    expect(put.mock.calls[0]).toEqual(put.mock.calls[1]);
  });
});

describe('OpenSearchHealthIndicator', () => {
  it.each(['green', 'yellow'])('is up when the cluster is %s', async (status) => {
    // Yellow — unreplicated but serving — is the steady state of a single-node
    // local and CI cluster, so treating it as down would make the probe useless
    // exactly where it is used most.
    const indicator = new OpenSearchHealthIndicator(
      serviceWith(() => Promise.resolve({ body: { status } })),
      healthIndicatorService(),
    );

    await expect(indicator.check()).resolves.toEqual({
      opensearch: expect.objectContaining({ status: 'up', clusterStatus: status }),
    });
  });

  it('is down when the cluster is red', async () => {
    const indicator = new OpenSearchHealthIndicator(
      serviceWith(() => Promise.resolve({ body: { status: 'red' } })),
      healthIndicatorService(),
    );

    await expect(indicator.check()).resolves.toEqual({
      opensearch: expect.objectContaining({ status: 'down' }),
    });
  });

  it('is down when the cluster is unreachable', async () => {
    const indicator = new OpenSearchHealthIndicator(
      serviceWith(() => Promise.reject(new Error('ECONNREFUSED'))),
      healthIndicatorService(),
    );

    await expect(indicator.check()).resolves.toEqual({
      opensearch: expect.objectContaining({ status: 'down' }),
    });
  });
});
