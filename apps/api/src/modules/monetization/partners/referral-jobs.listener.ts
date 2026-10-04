/**
 * `service_lead.updated` → a referred job (TASK-106a · `MON-3`).
 *
 * Registered only in `api-worker` (`PartnersJobsModule`): a consumer group is
 * shared by class across processes, and the worker is where the facts the
 * decision needs (`BUSINESS_LEADS`, the listing's categories) are composed.
 * A throw is redelivered; every "no" is logged at debug and acknowledged.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { ReferralJobsService, type JobOpening } from './referral-jobs.service.js';

@Injectable()
export class ReferralJobsListener {
  private readonly logger = new Logger(ReferralJobsListener.name);

  constructor(private readonly jobs: ReferralJobsService) {}

  @OnDomainEvent('service_lead.updated')
  async onServiceLead(envelope: DomainEventEnvelope): Promise<JobOpening> {
    const opening = await this.jobs.openFromLeadEvent(envelope);
    if (opening.outcome === 'opened') {
      this.logger.log(`referred job ${opening.job.id} opened for lead ${opening.job.leadId}`);
    } else if (opening.why !== 'not_won') {
      this.logger.debug(`lead event ${envelope.id}: no referred job (${opening.why})`);
    }
    return opening;
  }
}
