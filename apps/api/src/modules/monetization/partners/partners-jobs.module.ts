/**
 * The Certified Partner Program's event consumer, for `api-worker` alone
 * (TASK-106a). It imports `PartnersModule` — static, so the instance is the
 * one the root already built — and adds the `service_lead.updated` listener.
 */

import { Module } from '@nestjs/common';

import { PartnersModule } from './partners.module.js';
import { ReferralJobsListener } from './referral-jobs.listener.js';

@Module({
  imports: [PartnersModule],
  providers: [ReferralJobsListener],
})
export class PartnersJobsModule {}
