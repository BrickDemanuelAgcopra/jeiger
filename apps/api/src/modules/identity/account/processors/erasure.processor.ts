/* oxlint-disable no-await-in-loop -- the sweep enqueues and retires one row at a
   time on purpose. A `Promise.all` over a batch of a hundred would open a
   hundred concurrent Redis and S3 operations from a job whose whole point is to
   be unhurried, and would turn one bad row into a rejected aggregate that says
   nothing about the ninety-nine that succeeded. */
/**
 * The `erasure` queue: the nightly sweep, and one account at a time
 * (`AUTH-6`, CLAUDE.md "28-day soft-delete → hard erasure").
 *
 * Two job names on one queue, because they are one pipeline: the sweep finds
 * the accounts whose window has closed and enqueues an `erase-user` for each,
 * and `erase-user` is also what an immediate-erasure request enqueues directly.
 * A second queue would mean the two paths could be drained at different rates
 * and an operator would have to know which one an account was stuck in.
 *
 * **The sweep is bounded and re-enqueues itself.** `privacy.erasure_batch_size`
 * accounts per run: an erasure touches four stores, so an unbounded batch is a
 * job that holds a Cassandra and an OpenSearch connection open for as long as
 * the backlog takes. A full batch means there is more to do, so the sweep asks
 * for another run rather than waiting for tomorrow — which is what stops a
 * backlog from taking a week of nights to clear.
 *
 * **Fan-out rather than in-line erasure.** The sweep enqueues one job per
 * account instead of erasing them itself, so a single account whose search
 * cluster is unreachable retries on its own schedule and does not stall the
 * ninety-nine behind it. The `idempotencyKey` is the account id, so the sweep
 * finding the same account again tomorrow enqueues nothing.
 *
 * **The retry is the recovery.** `ErasureService` deletes the PostgreSQL row
 * only when every other store succeeded, so a failed run leaves an account that
 * is still findable and still `deleted_at`-stamped — which the next sweep picks
 * up again. Throwing here is therefore correct: it is what makes BullMQ retry,
 * and after the last attempt it is what puts the job in the dead-letter queue
 * where somebody can see it.
 */

import { Processor } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import type { Job } from 'bullmq';

import { JeigerWorkerHost } from '../../../../infra/queue/base.processor.js';
import { QueueService } from '../../../../infra/queue/queue.service.js';
import type { QueueName } from '../../../../infra/queue/queue.constants.js';
import { ConfigStore } from '../../../config/config-store.service.js';
import { DataRequestService } from '../data-request.service.js';
import { ErasureService } from '../erasure.service.js';
import {
  ERASE_USER_JOB,
  ERASURE_SWEEP_JOB,
  type EraseUserJob,
} from '../erasure.jobs.js';

/** What one run reports, for the log line and for the tests. */
export interface SweepResult {
  readonly enqueued: number;
  readonly retiredDownloads: number;
  readonly more: boolean;
}

@Injectable()
@Processor('erasure')
export class ErasureProcessor extends JeigerWorkerHost<EraseUserJob, SweepResult | void> {
  protected readonly queue: QueueName = 'erasure';

  constructor(
    queues: QueueService,
    private readonly erasure: ErasureService,
    private readonly requests: DataRequestService,
    private readonly config: ConfigStore,
  ) {
    super(queues);
  }

  protected async handle(job: Job<EraseUserJob>): Promise<SweepResult | void> {
    if (job.name === ERASURE_SWEEP_JOB) {
      const result = await this.sweep();
      if (result.more) {
        // A full batch means there is more. Asking for another run now rather
        // than waiting for tomorrow is what keeps a backlog from taking a week
        // of nights; no idempotency key, because this *is* the next batch.
        await this.queues.add('erasure', ERASURE_SWEEP_JOB, {});
      }
      return result;
    }

    await this.eraseOne(job.data);
  }

  /** Find what is due, enqueue it, and retire the exports nobody can download. */
  private async sweep(): Promise<SweepResult> {
    const batchSize = await this.config.get('privacy.erasure_batch_size');

    const due = await this.erasure.findErasable(batchSize);
    for (const userId of due) {
      await this.queues.add(
        'erasure',
        ERASE_USER_JOB,
        { userId },
        // The account id: an account still due tomorrow enqueues nothing new.
        { idempotencyKey: `erase-user:${userId}` },
      );
    }

    // Housekeeping on the same schedule, and for the same reason: a data export
    // whose download window has closed is a full copy of somebody's account
    // sitting in a bucket that nobody can legitimately fetch.
    const lapsed = await this.requests.findExpiredDownloads(batchSize);
    for (const request of lapsed) {
      await this.requests.retireDownload(request);
    }

    this.logger.log(
      `erasure sweep: ${String(due.length)} account(s) enqueued, ` +
        `${String(lapsed.length)} lapsed export(s) retired`,
    );
    return {
      enqueued: due.length,
      retiredDownloads: lapsed.length,
      more: due.length === batchSize,
    };
  }

  private async eraseOne(data: EraseUserJob): Promise<void> {
    const receipt = await this.erasure.eraseUser(data.userId);

    if (data.requestId !== undefined) {
      // The request row cascades away with the account, so this only ever
      // succeeds for a request that outlived it — which is the case worth
      // recording rather than the case worth relying on.
      await this.requests.markStatus(data.requestId, 'completed');
    }

    this.logger.log(
      `erased user ${data.userId} at ${receipt.erasedAt}; receipt written to admin_audit`,
    );
  }
}
