/**
 * The ads queue (P79): two scheduled jobs, drained by `api-worker` alone.
 *
 * - `ads-flush` (`ads.flush_cron`, minutely) — copy the Redis counters into
 *   `ad_daily_stats`, and close every campaign whose window has ended;
 * - `ads-billing` (`ads.billing_cron`, daily) — (P106e) ingest yesterday's
 *   syndicated delivery from each network first, so (TASK-106k) tonight's
 *   invoice bills it; then invoice and charge each advertiser's completed
 *   days of auction spend, email sends and syndicated gross; then (P101c) end
 *   the enterprise contracts whose term is over, raise each contract's
 *   invoice under its terms and charge the ones that have fallen due; then
 *   (P101d) release the call-tracking numbers of campaigns that have ended.
 *
 * The flush also runs the syndication sweep (P106e): each opted-in, live
 * campaign is carried to the active networks and the rest are withdrawn.
 *
 * The gift-sweep shape: a scheduler upserts the job at boot, a failure to do so
 * is logged and retried on the next boot, and a job name this worker does not
 * know is a producer bug that fails (P48).
 */

import { Processor } from '@nestjs/bullmq';
import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job } from 'bullmq';

import { JeigerWorkerHost } from '../../infra/queue/base.processor.js';
import { QueueService } from '../../infra/queue/queue.service.js';
import { ConfigStore } from '../config/config-store.service.js';
import {
  ADS_BILLING_JOB,
  ADS_BILLING_SCHEDULER_ID,
  ADS_FLUSH_JOB,
  ADS_FLUSH_SCHEDULER_ID,
  ADS_QUEUE,
  FLUSH_BATCH,
} from './ads.constants.js';
import { CallTrackingService } from './attribution/call-tracking.service.js';
import { AdInvoiceService } from './billing/ad-invoice.service.js';
import { AdContractService } from './enterprise/ad-contract.service.js';
import { EnterpriseInvoiceService } from './enterprise/enterprise-invoice.service.js';
import { CampaignService } from './campaigns/campaign.service.js';
import { AdStatsService } from './stats/ad-stats.service.js';
import { SyndicationService } from './syndication/syndication.service.js';

export interface AdsJobResult {
  readonly job: string;
  readonly count: number;
}

@Injectable()
@Processor(ADS_QUEUE)
export class AdsProcessor extends JeigerWorkerHost<undefined, AdsJobResult> {
  protected readonly queue = ADS_QUEUE;

  constructor(
    queues: QueueService,
    private readonly stats: AdStatsService,
    private readonly campaigns: CampaignService,
    private readonly invoices: AdInvoiceService,
    private readonly contracts: AdContractService,
    private readonly enterpriseInvoices: EnterpriseInvoiceService,
    private readonly calls: CallTrackingService,
    private readonly syndication: SyndicationService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<undefined>): Promise<AdsJobResult> {
    const now = new Date();
    if (job.name === ADS_FLUSH_JOB) {
      const flushed = await this.stats.flush(FLUSH_BATCH);
      const completed = await this.campaigns.completeDue(now, FLUSH_BATCH);
      // P106e · carry opted-in live campaigns to the networks, withdraw the rest.
      // Its failure is logged, never the flush's: the counters must still be copied.
      const syndicated = await this.syndication.sweep(now, FLUSH_BATCH).catch((error: unknown) => {
        this.logger.error(`syndication sweep failed: ${errorText(error)}`);
        return { synced: 0, withdrawn: 0, failed: 0 };
      });
      if (flushed.more) {
        await this.queues.add(ADS_QUEUE, ADS_FLUSH_JOB, undefined, {
          idempotencyKey: `${ADS_FLUSH_JOB}:more:${Math.floor(now.getTime() / 1000)}`,
        });
      }
      return {
        job: job.name,
        count: flushed.flushed + completed + syndicated.synced + syndicated.withdrawn,
      };
    }
    if (job.name === ADS_BILLING_JOB) {
      // Copy the last counters first, so the invoice sees the whole of yesterday.
      let more = true;
      while (more) {
        // oxlint-disable-next-line no-await-in-loop -- drain the dirty set before billing.
        more = (await this.stats.flush(FLUSH_BATCH)).more;
      }
      // P106e · yesterday's syndicated delivery, and each network's share of it —
      // before the invoices, so they bill it (TASK-106k); a failure is logged and
      // never stops the money.
      await this.syndication.ingest(now).catch((error: unknown) => {
        this.logger.error(`syndication ingest failed: ${errorText(error)}`);
      });
      // TASK-318 · first the declined cards whose retry is due, then the new days.
      const retried = await this.invoices.retryDue(now);
      const result = await this.invoices.run(now);
      // P101c · a contract past its term ends first, so its last campaigns stop;
      // its invoices are still raised, because ending never forgives spend.
      await this.contracts.endPastTerm(now, FLUSH_BATCH);
      const enterprise = await this.enterpriseInvoices.run(now);
      // P101d · a number nobody can be shown any more is a monthly bill for nothing.
      await this.calls.releaseEnded(FLUSH_BATCH);
      return { job: job.name, count: retried.retried + result.invoices + enterprise.invoices };
    }
    throw new Error(`${ADS_QUEUE} received an unknown job name: ${job.name}`);
  }
}

@Injectable()
export class AdsScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(AdsScheduler.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.schedule(ADS_FLUSH_SCHEDULER_ID, ADS_FLUSH_JOB, 'ads.flush_cron');
    await this.schedule(ADS_BILLING_SCHEDULER_ID, ADS_BILLING_JOB, 'ads.billing_cron');
  }

  private async schedule(
    id: string,
    name: string,
    key: 'ads.flush_cron' | 'ads.billing_cron',
  ): Promise<void> {
    try {
      const pattern = await this.config.get(key);
      await this.queues
        .queueFor(ADS_QUEUE)
        .upsertJobScheduler(id, { pattern, tz: 'UTC' }, { name });
      this.logger.log(`${name} scheduled "${pattern}" (UTC)`);
    } catch (error) {
      this.logger.error(
        `could not register ${name}; it will be retried on the next boot: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
