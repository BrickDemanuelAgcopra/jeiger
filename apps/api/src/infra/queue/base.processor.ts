/**
 * The base class every JEIGER queue processor extends.
 *
 * `@nestjs/bullmq`'s `WorkerHost` gives DI and a `process` hook; what it does
 * not give is the two things CLAUDE.md requires of background work — an
 * idempotent handler and a dead-letter destination. This class supplies the
 * second and makes the first the subclass's explicit contract.
 *
 * A subclass is:
 *
 * ```ts
 * @Processor('settlement')
 * export class SettlementProcessor extends JeigerWorkerHost<SettlementJob> {
 *   protected readonly queue = 'settlement' as const;
 *   protected async handle(job: Job<SettlementJob>) { … }
 * }
 * ```
 *
 * The subclass throws; this class decides whether the throw was the last word.
 */

import { Inject, Logger, Optional } from '@nestjs/common';
import { WorkerHost } from '@nestjs/bullmq';
import { UnrecoverableError, type Job } from 'bullmq';

import { DatabaseService } from '../database/database.service.js';
import { DEFAULT_JOB_ATTEMPTS } from './job-options.js';
import type { QueueName } from './queue.constants.js';
import type { QueueService } from './queue.service.js';

/**
 * Whether BullMQ will retry after this failure.
 *
 * Mirrors `Job#shouldRetryJob`: during a run `attemptsMade` counts the attempts
 * that already *finished*, so the run in progress is the last one when
 * `attemptsMade + 1 >= attempts`. `UnrecoverableError` short-circuits that —
 * a permanently invalid payload is not worth four more tries.
 */
export function isFinalAttempt(job: Pick<Job, 'attemptsMade' | 'opts'>, error: unknown): boolean {
  if (error instanceof UnrecoverableError) return true;
  const attempts = job.opts.attempts ?? DEFAULT_JOB_ATTEMPTS;
  return job.attemptsMade + 1 >= attempts;
}

export abstract class JeigerWorkerHost<TData = unknown, TResult = unknown> extends WorkerHost {
  protected readonly logger = new Logger(this.constructor.name);

  /**
   * The PostgreSQL connection, made before any job is handled.
   *
   * The `DataSource` is built with `manualInitialization` and connected by
   * `DatabaseService` in `onApplicationBootstrap`, which carries on when
   * PostgreSQL is unreachable (a pod must not crash-loop on a database blip).
   * TypeORM builds entity metadata in `initialize()`, so a job that runs
   * before that — a repeatable job due at boot, or any job after a first
   * connect that failed — reached its repository and failed with
   * `No metadata for "RpsGameRow" was found` (staging, 2026-10-15T12:57Z, the
   * `rps-outage-sweep` job, TASK-108z). Request paths already call
   * `ensureInitialized()` through the readiness probe; a processor never did.
   * Now it does, so a database that is down fails the job with the real
   * connection error and BullMQ's retry, never a misleading metadata error.
   *
   * Property-injected and optional so the forty-odd subclasses keep their
   * constructors, and a processor built by hand in a unit test has none.
   */
  @Optional()
  @Inject(DatabaseService)
  private readonly database?: DatabaseService;

  constructor(protected readonly queues: QueueService) {
    super();
  }

  /** Which queue this processor drains. Must match its `@Processor()` name. */
  protected abstract readonly queue: QueueName;

  /**
   * The work.
   *
   * Must be idempotent: BullMQ redelivers a job whose worker died mid-run, and
   * the event bus this often sits behind is at-least-once by construction
   * (ADR-003).
   */
  protected abstract handle(job: Job<TData>): Promise<TResult>;

  override async process(job: Job): Promise<TResult> {
    const typed = job as Job<TData>;
    try {
      if (this.database !== undefined) await this.database.ensureInitialized();
      return await this.handle(typed);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      if (!isFinalAttempt(job, error)) {
        this.logger.warn(
          `${this.queue}/${job.name} (job ${job.id ?? 'unknown'}) failed on attempt ` +
            `${job.attemptsMade + 1}; retrying: ${message}`,
        );
        throw error;
      }

      // Best-effort: a DLQ write that itself fails must not replace the real
      // error with a Redis one, or the reason the job failed is lost.
      try {
        await this.queues.deadLetter({
          queue: this.queue,
          jobName: job.name,
          jobId: job.id,
          attemptsMade: job.attemptsMade + 1,
          failedAt: new Date().toISOString(),
          error: message,
          data: job.data,
        });
      } catch (deadLetterError) {
        this.logger.error(
          `Could not dead-letter ${this.queue}/${job.name}: ${
            deadLetterError instanceof Error ? deadLetterError.message : String(deadLetterError)
          }`,
        );
      }

      throw error;
    }
  }
}
