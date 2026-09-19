/**
 * The two instants a settlement is due at, mirrored into BullMQ (P77 ·
 * `CS-8`; PDD §13 "at the configured charge time"; ADR-085).
 *
 * A deadline is a column (`charge_due_at`, `payout_due_at`); these jobs are its
 * mirror (CLAUDE.md, P58). Each job **carries the instant it was scheduled
 * for** and the service re-checks it under the settlement's lock, so a job
 * left behind by a rescheduled event does nothing, and the job id is keyed on
 * the instant, so scheduling the same instant twice enqueues once. The sweep
 * (`settlement-sweep`) re-drives anything a lost job would have done.
 *
 * Everything else a settlement waits for — a saved-card retry, a reminder,
 * the payment window closing — is a column the sweep reads
 * (`next_retry_at`, `next_reminder_at`, `pay_by`), at the sweep's cadence.
 */

import { Injectable, Logger } from '@nestjs/common';

import { QueueService } from '../../../infra/queue/queue.service.js';

export const SETTLEMENT_QUEUE = 'settlement';
export const SETTLEMENT_CHARGE_JOB = 'settlement-charge';
export const SETTLEMENT_PAYOUT_JOB = 'settlement-payout';
export const SETTLEMENT_SWEEP_JOB = 'settlement-sweep';

export interface SettlementDueJob {
  readonly settlementId: string;
  /** The instant, in epoch milliseconds, this job was scheduled for. */
  readonly dueAt: number;
}

@Injectable()
export class SettlementScheduler {
  private readonly logger = new Logger(SettlementScheduler.name);

  constructor(private readonly queues: QueueService) {}

  /** Ask for the charges at `dueAt`. Never throws: the sweep is the backstop. */
  async charge(settlementId: string, dueAt: Date, now = new Date()): Promise<void> {
    await this.enqueue(SETTLEMENT_CHARGE_JOB, settlementId, dueAt, now);
  }

  /** Pay the venue at `dueAt`. Never throws. */
  async payout(settlementId: string, dueAt: Date, now = new Date()): Promise<void> {
    await this.enqueue(SETTLEMENT_PAYOUT_JOB, settlementId, dueAt, now);
  }

  private async enqueue(name: string, settlementId: string, dueAt: Date, now: Date): Promise<void> {
    const job: SettlementDueJob = { settlementId, dueAt: dueAt.getTime() };
    try {
      await this.queues.add(SETTLEMENT_QUEUE, name, job, {
        delay: Math.max(0, dueAt.getTime() - now.getTime()),
        idempotencyKey: `${name}:${settlementId}:${job.dueAt}`,
      });
    } catch (error) {
      this.logger.error(
        `could not schedule ${name} for settlement ${settlementId}; the sweep will: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
