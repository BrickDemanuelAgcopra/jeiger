/**
 * The `gift` queue — PDD §13's "unredeemed gifts follow breakage policy after
 * `gift.expiry_days`", made durable (P76 · `HOME-5`; ADR-084).
 *
 * One job, `gift-sweep`, on a BullMQ job scheduler (`gift.expiry_sweep_cron`,
 * hourly by default). It settles active gifts past their expiry a batch at a
 * time — each under its own row lock, the breakage policy of the region it
 * was bought in deciding refund or retain — and re-enqueues itself while a
 * batch comes back full (the `WalletSweepProcessor` shape).
 *
 * **Not on the correctness path.** Reveal, redeem and cancel each settle an
 * overdue gift first under its lock, so an expired code can never be
 * redeemed whether or not this ever runs. What the sweep maintains is that an
 * untouched gift's sender is refunded (or its breakage booked) near the moment
 * it expired rather than whenever somebody next looks.
 *
 * Registered by `CommerceModule.forRoot({ processors: true })` alone, so only
 * `api-worker` creates the schedule it drains.
 */

import { Processor } from '@nestjs/bullmq';
import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job } from 'bullmq';

import { JeigerWorkerHost } from '../../../infra/queue/base.processor.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { GiftService } from './gift.service.js';

export const GIFT_QUEUE = 'gift';
export const GIFT_SWEEP_JOB = 'gift-sweep';
export const GIFT_SWEEP_SCHEDULER_ID = 'gift-sweep:v1';

export interface GiftSweepResult {
  readonly settled: number;
  readonly more: boolean;
}

@Injectable()
@Processor(GIFT_QUEUE)
export class GiftSweepProcessor extends JeigerWorkerHost<undefined, GiftSweepResult> {
  protected readonly queue = GIFT_QUEUE;

  constructor(
    queues: QueueService,
    private readonly gifts: GiftService,
    private readonly config: ConfigStore,
  ) {
    super(queues);
  }

  protected async handle(job: Job<undefined>): Promise<GiftSweepResult> {
    if (job.name !== GIFT_SWEEP_JOB) {
      // A job name this worker does not know is a producer bug: fail it (P48).
      throw new Error(`${GIFT_QUEUE} received an unknown job name: ${job.name}`);
    }
    const batchSize = await this.config.get('gift.expiry_sweep_batch_size');
    const settled = await this.gifts.settleDue(new Date(), batchSize);
    const more = settled >= batchSize;
    if (more) {
      const minute = Math.floor(Date.now() / 60_000);
      await this.queues.add(GIFT_QUEUE, GIFT_SWEEP_JOB, undefined, {
        idempotencyKey: `${GIFT_SWEEP_JOB}:${minute}`,
      });
    }
    this.logger.log(
      `gift sweep: settled ${settled} expired gift(s)${more ? ', more to come' : ''}`,
    );
    return { settled, more };
  }
}

/** Upserts the sweep's schedule at boot; a failure is logged, never fatal (the `QuotaScheduler` rule). */
@Injectable()
export class GiftSweepScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(GiftSweepScheduler.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const pattern = await this.config.get('gift.expiry_sweep_cron');
      await this.queues
        .queueFor(GIFT_QUEUE)
        .upsertJobScheduler(
          GIFT_SWEEP_SCHEDULER_ID,
          { pattern, tz: 'UTC' },
          { name: GIFT_SWEEP_JOB },
        );
      this.logger.log(`gift breakage sweep scheduled "${pattern}" (UTC)`);
    } catch (error) {
      this.logger.error(
        'could not register the gift sweep; it will be retried on the next boot: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
