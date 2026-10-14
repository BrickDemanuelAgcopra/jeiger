/**
 * TASK-108o · `search:reindex` boots `IndexerModule` in script mode and takes
 * none of the indexer's queue or stream work (PRD §12 q1215).
 *
 * The script itself is imported, so its top-level code runs here exactly as
 * `node dist/modules/search/scripts/reindex.js` would run it — its first import
 * turning script mode on, `IndexerModule`, a full `reindexAll()` over every
 * index, and `context.close()`. Nothing in this file imports `QueueModule`
 * before it, which `QueueService` would refuse at construction.
 *
 * A due `indexer` job is put on the queue first. Without script mode the
 * script's `IndexerProcessor` worker takes it while the rebuild runs (mutation
 * check: drop the script's `enter-script-mode.js` import and this fails).
 */
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { SEARCH_ENTITY_TYPES } from '@jeiger/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { QUEUE_KEY_PREFIX } from '../../src/infra/queue/queue.constants.js';
import { INDEXER_JOBS } from '../../src/modules/search/search.constants.js';
import { consumerGroups, destroyConsumerGroups } from './support/consumer-groups.js';
import { applyFullSchema } from './support/full-schema.js';

const JOB_ID = 'task-108o-due';

describe('search:reindex over a queue with work in it (TASK-108o)', () => {
  let connection: Redis;
  let queue: Queue;

  beforeAll(async () => {
    await applyFullSchema();
    connection = new Redis(process.env['REDIS_URL'] ?? '', { maxRetriesPerRequest: null });
    queue = new Queue('indexer', { connection, prefix: QUEUE_KEY_PREFIX });
    await queue.obliterate({ force: true });
    await Promise.all(
      (await queue.getJobSchedulers()).map(async (scheduler) =>
        queue.removeJobScheduler(scheduler.key),
      ),
    );
  }, 120_000);

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await queue.close();
    connection.disconnect();
  });

  it('rebuilds every index and leaves the due job, the schedules and the groups alone', async () => {
    const due = await queue.add(INDEXER_JOBS.relatedQueries, {}, { jobId: JOB_ID });
    expect(await due.getState()).toBe('waiting');
    await destroyConsumerGroups(connection);

    // The script reads its index names from argv; none means all of them.
    const argv = process.argv;
    process.argv = [argv[0] ?? 'node', 'reindex.js'];
    const exitCodeBefore = process.exitCode;
    const log = vi.spyOn(console, 'log');
    let lines: string[] = [];
    try {
      await import('../../src/modules/search/scripts/reindex.js');
    } finally {
      process.argv = argv;
      lines = log.mock.calls.map((call) => String(call[0]));
      log.mockRestore();
    }
    const exitCode = process.exitCode;
    process.exitCode = exitCodeBefore;

    // One outcome line per index — the rebuild ran, over every one of them.
    for (const index of SEARCH_ENTITY_TYPES) {
      expect(
        lines.some((line) => line.startsWith(`search:reindex: ${index} `)),
        index,
      ).toBe(true);
    }
    expect(exitCode, 'search:reindex reported a failure').not.toBe(1);
    const after = await queue.getJob(JOB_ID);
    expect(await after?.getState()).toBe('waiting');
    expect(after?.attemptsMade).toBe(0);
    expect(await queue.getJobCounts('waiting', 'active', 'completed', 'failed', 'delayed')).toEqual(
      { waiting: 1, active: 0, completed: 0, failed: 0, delayed: 0 },
    );
    expect(await queue.getJobSchedulers()).toEqual([]);
    expect(await consumerGroups(connection)).toEqual([]);
  }, 300_000);
});
