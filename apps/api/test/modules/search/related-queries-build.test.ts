/**
 * `RelatedQueriesBuilder.build` (P83e · `SRCH-4`): the nightly job's order —
 * the switch, the floor and scrubber, one search per phrase, and one
 * transaction that replaces the whole set (emptying it when there is nothing
 * to relate). The pure `rankPairs` arithmetic is `discovery.test.ts`'s.
 */

import { CONFIG_KEYS } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { RelatedQueriesBuilder } from '../../../src/modules/search/discovery/related-queries.builder.js';
import type { SearchIndexService } from '../../../src/modules/search/index/search-index.service.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';

const NOW = new Date('2026-09-26T03:00:00.000Z');

const defaultOf = (key: string): unknown => CONFIG_KEYS.find((entry) => entry.key === key)?.default;

function harness(options: {
  related?: Record<string, unknown>;
  phrases: string[];
  hits?: Record<string, string[] | Error | string>;
}) {
  const statements: { sql: string; params: readonly unknown[] }[] = [];
  const searched: { indexes: readonly string[]; body: Record<string, unknown> }[] = [];
  const manager = {
    query: async (sql: string, params: readonly unknown[] = []) => {
      statements.push({ sql, params });
      return [];
    },
  };
  const dataSource = {
    query: async () => options.phrases.map((query) => ({ query })),
    transaction: async <T>(work: (m: typeof manager) => Promise<T>) => work(manager),
  };
  const index = {
    search: async (indexes: readonly string[], body: Record<string, unknown>) => {
      searched.push({ indexes, body });
      const should = (body['query'] as { bool: { should: unknown[] } }).bool.should;
      const phrase = JSON.stringify(should);
      const entry = Object.entries(options.hits ?? {}).find(([key]) => phrase.includes(key));
      const answer = entry?.[1] ?? [];
      if (answer instanceof Error || typeof answer === 'string') throw answer;
      return { total: answer.length, hits: answer.map((id) => ({ id })) };
    },
  } as unknown as SearchIndexService;
  const config = {
    get: async (key: string) => {
      if (key === 'recommendation.related') {
        return { ...(defaultOf(key) as object), ...options.related };
      }
      if (key === 'search.suggestions') {
        return { ...(defaultOf(key) as object), minSearches: 1 };
      }
      return defaultOf(key);
    },
  } as unknown as ConfigStore;
  const builder = new RelatedQueriesBuilder(dataSource as never, index, config);
  return { builder, statements, searched };
}

describe('RelatedQueriesBuilder.build', () => {
  it('does nothing at all while switched off', async () => {
    const h = harness({ related: { enabled: false }, phrases: ['tea', 'chai'] });
    expect(await h.builder.build(NOW)).toEqual({ phrases: 0, pairs: 0, skipped: 'disabled' });
    expect(h.statements).toHaveLength(0);
  });

  it('empties the table when fewer than two phrases survive the scrubber', async () => {
    // A phone number is not publishable, so only one phrase is left.
    const h = harness({
      related: { enabled: true },
      phrases: ['tea', 'write to someone@example.com'],
    });
    expect(await h.builder.build(NOW)).toEqual({ phrases: 1, pairs: 0, skipped: 'no_phrases' });
    expect(h.statements.map((statement) => statement.sql)).toEqual([
      'DELETE FROM search_related_queries',
    ]);
    expect(h.searched).toHaveLength(0);
  });

  it('relates phrases whose results overlap and writes both directions in one insert', async () => {
    const h = harness({
      related: { enabled: true, minOverlap: 0.1, maxPerQuery: 5 },
      phrases: ['tea', 'chai', 'bikes'],
      hits: {
        tea: ['d1', 'd2', 'd3'],
        chai: ['d2', 'd3', 'd4'],
        bikes: new Error('shard failed'),
      },
    });
    const outcome = await h.builder.build(NOW);
    expect(outcome).toEqual({ phrases: 3, pairs: 2, skipped: null });
    expect(h.searched).toHaveLength(3);
    // Searchable documents only, ids only.
    expect(h.searched[0]?.body).toMatchObject({ _source: false, track_total_hits: false });
    const insert = h.statements[1];
    expect(insert?.sql).toContain('($1, $2, $3, $4, $5), ($6, $7, $8, $9, $10)');
    expect(insert?.params).toHaveLength(10);
    expect(insert?.params.slice(0, 2)).toEqual(['tea', 'chai']);
    expect(insert?.params[3]).toBe(1);
    expect(insert?.params[4]).toBe(NOW);
  });

  it('writes nothing new when no pair clears the overlap floor', async () => {
    const h = harness({
      related: { enabled: true, minOverlap: 0.9 },
      phrases: ['tea', 'bikes'],
      hits: { tea: ['d1'], bikes: ['d9'] },
    });
    expect((await h.builder.build(NOW)).pairs).toBe(0);
    expect(h.statements).toHaveLength(1);
  });

  it('survives a search that throws something other than an Error', async () => {
    const h = harness({
      related: { enabled: true },
      phrases: ['tea', 'chai'],
      hits: { tea: 'plain', chai: ['d1'] },
    });
    expect((await h.builder.build(NOW)).pairs).toBe(0);
  });
});
