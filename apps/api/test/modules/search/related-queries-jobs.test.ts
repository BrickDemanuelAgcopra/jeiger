/**
 * TASK-108z · the "People also search for" build runs in `api-worker`, and the
 * indexer neither runs nor schedules it.
 *
 * Prod and staging, 2026-10-17: the indexer dead-lettered every build with
 * `permission denied for table search_related_queries`, because its PostgreSQL
 * role is SELECT-only and the build replaces the table. The prod operator's
 * ruling moved the job to the deployable whose role writes; the role test is in
 * `search-related-queries.integration.test.ts`. This file holds the wiring:
 *
 *  - each root's graph (`compile()`, as `composition-roots.test.ts` does: no
 *    store, no bootstrap hook);
 *  - the processor and the schedule on `search-discovery`;
 *  - the indexer removing its retired schedule, idempotently, at boot.
 */

import { getQueueToken } from '@nestjs/bullmq';
import { type Type } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { UnrecoverableError } from 'bullmq';
import { afterEach, describe, expect, it } from 'vitest';

import { ApiWorkerModule } from '../../../src/api-worker.module.js';
import { IndexerModule } from '../../../src/indexer.module.js';
import { RelatedQueriesBuilder } from '../../../src/modules/search/discovery/related-queries.builder.js';
import {
  RELATED_QUERIES_JOB_SCHEDULER_ID,
  SearchDiscoveryProcessor,
  SearchDiscoveryScheduler,
} from '../../../src/modules/search/discovery/related-queries.jobs.js';
import { IndexerProcessor } from '../../../src/modules/search/reindex/indexer.processor.js';
import {
  IndexerScheduler,
  OPEN_WINDOW_REFRESH_SCHEDULER_ID,
  RELATED_QUERIES_SCHEDULER_ID,
} from '../../../src/modules/search/reindex/indexer.scheduler.js';
import {
  INDEXER_JOBS,
  RELATED_QUERIES_CRON,
  SEARCH_DISCOVERY_JOBS,
  SEARCH_DISCOVERY_QUEUE,
} from '../../../src/modules/search/search.constants.js';
import { FakeQueues } from '../notification/support/fakes.js';

let compiled: TestingModule | undefined;

afterEach(async () => {
  await compiled?.close();
  compiled = undefined;
});

function resolves(moduleRef: TestingModule, token: unknown): boolean {
  try {
    moduleRef.get(token as Type, { strict: false });
    return true;
  } catch {
    return false;
  }
}

describe('which root runs the related-query build', () => {
  it('api-worker registers the processor, its queue, its schedule and the builder', async () => {
    compiled = await Test.createTestingModule({ imports: [ApiWorkerModule] }).compile();
    expect(resolves(compiled, SearchDiscoveryProcessor)).toBe(true);
    expect(resolves(compiled, SearchDiscoveryScheduler)).toBe(true);
    expect(resolves(compiled, RelatedQueriesBuilder)).toBe(true);
    expect(resolves(compiled, getQueueToken(SEARCH_DISCOVERY_QUEUE))).toBe(true);
  }, 120_000);

  it('the indexer registers none of it, and still drains its own queue', async () => {
    compiled = await Test.createTestingModule({ imports: [IndexerModule] }).compile();
    expect(resolves(compiled, SearchDiscoveryProcessor)).toBe(false);
    expect(resolves(compiled, SearchDiscoveryScheduler)).toBe(false);
    expect(resolves(compiled, RelatedQueriesBuilder)).toBe(false);
    expect(resolves(compiled, getQueueToken(SEARCH_DISCOVERY_QUEUE))).toBe(false);
    // The probe can find a worker: the indexer's own is there.
    expect(resolves(compiled, IndexerProcessor)).toBe(true);
    expect(resolves(compiled, getQueueToken('indexer'))).toBe(true);
  }, 120_000);
});

