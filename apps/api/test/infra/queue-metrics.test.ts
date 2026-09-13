/**
 * The BullMQ exporter (PDD §17 Queues).
 *
 * Three properties, none of which is "the gauge reported a number":
 *
 *  · **an unreachable queue produces a gap, not a zero.** Zero is a claim — "no
 *    work is waiting" — and a Redis that will not answer is not evidence of an
 *    empty queue. A dashboard drawing a flat zero through an outage is worse
 *    than one drawing nothing, because somebody believes it.
 *  · **an intended delay is not a backlog.** `billing`'s normal state is full of
 *    jobs due on Thursday (`queue.constants.ts` says so), so an age that counted
 *    scheduled waiting would page somebody nightly and the alert would be turned
 *    off within a week.
 *  · **the callback is removed on shutdown.** It closes over a `QueueService`
 *    whose connection goes away, and a stale callback fires on the next
 *    collection — in this test suite, inside an unrelated file.
 *
 * `test/integration/queue.integration.test.ts` covers the one claim a fake
 * cannot: that the job the exporter reads is really the next one out of a real
 * Redis list.
 */

import { describe, expect, it, vi } from 'vitest';

import { QueueMetrics } from '../../src/infra/queue/queue-metrics.js';
import { deadLetterQueueName, QUEUE_NAMES } from '../../src/infra/queue/queue.constants.js';
import type { QueueService } from '../../src/infra/queue/queue.service.js';
import { METRICS } from '../../src/telemetry/metrics.constants.js';
import { FakeMeter } from '../support/fake-meter.js';

interface FakeJob {
  timestamp: number;
  delay: number;
  processedOn?: number;
}

interface QueueState {
  readonly counts?: Partial<Record<string, number>>;
  readonly head?: FakeJob;
  readonly deadLetter?: number;
  /** Make every call on this queue throw, standing in for an unreachable Redis. */
  readonly failing?: boolean;
}

/**
 * A `QueueService` that answers from a map. Anything not named behaves as an
 * empty queue, which is what all twenty-odd of them are in most of these tests.
 */
function fakeQueues(states: Readonly<Record<string, QueueState>> = {}): QueueService {
  const queueFor = (name: string): unknown => {
    const isDead = name.endsWith('.dead-letter');
    const base = isDead ? name.slice(0, -'.dead-letter'.length) : name;
    const state = states[base] ?? {};

    const refuse = async (): Promise<never> => {
      throw new Error(`redis is unreachable (${name})`);
    };
    if (state.failing === true) return { getJobCounts: refuse, getJobs: refuse };

    return {
      getJobCounts: async (...types: string[]) =>
        Object.fromEntries(
          types.map((type) => [
            type,
            isDead
              ? type === 'waiting'
                ? (state.deadLetter ?? 0)
                : 0
              : (state.counts?.[type] ?? 0),
          ]),
        ),
      getJobs: async () => (isDead || state.head === undefined ? [] : [state.head]),
    };
  };

  return { queueFor } as unknown as QueueService;
}

function build(states?: Readonly<Record<string, QueueState>>): {
  metrics: QueueMetrics;
  meter: FakeMeter;
} {
  const meter = new FakeMeter();
  return { metrics: new QueueMetrics(fakeQueues(states), meter as never), meter };
}

