/** The `marketing` queue's worker (P90d): `api-worker` only. See `campaign.module.ts`. */

import { BullModule, Processor } from '@nestjs/bullmq';
import { Logger, Module } from '@nestjs/common';
import type { Job } from 'bullmq';

import { isFinalAttempt, JeigerWorkerHost } from '../../../infra/queue/base.processor.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { marketingFanoutKey } from '@jeiger/contracts';
import { MARKETING_FANOUT_JOB, MARKETING_QUEUE, type MarketingFanoutJob } from './campaign.jobs.js';
import { CampaignModule } from './campaign.module.js';
import { MarketingCampaignService } from './campaign.service.js';

@Processor(MARKETING_QUEUE)
export class MarketingCampaignProcessor extends JeigerWorkerHost<MarketingFanoutJob | undefined> {
  protected readonly queue = MARKETING_QUEUE;
  private readonly log = new Logger(MarketingCampaignProcessor.name);

  constructor(
    private readonly campaigns: MarketingCampaignService,
    queues: QueueService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<MarketingFanoutJob | undefined>): Promise<void> {
    // A shared queue's worker fails a job name it does not know (P48).
    if (job.name !== MARKETING_FANOUT_JOB || job.data === undefined) {
      throw new Error(`${MARKETING_QUEUE} received an unknown job name: ${job.name}`);
    }
    const data = job.data;
    try {
      const result = await this.campaigns.fanOutPage(data, new Date());
      this.log.debug(
        `campaign ${data.campaignId} page ${String(data.page)}: ${String(result.addressed)} addressed`,
      );
      if (result.next !== null) {
        await this.queues.add<MarketingFanoutJob>(
          MARKETING_QUEUE,
          MARKETING_FANOUT_JOB,
          result.next,
          {
            idempotencyKey: marketingFanoutKey(result.next.campaignId, result.next.page),
          },
        );
      }
    } catch (error) {
      if (isFinalAttempt(job, error)) {
        try {
          await this.campaigns.markFailed(data.campaignId, new Date());
        } catch (markError) {
          this.log.error(
            `could not mark campaign ${data.campaignId} failed: ${
              markError instanceof Error ? markError.message : String(markError)
            }`,
          );
        }
      }
      throw error;
    }
  }
}

@Module({
  imports: [CampaignModule, BullModule.registerQueue({ name: MARKETING_QUEUE })],
  providers: [MarketingCampaignProcessor],
})
export class CampaignJobsModule {}
