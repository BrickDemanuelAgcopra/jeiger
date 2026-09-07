/**
 * BullMQ against a real Redis (CLAUDE.md, Background work).
 *
 * `QueueService` is thin, but the two properties it exists for are properties
 * of Redis rather than of the wrapper, so a fake would prove nothing:
 *
 *  - an `idempotencyKey` becomes the job id, and BullMQ *refuses* a second job
 *    with an existing id — which is what makes a redelivered domain event
 *    enqueue exactly once (ADR-003 gives at-least-once delivery, so every
 *    consumer needs this);
 *  - a key carrying a colon still enqueues *and is still runnable*. BullMQ takes
 *    a three-colon-part custom id for a legacy repeatable-job key and then never
 *    runs it, which no unit test can see; `jobIdFor` is what prevents that, and
 *    this is where it is proved against a real Redis;
 *  - a job that exhausts its attempts lands in the queue's dead-letter queue,
 *    which is a separate queue and not the `failed` set `removeOnFail` trims.
 */

import { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';

import { jobIdFor } from '../../src/infra/queue/job-options.js';
import { deadLetterQueueName, QUEUE_KEY_PREFIX } from '../../src/infra/queue/queue.constants.js';
import { QueueService } from '../../src/infra/queue/queue.service.js';
import { redisOptionsFor } from '../../src/infra/redis/redis.factory.js';
import type { RedisConnection } from '../../src/infra/redis/redis.types.js';

const connection: RedisConnection = new Redis(
  process.env['REDIS_URL'] ?? '',
  redisOptionsFor('queue', 'integration'),
);
const queues = new QueueService(connection);

afterAll(async () => {
  await queues.onApplicationShutdown();
  await connection.quit();
});

describe('QueueService', () => {
  it('enqueues a job with the standard retry and retention policy', async () => {
    const job = await queues.add('settlement', 'settle', { eventId: randomUUID() });

    expect(job.opts.attempts).toBeGreaterThan(1);
    expect(job.opts.backoff).toMatchObject({ type: 'exponential' });
    expect(job.opts.removeOnComplete).toMatchObject({ age: expect.any(Number) });
  });

  it('enqueues once for a repeated idempotency key', async () => {
    const queue = queues.queueFor('settlement');
    const idempotencyKey = `settle-${randomUUID()}`;

    const before = await queue.getWaitingCount();
    const first = await queues.add('settlement', 'settle', { amount: 1 }, { idempotencyKey });
    const second = await queues.add('settlement', 'settle', { amount: 1 }, { idempotencyKey });
    const after = await queue.getWaitingCount();

    // Both calls answer with the *same* job — BullMQ hands back the existing
    // one rather than reporting a failure — and only one unit of work exists,
    // which is the property that stops a redelivered event settling twice.
    expect(first.id).toBe(jobIdFor(idempotencyKey));
    expect(second.id).toBe(jobIdFor(idempotencyKey));
    expect(after - before).toBe(1);
  });

  it('enqueues a runnable job for an idempotency key containing colons', async () => {
    // The failure this guards against is silent: BullMQ accepts
    // `notif:settle:<uuid>` as a repeatable-job key, and the job waits forever.
    const idempotencyKey = `notif:settle:${randomUUID()}`;
    const job = await queues.add('settlement', 'settle', { amount: 1 }, { idempotencyKey });

    expect(job.id).not.toContain(':');
    expect(await queues.queueFor('settlement').getJob(job.id ?? '')).toBeDefined();
    // A repeatable key would have landed in the scheduler set instead of the
    // waiting list, which is exactly how the notification pipeline stalled.
    expect(await queues.queueFor('settlement').getJobSchedulers()).toEqual([]);
  });

  it('reuses one Queue instance per name rather than a connection per call', async () => {
    // A `Queue` holds a connection and a script cache; constructing one per
    // enqueue would open a socket per job.
    expect(queues.queueFor('notification')).toBe(queues.queueFor('notification'));
  });

  it('namespaces its keys, so a shared Redis cannot mix two apps', async () => {
    await queues.add('reminder', 'remind', { at: 'later' });

    const keys = await connection.keys(`${QUEUE_KEY_PREFIX}:reminder:*`);
    expect(keys.length).toBeGreaterThan(0);
  });

  it('writes a dead letter to a separate queue, carrying the payload and the error', async () => {
    const jobId = `dead-${randomUUID()}`;
    await queues.deadLetter({
      queue: 'settlement',
      jobName: 'settle',
      jobId,
      attemptsMade: 5,
      failedAt: new Date().toISOString(),
      error: 'gateway down',
      data: { amount: 2_500 },
    });

    const dlq = queues.queueFor(deadLetterQueueName('settlement'));
    // The dead-letter entry is keyed by the failed job's id, put through the
    // same `jobIdFor` every enqueue uses — so a job whose own id came from a
    // colon-bearing idempotency key still has exactly one dead-letter record.
    const stored = await dlq.getJob(jobIdFor(jobId));

    expect(stored?.data).toMatchObject({
      queue: 'settlement',
      error: 'gateway down',
      data: { amount: 2_500 },
    });
    // A record, not work: nothing retries it and nothing evicts it.
    expect(stored?.opts.attempts).toBe(1);
    expect(stored?.opts.removeOnFail).toBe(false);
  });
});
