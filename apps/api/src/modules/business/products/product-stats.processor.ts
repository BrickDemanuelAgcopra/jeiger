/**
 * The debounced counter roll-up (PDD §7 step 4, `HOME-6`).
 *
 * One job per `(product, day)` that took an action, scheduled by
 * `ProductActionService` with `PRODUCT_STATS_DEBOUNCE_MS` of delay and a job id
 * that collapses a burst into one run. This is the other half: read the day's
 * Cassandra partition, count by type, and hand the result to
 * `ProductStore.applyDailyCounts`.
 *
 * ## It recomputes; it does not add
 *
 * The job counts the **whole day** and overwrites `product_stats_daily`, and
 * the store moves `product_stats` by the difference. That is what makes
 * `handle` idempotent, which `JeigerWorkerHost` requires of every processor and
 * which is not optional here: `standardJobOptions` gives five attempts, and
 * BullMQ redelivers a job whose worker died mid-run. A processor that
 * incremented by what it had just read would double a product's likes the first
 * time a pod was rescheduled, and nothing would ever notice.
 *
 * The cost is re-reading one partition per run. That partition is one product's
 * actions for one day — bounded by design, which is why the day is in the
 * Cassandra partition key at all.
 *
 * ## It runs in `api-worker`, and only there
 *
 * `api-core` enqueues; this drains. PDD §16 keeps background work off the
 * thread that is meant to be answering a request, and a roll-up reads an
 * unbounded-ish number of Cassandra rows.
 *
 * ## A day with no rows is still written
 *
 * The job is only scheduled by an action, so an empty partition means the
 * actions were written and then lost — a Cassandra restore, a TTL somebody
 * added. Writing zeroes is the honest answer: it moves the totals *down* by
 * whatever that day had contributed, rather than leaving a number nothing
 * supports. `applyDailyCounts` clamps the totals at zero.
 */

import { Injectable, Optional } from '@nestjs/common';
import { Processor } from '@nestjs/bullmq';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { UnrecoverableError, type Job } from 'bullmq';
import { isProductActionType, PRODUCT_STAT_FIELDS } from '@jeiger/contracts';

import { CassandraService } from '../../../infra/cassandra/cassandra.service.js';
import { JeigerWorkerHost } from '../../../infra/queue/base.processor.js';
import type { QueueName } from '../../../infra/queue/queue.constants.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { PermitEnforcementService, type PermitSweepResult } from './permit-enforcement.service.js';
import { LicenceSweepService } from '../verification/licence-sweep.service.js';
import { PERMIT_SWEEP_JOB } from './product-permit.jobs.js';
import { PRODUCT_COUNTER_FIELDS } from './product.constants.js';
import { ProductStore, ZERO_COUNTS, type DailyCounts } from './product.store.js';

/** What `ProductActionService` enqueues. */
export interface ProductStatsJob {
  readonly productId: string;
  /** A UTC calendar day, `YYYY-MM-DD` — the Cassandra partition key. */
  readonly day: string;
}

export interface ProductStatsResult {
  readonly productId: string;
  readonly day: string;
  readonly counted: number;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/u;

@Injectable()
@Processor('product-stats')
export class ProductStatsProcessor extends JeigerWorkerHost<
  ProductStatsJob | undefined,
  ProductStatsResult | PermitSweepResult
> {
  protected readonly queue: QueueName = 'product-stats';

  constructor(
    queues: QueueService,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly cassandra: CassandraService,
    private readonly store: ProductStore,
    /**
     * TASK-295 · the daily permit sweep rides this queue (`product-permit.jobs.ts`).
     * Absent in a hand-built test, which enqueues no sweep.
     */
    @Optional() private readonly permits?: PermitEnforcementService,
    /**
     * TASK-327 · the licence sweep rides the same daily job, after the permits.
     * Absent in a hand-built test, and in a root that does not provide it.
     */
    @Optional() private readonly licences?: LicenceSweepService,
  ) {
    super(queues);
  }

  protected async handle(
    job: Job<ProductStatsJob | undefined>,
  ): Promise<ProductStatsResult | PermitSweepResult> {
    if (job.name === PERMIT_SWEEP_JOB) {
      // Idempotent: a redelivered run finds nothing live left to move, and each
      // notice is keyed by its permit and day.
      if (this.permits === undefined) {
        throw new UnrecoverableError(
          `${PERMIT_SWEEP_JOB} reached a worker with no permit service.`,
        );
      }
      const now = new Date();
      const result = await this.permits.sweep(now);
      // TASK-327 · its own failure is its own: a licence that could not be
      // swept today is swept tomorrow, and must not fail the permit run that
      // has already moved products.
      try {
        await this.licences?.sweep(now);
      } catch (error) {
        this.logger.error(
          `the licence sweep failed: ${error instanceof Error ? error.message : 'unknown error'}`,
        );
      }
      return result;
    }

    const { productId, day } = job.data ?? { productId: undefined, day: undefined };

    // A malformed payload is a producer bug, not a transient failure, and four
    // more attempts will not fix it. `UnrecoverableError` sends it straight to
    // the dead-letter queue, where somebody can see what enqueued it.
    if (typeof productId !== 'string' || typeof day !== 'string' || !DAY.test(day)) {
      throw new UnrecoverableError(
        `product-stats needs a product id and a YYYY-MM-DD day; got ${JSON.stringify(job.data)}.`,
      );
    }

    const counts = await this.countDay(productId, day);
    const counted = PRODUCT_COUNTER_FIELDS.reduce((total, field) => total + counts[field], 0);

    // One transaction, so the daily row and the totals it moved commit
    // together. `applyDailyCounts` is two statements for a reason it explains.
    await this.dataSource.transaction(async (manager) =>
      this.store.applyDailyCounts(productId, day, counts, manager),
    );

    return { productId, day, counted };
  }

  /**
   * Count one Cassandra partition by action type.
   *
   * `SELECT type` rather than seven `count(*)` queries with a `WHERE type = ?`:
   * `type` is not part of the primary key, so each of those would be a filtered
   * scan of the same partition. One pass over one partition, counted here.
   *
   * A row whose `type` is not in the catalogue is skipped rather than thrown
   * on. It can only come from a deployment that wrote a vocabulary this one
   * does not have — a rolling update, in other words — and stalling every
   * product's counters through a deploy would be the worse failure.
   */
  private async countDay(productId: string, day: string): Promise<DailyCounts> {
    const rows = await this.cassandra
      .for('core')
      .rows(`SELECT type FROM product_action_log WHERE product_id = ? AND day = ?`, [
        productId,
        day,
      ]);

    const counts: Record<string, number> = { ...ZERO_COUNTS };
    for (const row of rows) {
      const type = row.get('type');
      if (typeof type !== 'string' || !isProductActionType(type)) continue;
      const field = PRODUCT_STAT_FIELDS[type];
      counts[field] = (counts[field] ?? 0) + 1;
    }
    return counts as DailyCounts;
  }
}