describe('QueueMetrics.collect', () => {
  it('reports every queue in QUEUE_NAMES', async () => {
    const { metrics } = build();

    const snapshots = await metrics.collect();

    expect(snapshots.map((snapshot) => snapshot.queue)).toEqual([...QUEUE_NAMES]);
  });

  it('reports the counts BullMQ gives it, and the dead-letter queue separately', async () => {
    const { metrics } = build({
      settlement: {
        counts: { waiting: 3, active: 1, delayed: 7, failed: 2 },
        deadLetter: 4,
      },
    });

    const settlement = (await metrics.collect()).find((s) => s.queue === 'settlement');

    expect(settlement).toMatchObject({
      waiting: 3,
      active: 1,
      delayed: 7,
      failed: 2,
      deadLetter: 4,
    });
  });

  it('reports zero age when nothing is waiting', async () => {
    const { metrics } = build();

    expect((await metrics.collect())[0]?.oldestWaitingAgeSeconds).toBe(0);
  });

  it('measures age from when the job was created', async () => {
    vi.useFakeTimers();
    try {
      const now = Date.UTC(2026, 8, 12, 12, 0, 0);
      vi.setSystemTime(now);
      const { metrics } = build({
        reminder: { head: { timestamp: now - 90_000, delay: 0 } },
      });

      const reminder = (await metrics.collect()).find((s) => s.queue === 'reminder');

      expect(reminder?.oldestWaitingAgeSeconds).toBe(90);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not count an intended delay as waiting', async () => {
    // `billing`'s dunning retries are delayed by days on purpose. Counting that
    // as backlog is how a queue-age alert gets silenced permanently.
    vi.useFakeTimers();
    try {
      const now = Date.UTC(2026, 8, 12, 12, 0, 0);
      vi.setSystemTime(now);
      const threeDays = 3 * 24 * 60 * 60 * 1000;
      const { metrics } = build({
        billing: { head: { timestamp: now - threeDays, delay: threeDays } },
      });

      const billing = (await metrics.collect()).find((s) => s.queue === 'billing');

      expect(billing?.oldestWaitingAgeSeconds).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('measures a retried job from its last attempt, not its creation', async () => {
    vi.useFakeTimers();
    try {
      const now = Date.UTC(2026, 8, 12, 12, 0, 0);
      vi.setSystemTime(now);
      const { metrics } = build({
        media: { head: { timestamp: now - 3_600_000, delay: 0, processedOn: now - 30_000 } },
      });

      const media = (await metrics.collect()).find((s) => s.queue === 'media');

      expect(media?.oldestWaitingAgeSeconds).toBe(30);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never reports a negative age for a job scheduled in the future', async () => {
    vi.useFakeTimers();
    try {
      const now = Date.UTC(2026, 8, 12, 12, 0, 0);
      vi.setSystemTime(now);
      const { metrics } = build({
        reminder: { head: { timestamp: now, delay: 600_000 } },
      });

      expect(
        (await metrics.collect()).find((s) => s.queue === 'reminder')?.oldestWaitingAgeSeconds,
      ).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('omits a queue it cannot read rather than reporting it empty', async () => {
    const { metrics } = build({ indexer: { failing: true } });

    const queues = (await metrics.collect()).map((snapshot) => snapshot.queue);

    expect(queues).not.toContain('indexer');
    expect(queues).toHaveLength(QUEUE_NAMES.length - 1);
  });
});

describe('QueueMetrics as an observable instrument', () => {
  it('registers one batch callback for all six gauges', () => {
    const { metrics, meter } = build();

    metrics.onModuleInit();

    expect(meter.observables).toEqual([
      METRICS.queueWaiting.name,
      METRICS.queueActive.name,
      METRICS.queueDelayed.name,
      METRICS.queueFailed.name,
      METRICS.queueDeadLetter.name,
      METRICS.queueOldestWaitingAge.name,
    ]);
    expect(meter.batchCallbackCount).toBe(1);
  });

  it('observes every gauge for every queue when the reader collects', async () => {
    const { metrics, meter } = build({ settlement: { counts: { waiting: 5 } } });
    metrics.onModuleInit();

    const observed = await meter.collect();

    expect(observed).toHaveLength(QUEUE_NAMES.length * 6);
    expect(observed).toContainEqual({
      name: METRICS.queueWaiting.name,
      value: 5,
      attributes: { queue: 'settlement' },
    });
  });

  it('removes its callback on shutdown', () => {
    const { metrics, meter } = build();

    metrics.onModuleInit();
    metrics.onModuleDestroy();

    expect(meter.batchCallbackCount).toBe(0);
  });
});

describe('the dead-letter convention the exporter relies on', () => {
  it('reads the queue `deadLetterQueueName` writes to', () => {
    // If these two ever disagree the panel reports zero for ever, which looks
    // exactly like a platform with no failed jobs.
    expect(deadLetterQueueName('settlement')).toBe('settlement.dead-letter');
  });
});
