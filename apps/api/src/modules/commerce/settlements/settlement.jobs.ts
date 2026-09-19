/**
 * The `settlement` queue (P77 · `CS-8`, `PAY-3`; PDD §13 "a settlement job …
 * at the configured charge time"; ADR-085).
 *
 * Three jobs:
 *
 * - `settlement-charge` `{ settlementId, dueAt }` — the charge time arrived;
 * - `settlement-payout` `{ settlementId, dueAt }` — the event ended, pay the venue;
 * - `settlement-sweep` — on a job scheduler (`settlement.sweep_cron`): re-drives
 *   every overdue charge time and payout, the saved-card retries, the
 *   reminders, the payment windows, and a hold whose venue can now be paid;
 *   re-enqueues itself while a batch comes back full.
 *
 * Every job carries the instant it was scheduled for, and the services
 * re-check it under the settlement's lock (`SettlementScheduler`). Registered by
 * `CommerceModule.forRoot({ processors: true })` alone, so only `api-worker`
 * drains it; `api-core` only enqueues.
 */

import { Processor } from '@nestjs/bullmq';
import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job } from 'bullmq';

import { JeigerWorkerHost } from '../../../infra/queue/base.processor.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { SettlementPayoutService } from './settlement-payout.service.js';
import {
  SETTLEMENT_CHARGE_JOB,
  SETTLEMENT_PAYOUT_JOB,
  SETTLEMENT_QUEUE,
  SETTLEMENT_SWEEP_JOB,
  type SettlementDueJob,
} from './settlement-scheduler.js';
import { SettlementService } from './settlement.service.js';

export const SETTLEMENT_SWEEP_SCHEDULER_ID = 'settlement-sweep:v1';

@Injectable()
@Processor(SETTLEMENT_QUEUE)
export class SettlementProcessor extends JeigerWorkerHost<SettlementDueJob | undefined, unknown> {
  protected readonly queue = SETTLEMENT_QUEUE;

  constructor(
    queues: QueueService,
    private readonly settlements: SettlementService,
    private readonly payouts: SettlementPayoutService,
    private readonly config: ConfigStore,
  ) {
    super(queues);
  }

  protected async handle(job: Job<SettlementDueJob | undefined>): Promise<unknown> {
    const now = new Date();
    switch (job.name) {
      case SETTLEMENT_CHARGE_JOB: {
        const due = dueOf(job);
        await this.settlements.chargeDue(due.settlementId, due.dueAt, now);
        return { done: true };
      }
      case SETTLEMENT_PAYOUT_JOB: {
        const due = dueOf(job);
        await this.payouts.payoutDue(due.settlementId, due.dueAt, now);
        return { done: true };
      }
      case SETTLEMENT_SWEEP_JOB:
        return this.sweep(now);
      default:
        // A job name this worker does not know is a producer bug: fail it (P48).
        throw new Error(`${SETTLEMENT_QUEUE} received an unknown job name: ${job.name}`);
    }
  }

  private async sweep(now: Date): Promise<{ readonly touched: number; readonly more: boolean }> {
    const batch = await this.config.get('settlement.sweep_batch_size');
    let touched = await this.settlements.sweep(now, batch);
    // The payouts the collection side does not reach.
    touched += await this.payouts.sweep(now, batch);
    const more = touched >= batch;
    if (more) {
      const minute = Math.floor(now.getTime() / 60_000);
      await this.queues.add(SETTLEMENT_QUEUE, SETTLEMENT_SWEEP_JOB, undefined, {
        idempotencyKey: `${SETTLEMENT_SWEEP_JOB}:${minute}`,
      });
    }
    this.logger.log(`settlement sweep: ${touched} item(s)${more ? ', more to come' : ''}`);
    return { touched, more };
  }
}

function dueOf(job: Job<SettlementDueJob | undefined>): SettlementDueJob {
  if (job.data === undefined) throw new Error(`${job.name} carries no settlement`);
  return job.data;
}

/** Upserts the sweep's schedule at boot; a failure is logged, never fatal. */
@Injectable()
export class SettlementSweepScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(SettlementSweepScheduler.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const pattern = await this.config.get('settlement.sweep_cron');
      await this.queues
        .queueFor(SETTLEMENT_QUEUE)
        .upsertJobScheduler(
          SETTLEMENT_SWEEP_SCHEDULER_ID,
          { pattern, tz: 'UTC' },
          { name: SETTLEMENT_SWEEP_JOB },
        );
      this.logger.log(`settlement sweep scheduled "${pattern}" (UTC)`);
    } catch (error) {
      this.logger.error(
        'could not register the settlement sweep; it will be retried on the next boot: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
