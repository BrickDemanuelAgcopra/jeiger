/**
 * The background-job policy (CLAUDE.md, Background work).
 *
 * Three things are asserted: every job retries by default (BullMQ's default of
 * one attempt would lose a settlement to a single Stripe timeout), every job is
 * eventually evicted (unbounded retention is the Redis-memory risk in PDD §20),
 * and a job that exhausts its attempts lands in the dead-letter queue rather
 * than only in a set that `removeOnFail` will trim away.
 */

import { UnrecoverableError, type Job } from 'bullmq';
import { describe, expect, it, vi } from 'vitest';

import { isFinalAttempt, JeigerWorkerHost } from '../../src/infra/queue/base.processor.js';
import {
  DEFAULT_JOB_ATTEMPTS,
  deadLetterJobOptions,
  standardJobOptions,
} from '../../src/infra/queue/job-options.js';
import { deadLetterQueueName, QUEUE_NAMES } from '../../src/infra/queue/queue.constants.js';
import type { QueueService } from '../../src/infra/queue/queue.service.js';

describe('queue names', () => {
  it('are unique', () => {
    expect(new Set(QUEUE_NAMES).size).toBe(QUEUE_NAMES.length);
  });

  it('give each queue a distinct dead-letter queue', () => {
    const dlqs = QUEUE_NAMES.map((name) => deadLetterQueueName(name));

    expect(new Set(dlqs).size).toBe(QUEUE_NAMES.length);
    expect(deadLetterQueueName('settlement')).toBe('settlement.dead-letter');
  });
});

describe('standardJobOptions', () => {
  it('retries several times with jittered exponential backoff', () => {
    const options = standardJobOptions();

    expect(options.attempts).toBe(DEFAULT_JOB_ATTEMPTS);
    expect(options.attempts).toBeGreaterThan(1);
    expect(options.backoff).toMatchObject({ type: 'exponential' });
    // Un-jittered retry means every job that failed together comes back
    // together and knocks the recovering dependency over again.
    expect((options.backoff as { jitter?: number }).jitter).toBeGreaterThan(0);
  });

  it('bounds retention on both the completed and the failed set', () => {
    const options = standardJobOptions();

    expect(options.removeOnComplete).toMatchObject({
      age: expect.any(Number),
      count: expect.any(Number),
    });
    expect(options.removeOnFail).toMatchObject({
      age: expect.any(Number),
      count: expect.any(Number),
    });
  });

  it('turns an idempotency key into the job id', () => {
    // BullMQ refuses a second job with an existing id, which is what makes a
    // redelivered domain event enqueue exactly once.
    expect(standardJobOptions({ idempotencyKey: 'settle-evt-1' }).jobId).toBe('settle-evt-1');
  });

  it('omits jobId, delay and priority entirely when not asked for', () => {
    const options = standardJobOptions();

    expect(options).not.toHaveProperty('jobId');
    expect(options).not.toHaveProperty('delay');
    expect(options).not.toHaveProperty('priority');
  });

  it('passes delay, priority and an attempts override through', () => {
    expect(standardJobOptions({ delay: 500, priority: 3, attempts: 1 })).toMatchObject({
      delay: 500,
      priority: 3,
      attempts: 1,
    });
  });
});

describe('deadLetterJobOptions', () => {
  it('never retries and never evicts', () => {
    const options = deadLetterJobOptions('k');

    // A DLQ entry is a record, not work: retrying it automatically is how a
    // poison message becomes an infinite loop, and evicting it loses the
    // evidence that a settlement never happened.
    expect(options).toMatchObject({ attempts: 1, removeOnComplete: false, removeOnFail: false });
    expect(options).not.toHaveProperty('backoff');
    expect(options.jobId).toBe('k');
  });
});

/** The two fields `isFinalAttempt` reads. */
function attemptState(attemptsMade: number, attempts?: number): Pick<Job, 'attemptsMade' | 'opts'> {
  return { attemptsMade, opts: attempts === undefined ? {} : { attempts } } as Pick<
    Job,
    'attemptsMade' | 'opts'
  >;
}

