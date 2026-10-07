/**
 * Data licensing's background work, for `api-worker` alone (TASK-106j): the
 * `data-licensing` queue's one job, `data-licence-billing`
 * (`data_licensing.billing_cron`, hourly): raise each licence's invoices for
 * the periods it owes, charge them off-session, reconcile charges in flight.
 *
 * The partners queue's shape (P106b): the scheduler upserts at boot, a failure
 * to do so is logged and retried on the next boot, and a job name this worker
 * does not know is a producer bug that fails (P48). It provides its own
 * stores rather than importing `DataLicensingModule`, whose routes and
 * sources `api-worker` does not serve.
 */

import { BullModule, Processor } from '@nestjs/bullmq';
import { Injectable, Logger, Module, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job } from 'bullmq';

import { JeigerWorkerHost } from '../../../infra/queue/base.processor.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { DataLicenceBillingStore } from './billing/data-licence-billing.store.js';
import { DataLicenceInvoicesService } from './billing/data-licence-invoices.service.js';
import {
  DATA_LICENCE_BILLING_JOB,
  DATA_LICENCE_BILLING_SCHEDULER_ID,
  DATA_LICENSING_QUEUE,
} from './data-licensing.constants.js';
import { DataLicensingStore } from './data-licensing.store.js';

export interface DataLicensingJobResult {
  readonly job: string;
  readonly count: number;
}

@Injectable()
@Processor(DATA_LICENSING_QUEUE)
export class DataLicensingProcessor extends JeigerWorkerHost<undefined, DataLicensingJobResult> {
  protected readonly queue = DATA_LICENSING_QUEUE;

  constructor(
    queues: QueueService,
    private readonly invoices: DataLicenceInvoicesService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<undefined>): Promise<DataLicensingJobResult> {
    if (job.name === DATA_LICENCE_BILLING_JOB) {
      const result = await this.invoices.run(new Date());
      return { job: job.name, count: result.raised + result.charged + result.reconciled };
    }
    throw new Error(`${DATA_LICENSING_QUEUE} received an unknown job name: ${job.name}`);
  }
}

@Injectable()
export class DataLicensingScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(DataLicensingScheduler.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const pattern = await this.config.get('data_licensing.billing_cron');
      await this.queues
        .queueFor(DATA_LICENSING_QUEUE)
        .upsertJobScheduler(
          DATA_LICENCE_BILLING_SCHEDULER_ID,
          { pattern, tz: 'UTC' },
          { name: DATA_LICENCE_BILLING_JOB },
        );
      this.logger.log(`${DATA_LICENCE_BILLING_JOB} scheduled "${pattern}" (UTC)`);
    } catch (error) {
      this.logger.error(
        `could not register ${DATA_LICENCE_BILLING_JOB}; it will be retried on the next boot: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}

@Module({
  imports: [BullModule.registerQueue({ name: DATA_LICENSING_QUEUE })],
  providers: [
    DataLicensingStore,
    DataLicenceBillingStore,
    DataLicenceInvoicesService,
    DataLicensingProcessor,
    DataLicensingScheduler,
  ],
})
export class DataLicensingJobsModule {}
