/**
 * The content module's background work (`REV-2`, `REV-3`; P85c · TASK-085c) —
 * imported only by `api-worker.module.ts`, the `GroupJobsModule` arrangement:
 * `ContentModule` is in `api-core`, `api-worker` and `indexer`, and a
 * `@Processor()` in it would make all three drain the queue.
 *
 * | queue | job | schedule |
 * |---|---|---|
 * | `review-recognition` | `nightly` | `review.recognition_cron` |
 *
 * One job with two steps rather than two jobs, because they are one nightly
 * pass over the same table and their order is fixed: recognition first (it
 * reads `recommended`, which nothing in this pass writes), then the day's pick.
 * A failure in the first does not skip the second — a badge run that could not
 * finish is not a reason for nobody to have a Review of the Day.
 *
 * A shared queue's worker **fails** a job name it does not know rather than
 * completing it (the P48 rule), and a failure to register the schedule is
 * logged and does not stop boot.
 */

import { BullModule, Processor } from '@nestjs/bullmq';
import { Injectable, Logger, Module, type OnApplicationBootstrap } from '@nestjs/common';
import { UnrecoverableError, type Job } from 'bullmq';

import { JeigerWorkerHost } from '../../infra/queue/base.processor.js';
import { QueueService } from '../../infra/queue/queue.service.js';
import { ConfigStore } from '../config/config-store.service.js';
import { ReviewOfTheDayService } from './reviews/recognition/review-of-the-day.service.js';
import { ReviewRecognitionService } from './reviews/recognition/review-recognition.service.js';

export const REVIEW_RECOGNITION_QUEUE = 'review-recognition' as const;
export const REVIEW_RECOGNITION_JOB = 'nightly';
const RECOGNITION_SCHEDULER_ID = 'review-recognition-nightly:v1';

@Injectable()
@Processor(REVIEW_RECOGNITION_QUEUE)
export class ReviewRecognitionProcessor extends JeigerWorkerHost<unknown, unknown> {
  protected readonly queue = REVIEW_RECOGNITION_QUEUE;

  private readonly log = new Logger(ReviewRecognitionProcessor.name);

  constructor(
    queues: QueueService,
    private readonly recognition: ReviewRecognitionService,
    private readonly dayReview: ReviewOfTheDayService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<unknown>): Promise<unknown> {
    switch (job.name) {
      case REVIEW_RECOGNITION_JOB: {
        const now = new Date();
        const badges = await this.recognition.recomputeAll(now);
        const picked = await this.dayReview.pick(now);
        this.log.log(
          `review recognition: ${badges.granted} granted, ${badges.revoked} revoked; ` +
            `review of the day ${picked === null ? 'not picked' : picked.review.review.id}`,
        );
        return { badges, reviewOfTheDay: picked?.review.review.id ?? null };
      }
      default: {
        throw new UnrecoverableError(
          `the review-recognition queue has no handler for job "${job.name}"`,
        );
      }
    }
  }
}

@Injectable()
export class ContentJobsScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(ContentJobsScheduler.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const pattern = await this.config.get('review.recognition_cron');
      await this.queues
        .queueFor(REVIEW_RECOGNITION_QUEUE)
        .upsertJobScheduler(
          RECOGNITION_SCHEDULER_ID,
          { pattern, tz: 'UTC' },
          { name: REVIEW_RECOGNITION_JOB },
        );
      this.logger.log(`reviewer recognition scheduled "${pattern}" (UTC)`);
    } catch (error) {
      this.logger.error(
        'could not register the review recognition schedule; it will be retried on the next boot: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}

@Module({
  imports: [BullModule.registerQueue({ name: REVIEW_RECOGNITION_QUEUE })],
  providers: [ReviewRecognitionProcessor, ContentJobsScheduler],
})
export class ContentJobsModule {}
