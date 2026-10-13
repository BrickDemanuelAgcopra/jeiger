/**
 * TASK-108j · `db:migrate:search` against real stores, with work waiting in
 * the indexer's queue.
 *
 * The staging pre-run of v0.6.0-rc.4 booted `IndexerModule` for this step and
 * its processor took a due `search.related-queries` job, dead-lettering it as
 * the context closed. This boots the graph the script boots now —
 * `EnsureIndexesModule`, the way `ensure-indexes.ts` does, through
 * `NestFactory.createApplicationContext` with every bootstrap hook running —
 * over a Redis holding exactly such a job, and asserts two things: the five
 * templates are put, and the queue is as it was found (the job still waiting,
 * never attempted, and no schedule registered beside it).
 *
 * Mutation-checked by booting `IndexerModule` here instead: the job is taken.
 */

import { NestFactory } from '@nestjs/core';
import { SEARCH_ENTITY_TYPES } from '@jeiger/contracts';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { OpenSearchService } from '../../src/infra/opensearch/opensearch.service.js';
import { QUEUE_KEY_PREFIX } from '../../src/infra/queue/queue.constants.js';
import { SearchIndexService } from '../../src/modules/search/index/search-index.service.js';
import { EnsureIndexesModule } from '../../src/modules/search/scripts/ensure-indexes.module.js';
import { INDEXER_JOBS } from '../../src/modules/search/search.constants.js';
import { applyFullSchema } from './support/full-schema.js';

/** Long enough for a BullMQ worker that had started to have taken the job. */
const WORKER_GRACE_MS = 2_000;

describe('db:migrate:search over a queue with work in it (TASK-108j)', () => {
  let connection: Redis;
  let queue: Queue;

  beforeAll(async () => {
    await applyFullSchema();
    connection = new Redis(process.env['REDIS_URL'] ?? '', { maxRetriesPerRequest: null });
    queue = new Queue('indexer', { connection, prefix: QUEUE_KEY_PREFIX });
    await queue.obliterate({ force: true });
  }, 120_000);

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await queue.close();
    connection.disconnect();
  });

  it('puts all five templates and leaves a due indexer job untouched', async () => {
    const due = await queue.add(INDEXER_JOBS.relatedQueries, {}, { jobId: 'task-108j-due' });
    expect(await due.getState()).toBe('waiting');

    const context = await NestFactory.createApplicationContext(EnsureIndexesModule, {
      logger: false,
    });
    let prepared: readonly string[];
    let templates: number[];
    try {
      prepared = await context.get(SearchIndexService).ensureIndexes();
      const opensearch = context.get(OpenSearchService);
      templates = await Promise.all(
        SEARCH_ENTITY_TYPES.map(
          async (type) =>
            (
              await opensearch.client.indices.getIndexTemplate({
                name: opensearch.templateNameOf(type),
              })
            ).statusCode ?? 0,
        ),
      );
      await new Promise((settle) => {
        setTimeout(settle, WORKER_GRACE_MS);
      });
    } finally {
      await context.close();
    }

    expect(prepared).toHaveLength(SEARCH_ENTITY_TYPES.length);
    expect(templates).toEqual(SEARCH_ENTITY_TYPES.map(() => 200));

    const after = await queue.getJob('task-108j-due');
    expect(await after?.getState()).toBe('waiting');
    expect(after?.attemptsMade).toBe(0);
    expect(await queue.getJobCounts('waiting', 'active', 'completed', 'failed', 'delayed')).toEqual(
      { waiting: 1, active: 0, completed: 0, failed: 0, delayed: 0 },
    );
    expect(await queue.getJobSchedulers()).toEqual([]);
  }, 120_000);
});
