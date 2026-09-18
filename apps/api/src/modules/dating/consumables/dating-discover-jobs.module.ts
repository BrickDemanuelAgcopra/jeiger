/* oxlint-disable no-await-in-loop -- the warm-up walks people one at a time on
   purpose: each draw is an OpenSearch query and a handful of reads, and a
   `Promise.all` over a batch would put the whole batch on the search cluster
   at once from a job whose only purpose is to be ahead of a person's first
   read. */
/**
 * The `dating-discover` worker — feature map §15's Discover "scheduler"
 * (P68 · `DATE-3`; ADR-076 §9).
 *
 * One job, `discover-refresh`, on a BullMQ scheduler (`discover.refresh_cron`,
 * hourly by default, UTC). Each run walks the people who opened Discover in
 * the last `discover.precompute_lookback_days` and draws their **current**
 * Discover day's set if it is missing — an hourly run reaches every zone's
 * `discover.refresh_time` within the hour — then drops sets older than two
 * days. A person whose draw fails (Date Mode off, the index down) is logged and
 * skipped; their read will draw it.
 *
 * Never the correctness path: the set's day is computed on every read, and a
 * read draws a missing set itself.
 *
 * Imported by `api-worker.module.ts` alone (the `EventJobsModule` arrangement);
 * an unknown job name fails (P48).
 */

import { BullModule, Processor } from '@nestjs/bullmq';
import { Injectable, Logger, Module, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job } from 'bullmq';

import { JeigerWorkerHost } from '../../../infra/queue/base.processor.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { DatingModule } from '../dating.module.js';
import type { DatingActor } from '../dating.types.js';
import { DatingConsumablesStore } from './dating-consumables.store.js';
import { DiscoverService } from './discover.service.js';

export const DATING_DISCOVER_QUEUE = 'dating-discover';
export const DISCOVER_REFRESH_JOB = 'discover-refresh';
export const DISCOVER_REFRESH_SCHEDULER_ID = 'discover-refresh:v1';

/** People one run draws for before it re-enqueues itself. */
const DISCOVER_WARM_BATCH = 200;
/** Days of sets kept behind today (UTC) — yesterday's set is still today before 09:00 in the west. */
const DISCOVER_KEEP_DAYS = 2;

export interface DiscoverRefreshJob {
  /** Resume the walk after this id (a continuation), or from the start. */
  readonly after?: string | undefined;
}

export interface DiscoverRefreshResult {
  readonly drawn: number;
  readonly skipped: number;
  readonly more: boolean;
}

@Injectable()
@Processor(DATING_DISCOVER_QUEUE)
export class DatingDiscoverProcessor extends JeigerWorkerHost<
  DiscoverRefreshJob | undefined,
  DiscoverRefreshResult
> {
  protected readonly queue = DATING_DISCOVER_QUEUE;

  constructor(
    queues: QueueService,
    private readonly discover: DiscoverService,
    private readonly store: DatingConsumablesStore,
    private readonly config: ConfigStore,
  ) {
    super(queues);
  }

  protected async handle(job: Job<DiscoverRefreshJob | undefined>): Promise<DiscoverRefreshResult> {
    if (job.name !== DISCOVER_REFRESH_JOB) {
      throw new Error(`${DATING_DISCOVER_QUEUE} received an unknown job name: ${job.name}`);
    }
    const now = new Date();
    const lookback = await this.config.get('discover.precompute_lookback_days');
    const since = new Date(now.getTime() - lookback * 86_400_000);
    const people = await this.store.recentDiscoverUsers(
      since,
      job.data?.after ?? null,
      DISCOVER_WARM_BATCH,
    );

    let drawn = 0;
    let skipped = 0;
    for (const person of people) {
      const actor: DatingActor = {
        userId: person.userId,
        entitlement: {
          userId: person.userId,
          audience: 'consumer',
          ...(person.country === null ? {} : { country: person.country }),
        },
      };
      try {
        const window = await this.discover.dayOf(actor, now);
        const set = await this.discover.ensureSet(actor, window, now);
        if (set === null) skipped += 1;
        else drawn += 1;
      } catch (error) {
        skipped += 1;
        this.logger.debug(
          `discover warm-up skipped ${person.userId}: ` +
            (error instanceof Error ? error.message : 'unknown error'),
        );
      }
    }

    const more = people.length >= DISCOVER_WARM_BATCH;
    const last = people.at(-1);
    if (more && last !== undefined) {
      await this.queues.add(
        DATING_DISCOVER_QUEUE,
        DISCOVER_REFRESH_JOB,
        { after: last.userId },
        {
          idempotencyKey: `${DISCOVER_REFRESH_JOB}:${last.userId}:${String(Math.floor(now.getTime() / 60_000))}`,
        },
      );
    } else {
      const cutoff = new Date(now.getTime() - DISCOVER_KEEP_DAYS * 86_400_000)
        .toISOString()
        .slice(0, 10);
      await this.store.pruneDiscoverSetsBefore(cutoff);
    }

    this.logger.log(
      `discover warm-up: drew ${String(drawn)}, skipped ${String(skipped)}${more ? ', more to come' : ''}`,
    );
    return { drawn, skipped, more };
  }
}

/** Upserts the warm-up's schedule at boot; a failure is logged, never fatal. */
@Injectable()
export class DatingDiscoverScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(DatingDiscoverScheduler.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const pattern = await this.config.get('discover.refresh_cron');
      await this.queues
        .queueFor(DATING_DISCOVER_QUEUE)
        .upsertJobScheduler(
          DISCOVER_REFRESH_SCHEDULER_ID,
          { pattern, tz: 'UTC' },
          { name: DISCOVER_REFRESH_JOB },
        );
      this.logger.log(`discover warm-up scheduled "${pattern}" (UTC)`);
    } catch (error) {
      this.logger.error(
        'could not register the discover warm-up; it will be retried on the next boot: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}

@Module({
  imports: [DatingModule, BullModule.registerQueue({ name: DATING_DISCOVER_QUEUE })],
  providers: [DatingDiscoverProcessor, DatingDiscoverScheduler],
})
export class DatingDiscoverJobsModule {}
