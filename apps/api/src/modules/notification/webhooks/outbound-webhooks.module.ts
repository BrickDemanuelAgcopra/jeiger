/**
 * Outbound webhooks' routes (P91c · `INT-1`; ADR-120) — `api-core`. The
 * business's (`/businesses/:businessId/developer/webhooks`), an organization's
 * data feeds (`/organizations/:organizationId/developer/webhooks`, P101b) and the console's
 * (`/admin/integrations/webhooks`). Deliveries are `OutboundWebhooksJobsModule`'s,
 * in `api-worker`; a redelivery from here only enqueues.
 */

import { Module } from '@nestjs/common';

import { AdminWebhooksController } from './admin-webhooks.controller.js';
import { BusinessWebhooksController } from './business-webhooks.controller.js';
import { OrganizationWebhooksController } from './organization-webhooks.controller.js';
import { OutboundWebhooksDataModule } from './outbound-webhooks-data.module.js';
import { WebhookEndpointService } from './webhook-endpoint.service.js';

@Module({
  imports: [OutboundWebhooksDataModule],
  controllers: [
    BusinessWebhooksController,
    OrganizationWebhooksController,
    AdminWebhooksController,
  ],
  providers: [WebhookEndpointService],
})
export class OutboundWebhooksModule {}
