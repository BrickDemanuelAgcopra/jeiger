/**
 * Platform campaigns (P90d · TASK-090d), split along the deployables like
 * broadcasts: this module (routes, service, store, erasure contributor) is in
 * `api-core` and `api-worker`, `CampaignJobsModule` (the `marketing` queue's
 * processor) in `api-worker` alone. **Never in `notification-worker`**: the
 * fan-out asks identity's `ACCOUNT_CONTACTS` for verified addresses, and that
 * process holds no PII key material.
 */

import { Module } from '@nestjs/common';

import { CampaignDataRightsContributor } from './campaign-data-rights.contributor.js';
import { MarketingCampaignService } from './campaign.service.js';
import { CampaignStore } from './campaign.store.js';
import { AdminCampaignsController } from './campaigns.controller.js';

@Module({
  controllers: [AdminCampaignsController],
  providers: [CampaignStore, MarketingCampaignService, CampaignDataRightsContributor],
  exports: [MarketingCampaignService],
})
export class CampaignModule {}
