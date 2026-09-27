/**
 * `QueryEmbeddingService` (P83b · `SRCH-2`; ADR-092): every way of not having a
 * vector is `null`, a cached vector is reused, and a wrong-width answer is no
 * answer.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SearchHybrid, SearchVector } from '@jeiger/contracts';

import { QueryEmbeddingService } from '../../../src/modules/search/query/query-embedding.service.js';
import type { AiEmbedResult, AiEnginePort } from '../../../src/modules/ai/ai.port.js';
import type { RedisKeyValue } from '../../../src/infra/redis/redis.types.js';
import { QUERY_EMBEDDING_TTL_SECONDS } from '../../../src/modules/search/search.constants.js';

const HYBRID: SearchHybrid = {
  enabled: true,
  normalization: 'min_max',
  combination: 'arithmetic_mean',
  weights: { keyword: 0.5, semantic: 0.5 },
  knnK: 50,
  paginationDepth: 100,
  minQueryLength: 3,
};
const VECTOR: SearchVector = { enabled: true, dimension: 3 };

class FakeCache implements RedisKeyValue {
  readonly values = new Map<string, string>();
  readonly sets: { key: string; seconds: number }[] = [];
  failGet = false;
  failSet = false;

  async get(key: string): Promise<string | null> {
    if (this.failGet) throw new Error('redis down');
    return this.values.get(key) ?? null;
  }

  async set(key: string, value: string, _token: 'EX', seconds: number): Promise<'OK' | null> {
    if (this.failSet) throw new Error('redis down');
    this.values.set(key, value);
    this.sets.push({ key, seconds });
    return 'OK';
  }

  async del(key: string): Promise<number> {
    return this.values.delete(key) ? 1 : 0;
  }
}

function engine(embed: AiEnginePort['embed']): AiEnginePort {
  return { embed } as Partial<AiEnginePort> as AiEnginePort;
}

function answer(vectors: (readonly number[])[]): AiEmbedResult {
  return {
    vectors,
    model: 'm',
    provider: 'p',
    usage: { inputTokens: 1, outputTokens: 0 },
    costMicros: 0,
    currency: 'USD',
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('QueryEmbeddingService.vectorFor', () => {
  it('embeds a phrase once and serves the next spelling of it from the cache', async () => {
    const cache = new FakeCache();
    const embed = vi.fn(async () => answer([[0.1, 0.2, 0.3]]));
    const service = new QueryEmbeddingService(cache, engine(embed));

    expect(await service.vectorFor('Coffee Near Me', HYBRID, VECTOR)).toEqual([0.1, 0.2, 0.3]);
    expect(cache.sets).toHaveLength(1);
    expect(cache.sets[0]?.seconds).toBe(QUERY_EMBEDDING_TTL_SECONDS);
    // The key is hashed, never the phrase itself.
    expect(cache.sets[0]?.key).not.toContain('coffee');

    expect(await service.vectorFor('coffee near me', HYBRID, VECTOR)).toEqual([0.1, 0.2, 0.3]);
    expect(embed).toHaveBeenCalledTimes(1);
    expect(embed).toHaveBeenCalledWith(['coffee near me'], null, {}, 3);
  });

  it('never embeds a phrase shorter than the configured minimum', async () => {
    const embed = vi.fn(async () => answer([[1, 2, 3]]));
    const service = new QueryEmbeddingService(new FakeCache(), engine(embed));
    expect(await service.vectorFor('ab', HYBRID, VECTOR)).toBeNull();
    expect(embed).not.toHaveBeenCalled();
  });

  it('answers null when the vector field is off or has no dimension', async () => {
    const embed = vi.fn(async () => answer([[1, 2, 3]]));
    const service = new QueryEmbeddingService(new FakeCache(), engine(embed));
    expect(await service.vectorFor('coffee', HYBRID, { enabled: false, dimension: 3 })).toBeNull();
    expect(
      await service.vectorFor('coffee', HYBRID, { enabled: true, dimension: null }),
    ).toBeNull();
    expect(embed).not.toHaveBeenCalled();
  });

  it('answers null with no AI engine installed', async () => {
    const service = new QueryEmbeddingService(new FakeCache());
    expect(await service.vectorFor('coffee', HYBRID, VECTOR)).toBeNull();
  });

  it('treats an engine error, an empty answer and a wrong width as no vector', async () => {
    const cache = new FakeCache();
    const failing = new QueryEmbeddingService(
      cache,
      engine(async () => {
        throw new Error('vendor refused');
      }),
    );
    expect(await failing.vectorFor('coffee', HYBRID, VECTOR)).toBeNull();

    const failingString = new QueryEmbeddingService(
      cache,
      engine(() => Promise.reject(new Error(String('nope')))),
    );
    expect(await failingString.vectorFor('coffee', HYBRID, VECTOR)).toBeNull();

    const nonError = new QueryEmbeddingService(
      cache,
      engine(() => Promise.reject(new Error('x')).catch(() => Promise.reject('plain string'))),
    );
    expect(await nonError.vectorFor('coffee', HYBRID, VECTOR)).toBeNull();

    const empty = new QueryEmbeddingService(
      cache,
      engine(async () => answer([])),
    );
    expect(await empty.vectorFor('coffee', HYBRID, VECTOR)).toBeNull();

    const wide = new QueryEmbeddingService(
      cache,
      engine(async () => answer([[1, 2]])),
    );
    expect(await wide.vectorFor('coffee', HYBRID, VECTOR)).toBeNull();
    expect(cache.sets).toHaveLength(0);
  });

  it('gives up on a vendor slower than its own bound', async () => {
    vi.useFakeTimers();
    const service = new QueryEmbeddingService(
      new FakeCache(),
      engine(() => new Promise(() => undefined)),
    );
    const pending = service.vectorFor('coffee', HYBRID, VECTOR);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await pending).toBeNull();
  });

  it('ignores a cached entry that is not a vector of the right width', async () => {
    const embed = vi.fn(async () => answer([[4, 5, 6]]));
    const cache = new FakeCache();
    const service = new QueryEmbeddingService(cache, engine(embed));
    // Prime the key, then corrupt each shape in turn.
    await service.vectorFor('coffee', HYBRID, VECTOR);
    const key = cache.sets[0]?.key ?? '';
    for (const raw of ['{"a":1}', '[1,2]', '[1,"x",3]', 'not json']) {
      cache.values.set(key, raw);
      // oxlint-disable-next-line no-await-in-loop -- one corrupt entry per step
      expect(await service.vectorFor('coffee', HYBRID, VECTOR)).toEqual([4, 5, 6]);
    }
    expect(embed).toHaveBeenCalledTimes(5);
  });

  it('costs an embedding, never a search, when the cache is unreachable', async () => {
    const cache = new FakeCache();
    cache.failGet = true;
    cache.failSet = true;
    const service = new QueryEmbeddingService(
      cache,
      engine(async () => answer([[1, 2, 3]])),
    );
    expect(await service.vectorFor('coffee', HYBRID, VECTOR)).toEqual([1, 2, 3]);
  });
});
