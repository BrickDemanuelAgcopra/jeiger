/**
 * `AUTH-6` for outbound webhooks: `webhook_endpoints.created_by`/`updated_by`
 * name whoever registered or last changed an endpoint. The endpoint is the
 * business's (or the platform's), so erasure forgets the person and keeps the
 * row; the export lists what they registered. A delivery's payload names a
 * business and its records, never a person (`WEBHOOK_TOPIC_RULES`).
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { WebhookStore } from './webhook.store.js';

@Injectable()
export class WebhookDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly store: WebhookStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'outbound_webhooks',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    const detached = await this.store.detachActor(userId);
    return { removed: {}, retained: { webhook_endpoint_actor_references: detached } };
  }

  private async exportFor(userId: string): Promise<Record<string, unknown>> {
    const rows = await this.store.createdBy(userId);
    return {
      endpointsRegistered: rows.map((row) => ({
        id: row.id,
        ownerType: row.ownerType,
        businessId: row.businessId,
        url: row.url,
        createdAt: row.createdAt.toISOString(),
      })),
    };
  }
}