/** `QueueService.queueFor` over a fake that records scheduler calls per queue. */
function schedulerQueues(fail: { upsert?: boolean; remove?: boolean } = {}) {
  const calls: string[] = [];
  return {
    calls,
    queues: {
      queueFor: (name: string) => ({
        upsertJobScheduler: async (
          id: string,
          repeat: { pattern: string; tz: string },
          template: { name: string },
        ) => {
          if (fail.upsert) throw new Error('redis away');
          calls.push(`${name} upsert ${id} ${repeat.pattern} ${repeat.tz} ${template.name}`);
        },
        removeJobScheduler: async (id: string) => {
          if (fail.remove) throw new Error('redis away');
          calls.push(`${name} remove ${id}`);
          // `true` the first time, `false` once it is gone (BullMQ's contract).
          return calls.filter((call) => call === `${name} remove ${id}`).length === 1;
        },
      }),
    },
  };
}

const job = (name: string) =>
  ({ name, data: {}, attemptsMade: 0, opts: { attempts: 3 }, id: 'j-1' }) as never;

describe('SearchDiscoveryProcessor', () => {
  it('runs the build for its job and dead-letters any other name at once', async () => {
    const queues = new FakeQueues();
    const processor = new SearchDiscoveryProcessor(
      queues as never,
      {
        build: async () => ({ phrases: 3, pairs: 2, skipped: null }),
      } as unknown as RelatedQueriesBuilder,
    );

    expect(await processor.process(job(SEARCH_DISCOVERY_JOBS.relatedQueries))).toEqual({
      phrases: 3,
      pairs: 2,
      skipped: null,
    });
    await expect(processor.process(job('search.reindex'))).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
    expect(queues.deadLettered).toHaveLength(1);
  });
});

describe('SearchDiscoveryScheduler', () => {
  it('upserts the nightly build on search-discovery', async () => {
    const { calls, queues } = schedulerQueues();
    await new SearchDiscoveryScheduler(queues as never).onApplicationBootstrap();
    expect(calls).toEqual([
      `search-discovery upsert ${RELATED_QUERIES_JOB_SCHEDULER_ID} ${RELATED_QUERIES_CRON} UTC search.related-queries`,
    ]);
  });

  it('never stops boot when Redis refuses', async () => {
    const { queues } = schedulerQueues({ upsert: true });
    await expect(
      new SearchDiscoveryScheduler(queues as never).onApplicationBootstrap(),
    ).resolves.toBeUndefined();
  });
});

describe('IndexerScheduler', () => {
  it('registers the hours refresh, removes the retired build schedule, and schedules no build', async () => {
    const { calls, queues } = schedulerQueues();
    const scheduler = new IndexerScheduler(queues as never);
    await scheduler.onApplicationBootstrap();
    // A second boot: the removal is idempotent.
    await scheduler.onApplicationBootstrap();

    expect(calls).toEqual([
      `indexer upsert ${OPEN_WINDOW_REFRESH_SCHEDULER_ID} 17 3 * * * UTC ${INDEXER_JOBS.refreshOpenWindows}`,
      `indexer remove ${RELATED_QUERIES_SCHEDULER_ID}`,
      `indexer upsert ${OPEN_WINDOW_REFRESH_SCHEDULER_ID} 17 3 * * * UTC ${INDEXER_JOBS.refreshOpenWindows}`,
      `indexer remove ${RELATED_QUERIES_SCHEDULER_ID}`,
    ]);
    expect(calls.join('\n')).not.toContain(`upsert ${RELATED_QUERIES_SCHEDULER_ID}`);
    expect(RELATED_QUERIES_SCHEDULER_ID).toBe('search-related-queries:v1');
  });

  it('a failed removal neither stops boot nor the refresh registration', async () => {
    const { calls, queues } = schedulerQueues({ remove: true });
    await expect(
      new IndexerScheduler(queues as never).onApplicationBootstrap(),
    ).resolves.toBeUndefined();
    expect(calls).toEqual([
      `indexer upsert ${OPEN_WINDOW_REFRESH_SCHEDULER_ID} 17 3 * * * UTC ${INDEXER_JOBS.refreshOpenWindows}`,
    ]);
  });
});