/** A job as the processor sees it. */
function fakeJob(attemptsMade: number, attempts = 3): Job {
  return {
    id: 'job-1',
    name: 'settle',
    data: { amount: 1_000 },
    attemptsMade,
    opts: { attempts },
  } as unknown as Job;
}

/** The processor only ever calls `deadLetter`, so that is the whole fake. */
function fakeQueues(
  deadLetter = vi.fn().mockResolvedValue(undefined),
): QueueService & { deadLetter: ReturnType<typeof vi.fn> } {
  return { deadLetter } as unknown as QueueService & { deadLetter: ReturnType<typeof vi.fn> };
}

describe('isFinalAttempt', () => {
  it('is false while BullMQ will still retry', () => {
    // During a run `attemptsMade` counts the attempts that already finished.
    expect(isFinalAttempt(attemptState(0, 3), new Error('x'))).toBe(false);
    expect(isFinalAttempt(attemptState(1, 3), new Error('x'))).toBe(false);
  });

  it('is true on the run that exhausts the attempts', () => {
    expect(isFinalAttempt(attemptState(2, 3), new Error('x'))).toBe(true);
    expect(isFinalAttempt(attemptState(9, 3), new Error('x'))).toBe(true);
  });

  it('is true immediately for an UnrecoverableError', () => {
    // A permanently invalid payload is not worth four more tries.
    expect(isFinalAttempt(attemptState(0, 5), new UnrecoverableError('bad payload'))).toBe(true);
  });

  it('assumes the standard attempt count when the job carries none', () => {
    expect(isFinalAttempt(attemptState(DEFAULT_JOB_ATTEMPTS - 2), new Error('x'))).toBe(false);
    expect(isFinalAttempt(attemptState(DEFAULT_JOB_ATTEMPTS - 1), new Error('x'))).toBe(true);
  });
});

describe('JeigerWorkerHost', () => {
  class TestProcessor extends JeigerWorkerHost<{ amount: number }> {
    protected readonly queue = 'settlement' as const;

    constructor(
      queues: QueueService,
      private readonly behaviour: () => Promise<string>,
    ) {
      super(queues);
    }

    protected handle(): Promise<string> {
      return this.behaviour();
    }
  }

  it('returns the handler result on success', async () => {
    const processor = new TestProcessor(fakeQueues(), () => Promise.resolve('done'));

    await expect(processor.process(fakeJob(0))).resolves.toBe('done');
  });

  it('rethrows without dead-lettering while retries remain', async () => {
    const service = fakeQueues();
    const processor = new TestProcessor(service, () => Promise.reject(new Error('timeout')));

    await expect(processor.process(fakeJob(0))).rejects.toThrow('timeout');
    expect(service.deadLetter).not.toHaveBeenCalled();
  });

  it('dead-letters the payload and the error on the final attempt', async () => {
    const service = fakeQueues();
    const processor = new TestProcessor(service, () => Promise.reject(new Error('gateway down')));

    await expect(processor.process(fakeJob(2))).rejects.toThrow('gateway down');
    expect(service.deadLetter).toHaveBeenCalledWith(
      expect.objectContaining({
        queue: 'settlement',
        jobName: 'settle',
        jobId: 'job-1',
        attemptsMade: 3,
        error: 'gateway down',
        data: { amount: 1_000 },
      }),
    );
  });

  it('still rethrows the original error when the dead-letter write itself fails', async () => {
    // Otherwise the reason the job failed is replaced by a Redis error and lost.
    const service = fakeQueues(vi.fn().mockRejectedValue(new Error('redis is down')));
    const processor = new TestProcessor(service, () => Promise.reject(new Error('gateway down')));

    await expect(processor.process(fakeJob(2))).rejects.toThrow('gateway down');
  });
});
