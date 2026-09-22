/**
 * The `verification` and `trust-detection` workers (P70 · `VER-1`, P85b ·
 * `TS-3`).
 *
 * Imported by `api-worker.module.ts` alone — the `EventJobsModule`
 * arrangement: `TrustModule` is in every process that serves or erases, and the
 * processors must not be. `BullModule.registerQueue` here is what makes
 * `@Processor()` an actual BullMQ worker; without it every selfie waits in
 * `processing` for ever and nothing says so (CLAUDE.md, Notifications).
 *
 * A job name a worker does not know is a **failure**, not a silent success —
 * the rule P48 established for a shared queue.
 *
 * `TrustModule` itself still has no `forRoot()` and no processors of its own,
 * which is the invariant its header states. This file is the escape hatch that
 * keeps it true.
 */

import { BullModule, Processor } from '@nestjs/bullmq';
import { Injectable, Logger, Module, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job } from 'bullmq';

import { JeigerWorkerHost } from '../../infra/queue/base.processor.js';
import { QueueService } from '../../infra/queue/queue.service.js';
import { ConfigStore } from '../config/config-store.service.js';
import { DeceptionService } from './detections/deception.service.js';
import {
  DECEPTION_SCAN_JOB,
  DECEPTION_SCAN_SCHEDULER_ID,
  TRUST_DETECTION_QUEUE,
} from './detections/detection.jobs.js';
import { PersonVerificationService } from './verification/person-verification.service.js';
import {
  PHOTO_COMPARE_JOB,
  VERIFICATION_QUEUE,
  type PhotoCompareJob,
} from './verification/verification.jobs.js';

@Injectable()
@Processor(VERIFICATION_QUEUE)
export class VerificationProcessor extends JeigerWorkerHost<PhotoCompareJob | undefined> {
  protected readonly queue = VERIFICATION_QUEUE;
  private readonly log = new Logger(VerificationProcessor.name);

  constructor(
    queues: QueueService,
    private readonly verification: PersonVerificationService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<PhotoCompareJob | undefined>): Promise<void> {
    if (job.name === PHOTO_COMPARE_JOB && job.data !== undefined) {
      const outcome = await this.verification.compare(job.data);
      this.log.debug(`photo compare ${job.id ?? '?'}: ${outcome}`);
      return;
    }
    throw new Error(`${VERIFICATION_QUEUE} received an unknown job name: ${job.name}`);
  }
}

/**
 * The Deception Detector's nightly pass (`TS-3`).
 *
 * `DeceptionService.scan` never throws for one account it could not score, so a
 * retry here is for the things that would take the whole pass down — an
 * unreachable database, a config store that would not answer. A repeated pass
 * is harmless: `trust_detections`' per-day UNIQUE means the second one records
 * nothing and therefore files nothing.
 */
@Injectable()
@Processor(TRUST_DETECTION_QUEUE)
export class TrustDetectionProcessor extends JeigerWorkerHost<undefined> {
  protected readonly queue = TRUST_DETECTION_QUEUE;
  private readonly log = new Logger(TrustDetectionProcessor.name);

  constructor(
    queues: QueueService,
    private readonly deception: DeceptionService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<undefined>): Promise<void> {
    if (job.name === DECEPTION_SCAN_JOB) {
      const summary = await this.deception.scan();
      this.log.log(
        `deception scan: scored ${String(summary.scored)}, ${String(summary.findings)} finding(s), ${String(summary.filed)} filed`,
      );
      return;
    }
    throw new Error(`${TRUST_DETECTION_QUEUE} received an unknown job name: ${job.name}`);
  }
}

/** One repeatable job, upserted at boot from `trust.deception_scan_cron`. */
@Injectable()
export class TrustJobsScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(TrustJobsScheduler.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const cron = await this.config.get('trust.deception_scan_cron');
      await this.queues
        .queueFor(TRUST_DETECTION_QUEUE)
        .upsertJobScheduler(
          DECEPTION_SCAN_SCHEDULER_ID,
          { pattern: cron, tz: 'UTC' },
          { name: DECEPTION_SCAN_JOB },
        );
      this.logger.log(`deception scan scheduled "${cron}" (UTC)`);
    } catch (error) {
      this.logger.error(
        'could not register the deception scan schedule; it will be retried on the next boot: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}

@Module({
  imports: [
    BullModule.registerQueue({ name: VERIFICATION_QUEUE }),
    BullModule.registerQueue({ name: TRUST_DETECTION_QUEUE }),
  ],
  providers: [VerificationProcessor, TrustDetectionProcessor, TrustJobsScheduler],
})
export class TrustJobsModule {}
