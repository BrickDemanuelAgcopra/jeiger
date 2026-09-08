/* oxlint-disable no-await-in-loop -- both sweeps process one batch at a time on
   purpose. A `Promise.all` over five hundred rows would open five hundred
   concurrent Redis reads and PostgreSQL upserts from a job whose whole point is
   to be unhurried, and would turn one bad row into a rejected aggregate that
   says nothing about the four hundred and ninety-nine that succeeded. */
/**
 * The `quota` queue — PDD §6's "weekly/daily reset scheduler" and its "durable
 * copy in `quotas` reconciled nightly" (`PLAN-2`).
 *
 * Two job names on one queue because they are two halves of one piece of
 * bookkeeping. Neither is on the correctness path: consumption is decided by a
 * Redis counter whose key embeds the period start, so an allowance refills
 * whether or not either of these runs. What they maintain is the durable row
 * behind feature map §40's "Subscriptions → Quotas" screen and behind a support
 * agent's "why did this account run out?".
 *
 * ## `quota-reset` — credit expiry, made durable
 *
 * `DELETE FROM quotas WHERE resets_at <= now()`, in batches.
 *
 * Deleting rather than rolling `used` back to zero, and the choice is the whole
 * of feature map §29's "credit expiry": a row for a period the account has not
 * touched yet is not information, and rolling it forward would require this job
 * to know each grant's cadence — which lives in the plan, not in the row. The
 * next time the account spends anything, the reconciliation writes a fresh row
 * for the new period. So the table stays proportional to actual usage, and
 * unused allowance provably does not carry over: there is nothing left to carry.
 *
 * ## `quota-reconcile` — Redis into PostgreSQL
 *
 * Drains the dirty set (`QuotaService.takeDirty`) and upserts one row per
 * counter that moved. The set is what makes this proportional to *usage* rather
 * than to the keyspace — the alternative, `SCAN`-ning for `quota:v1:*`, would
 * walk a Redis instance shared with sessions, queues and four other caches
 * every night to find the handful of keys that changed.
 *
 * A member popped from the set is claimed: two workers draining concurrently
 * cannot both write the same counter, and a crash mid-batch loses at most one
 * batch's worth of bookkeeping, which the next increment of that counter
 * re-adds.
 *
 * ## Both re-enqueue themselves while there is more
 *
 * A full batch means the backlog is larger than one run, so the job asks for
 * another rather than waiting for tomorrow — the shape `ErasureProcessor` uses,
 * and what stops a busy day from taking a week of nights to reconcile.
 */

import { Processor } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { Job } from 'bullmq';

import { JeigerWorkerHost } from '../../../infra/queue/base.processor.js';
import type { QueueName } from '../../../infra/queue/queue.constants.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { QuotaRowEntity } from '../entities/quota.entity.js';
import { QuotaService } from './quota.service.js';
import {
  QUOTA_RECONCILE_JOB,
  QUOTA_RESET_JOB,
  type QuotaSweepJob,
  type QuotaSweepResult,
} from './quota.jobs.js';

@Injectable()
@Processor('quota')
export class QuotaProcessor extends JeigerWorkerHost<QuotaSweepJob, QuotaSweepResult> {
  protected readonly queue: QueueName = 'quota';

  constructor(
    queues: QueueService,
    @InjectRepository(QuotaRowEntity) private readonly quotas: Repository<QuotaRowEntity>,
    private readonly quota: QuotaService,
    private readonly config: ConfigStore,
  ) {
    super(queues);
  }

  protected async handle(job: Job<QuotaSweepJob>): Promise<QuotaSweepResult> {
    const batchSize = await this.config.get('quota.reconcile_batch_size');

    switch (job.name) {
      case QUOTA_RESET_JOB:
        return this.expire(batchSize);
      case QUOTA_RECONCILE_JOB:
        return this.reconcile(batchSize);
      default:
        // An unknown name on this queue is a producer bug, not a transient
        // failure. Throwing puts it through the retry ladder and then into the
        // dead-letter queue, where somebody can see what enqueued it.
        throw new Error(`Unknown job "${job.name}" on the quota queue.`);
    }
  }

  /** `quota-reset`: drop rows whose period has ended. */
  private async expire(batchSize: number): Promise<QuotaSweepResult> {
    /*
     * A bounded delete rather than `DELETE … WHERE resets_at <= now()` in one
     * statement: an unbounded delete on a table with a day's backlog takes a
     * lock for as long as it takes, and this job has no deadline worth that.
     * `ctid` because `quotas` has a composite key and `IN (SELECT …)` over two
     * columns is neither shorter nor faster.
     */
    const result = await this.quotas.manager.query<{ count: string }[]>(
      `WITH expired AS (
         SELECT ctid FROM quotas WHERE resets_at <= now() LIMIT $1
       )
       DELETE FROM quotas WHERE ctid IN (SELECT ctid FROM expired)
       RETURNING 1 AS count`,
      [batchSize],
    );

    const processed = result.length;
    const more = processed >= batchSize;
    if (more) await this.reenqueue(QUOTA_RESET_JOB);

    this.logger.log(`quota reset: expired ${processed} row(s)${more ? ', more to come' : ''}`);
    return { processed, more };
  }

  /** `quota-reconcile`: copy the counters that moved into `quotas`. */
  private async reconcile(batchSize: number): Promise<QuotaSweepResult> {
    const dirty = await this.quota.takeDirty(batchSize);

    for (const entry of dirty) {
      const used = await this.quota.usedOf(entry);

      /*
       * An upsert rather than an insert: an account that spends against the
       * same capability in two periods either side of a reconciliation has one
       * row, carrying the later period. `GREATEST` on `used` is what keeps the
       * row honest when two runs for the same period race — the higher count is
       * the later one, and a lower one would be a reconciliation that undid
       * itself.
       */
      await this.quotas.manager.query(
        `INSERT INTO quotas (user_id, feature_key, used, resets_at, updated_at)
         VALUES ($1, $2, $3, $4, now())
         ON CONFLICT (user_id, feature_key)
         DO UPDATE SET used = CASE
                                WHEN quotas.resets_at = EXCLUDED.resets_at
                                  THEN GREATEST(quotas.used, EXCLUDED.used)
                                ELSE EXCLUDED.used
                              END,
                       resets_at = GREATEST(quotas.resets_at, EXCLUDED.resets_at),
                       updated_at = now()`,
        [entry.userId, entry.featureKey, used, entry.resetsAt],
      );
    }

    const more = dirty.length >= batchSize;
    if (more) await this.reenqueue(QUOTA_RECONCILE_JOB);

    this.logger.log(
      `quota reconciliation: wrote ${dirty.length} row(s)${more ? ', more to come' : ''}`,
    );
    return { processed: dirty.length, more };
  }

  /**
   * Ask for another run.
   *
   * The idempotency key carries a coarse timestamp so a continuation enqueued
   * twice within a minute — by a redelivered job, say — is one job rather than
   * two passes racing each other over the same rows.
   */
  private async reenqueue(name: string): Promise<void> {
    const minute = Math.floor(Date.now() / 60_000);
    await this.queues.add('quota', name, {}, { idempotencyKey: `${name}:${minute}` });
  }
}
