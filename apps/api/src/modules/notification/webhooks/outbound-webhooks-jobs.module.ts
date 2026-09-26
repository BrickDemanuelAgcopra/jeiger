/**
 * The `webhooks` queue (P91c · `INT-1`; ADR-120), drained by `api-worker`
 * alone, and the bus listener that fills it.
 *
 * - `webhook-deliver` — one attempt at one delivery, carrying the instant it
 *   was scheduled for; a receiver's failure is recorded and rescheduled, never
 *   thrown, so BullMQ's retries are only for JEIGER's own failures.
 * - `webhook-sweep` (`webhooks.sweep_cron`) — re-enqueue what a lost job left
 *   pending, prune finished deliveries.
 *
 * A job name this worker does not know fails (P48).
 */

import { BullModule, Processor } from '@nestjs/bullmq';
import { Injectable, Logger, Module, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job } from 'bullmq';

import { JeigerWorkerHost } from '../../../infra/queue/base.processor.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { OutboundWebhooksDataModule } from './outbound-webhooks-data.module.js';
import {
  WEBHOOK_DELIVER_JOB,
  WEBHOOK_SWEEP_JOB,
  WEBHOOK_SWEEP_SCHEDULER_ID,
  WEBHOOKS_QUEUE,
  type WebhookDeliverJob,
} from './webhook.constants.js';
import { WebhookDeliveryService } from './webhook-delivery.service.js';
import { WebhookFanoutListener } from './webhook-fanout.listener.js';

export interface WebhookJobResult {
  readonly job: string;
  readonly outcome: string;
}

@Injectable()
@Processor(WEBHOOKS_QUEUE)
export class WebhookProcessor extends JeigerWorkerHost<
  WebhookDeliverJob | undefined,
  WebhookJobResult
> {
  protected readonly queue = WEBHOOKS_QUEUE;

  constructor(
    queues: QueueService,
    private readonly deliveries: WebhookDeliveryService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<WebhookDeliverJob | undefined>): Promise<WebhookJobResult> {
    if (job.name === WEBHOOK_DELIVER_JOB && job.data !== undefined) {
      const result = await this.deliveries.attempt(job.data.deliveryId, new Date(job.data.dueAt));
      return { job: job.name, outcome: result.outcome };
    }
    if (job.name === WEBHOOK_SWEEP_JOB) {
      const result = await this.deliveries.sweep();
      return {
        job: job.name,
        outcome: `requeued ${String(result.requeued)}, pruned ${String(result.pruned)}`,
      };
    }
    throw new Error(`${WEBHOOKS_QUEUE} received an unknown job name: ${job.name}`);
  }
}

@Injectable()
export class WebhookSweepScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(WebhookSweepScheduler.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const pattern = await this.config.get('webhooks.sweep_cron');
      await this.queues
        .queueFor(WEBHOOKS_QUEUE)
        .upsertJobScheduler(
          WEBHOOK_SWEEP_SCHEDULER_ID,
          { pattern, tz: 'UTC' },
          { name: WEBHOOK_SWEEP_JOB },
        );
      this.logger.log(`${WEBHOOK_SWEEP_JOB} scheduled "${pattern}" (UTC)`);
    } catch (error) {
      this.logger.error(
        `could not register ${WEBHOOK_SWEEP_JOB}; it will be retried on the next boot: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}

@Module({
  imports: [OutboundWebhooksDataModule, BullModule.registerQueue({ name: WEBHOOKS_QUEUE })],
  providers: [
    WebhookDeliveryService,
    WebhookFanoutListener,
    WebhookProcessor,
    WebhookSweepScheduler,
  ],
})
export class OutboundWebhooksJobsModule {}
