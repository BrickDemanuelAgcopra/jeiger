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
 *  - a job that exhausts its attempts lands in the queue's dead-letter queue,
 *    which is a separate queue and not the `failed` set `removeOnFail` trims.
 */

import { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';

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
    expect(first.id).toBe(idempotencyKey);
    expect(second.id).toBe(idempotencyKey);
    expect(after - before).toBe(1);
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
    const stored = await dlq.getJob(jobId);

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
