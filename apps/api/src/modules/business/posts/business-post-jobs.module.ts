/**
 * The `business-post` worker (P82 · `PAGE-1`): a scheduled post's publish and
 * expiry, the promotion fan-out, and the bookkeeping sweep.
 *
 * Imported by `api-worker.module.ts` alone — the `RestaurantJobsModule`
 * arrangement: `BusinessModule` is in every process that serves, indexes or
 * erases, and the processor must not be. `BullModule.registerQueue` here is
 * what makes `@Processor()` an actual BullMQ worker; without it every scheduled
 * post waits forever and nothing says so (CLAUDE.md, Notifications).
 *
 * **It imports nothing.** `BusinessModule` is `@Global()` and exports the two
 * services this needs, so importing `BusinessModule.forRoot(...)` here would
 * key a *second* dynamic module on different metadata (P64) — a second
 * `@Processor('product-stats')`, a second media-owner contributor, and a second
 * `FollowTargetRegistry.register('business')`, which throws by design.
 *
 * A job name this worker does not know is a **failure**, not a silent success
 * (the P48 rule). The sweep is registered at boot; a failure to register it is
 * logged and never fatal — the delayed jobs do the work, and the sweep only
 * catches one that was lost.
 */

import { BullModule, Processor } from '@nestjs/bullmq';
import { Injectable, Logger, Module, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job } from 'bullmq';

import { JeigerWorkerHost } from '../../../infra/queue/base.processor.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { BusinessPostPromotionService } from './business-post-promotion.service.js';
import {
  BUSINESS_POST_QUEUE,
  POST_EXPIRE_JOB,
  POST_PROMOTE_JOB,
  POST_PUBLISH_JOB,
  POST_SWEEP_JOB,
  POST_SWEEP_SCHEDULER_ID,
  promoteKey,
  type PostExpireJob,
  type PostPromoteJob,
  type PostPublishJob,
} from './business-post.jobs.js';
import { BusinessPostService } from './business-post.service.js';

/** How many due posts one sweep settles before it stops; the next run takes the rest. */
const SWEEP_BATCH = 200;

type BusinessPostJob = PostPublishJob | PostExpireJob | PostPromoteJob | undefined;

@Processor(BUSINESS_POST_QUEUE)
export class BusinessPostProcessor extends JeigerWorkerHost<BusinessPostJob> {
  protected readonly queue = BUSINESS_POST_QUEUE;
  private readonly log = new Logger(BusinessPostProcessor.name);

  constructor(
    private readonly posts: BusinessPostService,
    private readonly promotions: BusinessPostPromotionService,
    queues: QueueService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<BusinessPostJob>): Promise<void> {
    const now = new Date();

    if (job.name === POST_PUBLISH_JOB && job.data !== undefined) {
      const data = job.data as PostPublishJob;
      const outcome = await this.posts.settle(
        data.postId,
        { publishAt: new Date(data.publishAt) },
        now,
      );
      this.log.debug(`publish ${data.postId}: ${outcome}`);
      return;
    }

    if (job.name === POST_EXPIRE_JOB && job.data !== undefined) {
      const data = job.data as PostExpireJob;
      const outcome = await this.posts.settle(
        data.postId,
        { expiresAt: new Date(data.expiresAt) },
        now,
      );
      this.log.debug(`expire ${data.postId}: ${outcome}`);
      return;
    }

    if (job.name === POST_PROMOTE_JOB && job.data !== undefined) {
      const data = job.data as PostPromoteJob;
      const result = await this.promotions.promotePage(data);
      this.log.debug(
        `promote ${data.postId} page ${String(data.page)}: ${String(result.addressed)} addressed`,
      );
      if (result.next !== null) {
        // Self-enqueued rather than looped, so a long walk is many short jobs
        // with their own retries instead of one that can die halfway.
        await this.queues.add<PostPromoteJob>(
          BUSINESS_POST_QUEUE,
          POST_PROMOTE_JOB,
          result.next,
          { idempotencyKey: promoteKey(result.next.postId, result.next.page) },
        );
      }
      return;
    }

    if (job.name === POST_SWEEP_JOB) {
      const { published, expired } = await this.posts.sweep(now, SWEEP_BATCH);
      if (published > 0 || expired > 0) {
        this.log.log(
          `business-post sweep: ${String(published)} published, ${String(expired)} expired ` +
            '(a delayed job was lost — see the queue metrics)',
        );
      }
      return;
    }

    throw new Error(`${BUSINESS_POST_QUEUE} received an unknown job name: ${job.name}`);
  }
}

/** Upserts the sweep's schedule at boot (the `RestaurantSweepScheduler` rule). */
@Injectable()
export class BusinessPostSweepScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(BusinessPostSweepScheduler.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const pattern = await this.config.get('business.post_sweep_cron');
      await this.queues
        .queueFor(BUSINESS_POST_QUEUE)
        .upsertJobScheduler(
          POST_SWEEP_SCHEDULER_ID,
          { pattern, tz: 'UTC' },
          { name: POST_SWEEP_JOB },
        );
      this.logger.log(`business post sweep scheduled "${pattern}" (UTC)`);
    } catch (error) {
      this.logger.error(
        'could not register the business post sweep; it will be retried on the next boot: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}

@Module({
  imports: [BullModule.registerQueue({ name: BUSINESS_POST_QUEUE })],
  providers: [BusinessPostProcessor, BusinessPostSweepScheduler],
})
export class BusinessPostJobsModule {}
