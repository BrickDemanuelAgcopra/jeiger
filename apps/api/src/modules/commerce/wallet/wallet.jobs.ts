/**
 * The `wallet` queue — feature map §29's "credit expiry" made durable
 * (P68 · `PAY-2`; ADR-076 §4).
 *
 * One job, `wallet-sweep`, on a BullMQ job scheduler (`wallet.expiry_sweep_cron`,
 * hourly by default). It settles expiry for wallets that hold a lot past its
 * `expires_at` with credit left, a batch at a time, and re-enqueues itself
 * while a batch comes back full — the `QuotaProcessor` shape.
 *
 * **Not on the correctness path.** Every spend, release, purchase and wallet
 * read settles expiry first under the wallet lock, so an expired credit can
 * never be spent whether or not this ever runs. What the sweep maintains is
 * the ledger's agreement with the clock for wallets nobody touches, which is
 * what an operator reading the ledger — and the reconciliation — expect.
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
import { WalletService } from './wallet.service.js';

export const WALLET_QUEUE = 'wallet';
export const WALLET_SWEEP_JOB = 'wallet-sweep';
export const WALLET_SWEEP_SCHEDULER_ID = 'wallet-sweep:v1';

export interface WalletSweepResult {
  readonly processed: number;
  readonly more: boolean;
}

@Injectable()
@Processor(WALLET_QUEUE)
export class WalletSweepProcessor extends JeigerWorkerHost<undefined, WalletSweepResult> {
  protected readonly queue = WALLET_QUEUE;

  constructor(
    queues: QueueService,
    private readonly wallet: WalletService,
    private readonly config: ConfigStore,
  ) {
    super(queues);
  }

  protected async handle(job: Job<undefined>): Promise<WalletSweepResult> {
    if (job.name !== WALLET_SWEEP_JOB) {
      // A job name this worker does not know is a producer bug: fail it (P48).
      throw new Error(`${WALLET_QUEUE} received an unknown job name: ${job.name}`);
    }
    const batchSize = await this.config.get('wallet.expiry_sweep_batch_size');
    const processed = await this.wallet.settleDue(new Date(), batchSize);
    const more = processed >= batchSize;
    if (more) {
      const minute = Math.floor(Date.now() / 60_000);
      await this.queues.add(WALLET_QUEUE, WALLET_SWEEP_JOB, undefined, {
        idempotencyKey: `${WALLET_SWEEP_JOB}:${minute}`,
      });
    }
    this.logger.log(`wallet sweep: settled ${processed} wallet(s)${more ? ', more to come' : ''}`);
    return { processed, more };
  }
}

/** Upserts the sweep's schedule at boot; a failure is logged, never fatal (the `QuotaScheduler` rule). */
@Injectable()
export class WalletSweepScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(WalletSweepScheduler.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const pattern = await this.config.get('wallet.expiry_sweep_cron');
      await this.queues
        .queueFor(WALLET_QUEUE)
        .upsertJobScheduler(
          WALLET_SWEEP_SCHEDULER_ID,
          { pattern, tz: 'UTC' },
          { name: WALLET_SWEEP_JOB },
        );
      this.logger.log(`wallet expiry sweep scheduled "${pattern}" (UTC)`);
    } catch (error) {
      this.logger.error(
        'could not register the wallet sweep; it will be retried on the next boot: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
