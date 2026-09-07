/**
 * Enqueues background work (CLAUDE.md, Background work).
 *
 * One place, so every job in the system gets the same retry, retention and
 * idempotency policy from `standardJobOptions` without each module restating
 * it. Queues are created lazily and cached: a `Queue` holds a Redis connection
 * and a script cache, and constructing one per `enqueue` call would open a
 * socket per job.
 *
 * The queue connection is the `queue`-role client from `RedisModule`, which is
 * the one configured with `maxRetriesPerRequest: null` as BullMQ requires.
 */

import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { Queue, type Job } from 'bullmq';

import { InjectRedis } from '../redis/redis.decorators.js';
import type { RedisConnection } from '../redis/redis.types.js';
import { deadLetterQueueName, QUEUE_KEY_PREFIX, type QueueName } from './queue.constants.js';
import {
  deadLetterJobOptions,
  standardJobOptions,
  type StandardJobOptionsInput,
} from './job-options.js';

/** What a dead-lettered job records. Read by the ops console, never re-run automatically. */
export interface DeadLetterPayload {
  readonly queue: QueueName;
  readonly jobName: string;
  readonly jobId: string | undefined;
  readonly attemptsMade: number;
  readonly failedAt: string;
  readonly error: string;
  readonly data: unknown;
}

@Injectable()
export class QueueService implements OnApplicationShutdown {
  private readonly logger = new Logger(QueueService.name);
  private readonly queues = new Map<string, Queue>();

  constructor(@InjectRedis('queue') private readonly connection: RedisConnection) {}

  /**
   * @param options `idempotencyKey` becomes the BullMQ job id, so enqueuing the
   * same key twice is a no-op rather than duplicate work.
   */
  add<TData>(
    queue: QueueName,
    jobName: string,
    data: TData,
    options: StandardJobOptionsInput = {},
  ): Promise<Job<TData>> {
    return this.queueFor(queue).add(jobName, data, standardJobOptions(options)) as Promise<
      Job<TData>
    >;
  }

  /** Records a job that exhausted every attempt. Called by {@link JeigerWorkerHost}. */
  async deadLetter(payload: DeadLetterPayload): Promise<void> {
    const queue = this.queueFor(deadLetterQueueName(payload.queue));
    await queue.add(payload.jobName, payload, deadLetterJobOptions(payload.jobId));
    this.logger.error(
      `Dead-lettered ${payload.queue}/${payload.jobName} (job ${payload.jobId ?? 'unknown'}) ` +
        `after ${payload.attemptsMade} attempts: ${payload.error}`,
    );
  }

  /** Escape hatch for code that needs the `Queue` itself — counts, pause, drain. */
  queueFor(name: QueueName | string): Queue {
    const existing = this.queues.get(name);
    if (existing) return existing;

    const created = new Queue(name, {
      connection: this.connection,
      prefix: QUEUE_KEY_PREFIX,
    });
    this.queues.set(name, created);
    return created;
  }

  /**
   * Closes the `Queue` objects but *not* the shared connection — `RedisRegistry`
   * owns that, and closing it here would pull the socket out from under the
   * workers still draining.
   */
  async onApplicationShutdown(): Promise<void> {
    await Promise.allSettled([...this.queues.values()].map(async (queue) => queue.close()));
    this.queues.clear();
  }
}
