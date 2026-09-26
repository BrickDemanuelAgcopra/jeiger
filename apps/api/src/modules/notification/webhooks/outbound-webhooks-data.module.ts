/**
 * Outbound webhooks' store, transport and `AUTH-6` contributor (P91c ·
 * `INT-1`) — imported by `OutboundWebhooksModule` (`api-core`) and
 * `OutboundWebhooksJobsModule` (`api-worker`), so an erasure run in either
 * process reaches `webhook_endpoints`. Static: importing it twice in one root
 * yields one instance.
 */

import { Module } from '@nestjs/common';

import { WebhookDataRightsContributor } from './webhook-data-rights.contributor.js';
import { NodeWebhookTransport, WEBHOOK_TRANSPORT } from './webhook-transport.js';
import { WebhookStore } from './webhook.store.js';

@Module({
  providers: [
    WebhookStore,
    WebhookDataRightsContributor,
    { provide: WEBHOOK_TRANSPORT, useClass: NodeWebhookTransport },
  ],
  exports: [WebhookStore, WEBHOOK_TRANSPORT],
})
export class OutboundWebhooksDataModule {}
