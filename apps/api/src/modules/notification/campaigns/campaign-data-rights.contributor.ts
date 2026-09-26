/**
 * `AUTH-6` for platform campaigns (P90d). A campaign is the platform's
 * message, not the operator's: erasing the operator who pressed Send detaches
 * them (`sent_by` → `NULL`) and leaves the campaign and its counts. No table
 * here names a recipient, so there is nothing about a recipient to erase —
 * their consent is `notification_preferences`, erased with the rest of the
 * notification module's rows.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { CampaignStore } from './campaign.store.js';

export interface CampaignExportSection {
  readonly sent: readonly {
    readonly id: string;
    readonly title: string;
    readonly place: string;
    readonly sentAt: string;
  }[];
}

@Injectable()
export class CampaignDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly store: CampaignStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'marketing_campaigns',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  async erase(userId: string): Promise<ErasureOutcome> {
    const detached = await this.store.transaction(async (manager) =>
      this.store.detachSender(userId, manager),
    );
    return { removed: { postgres: 0 }, retained: { postgres: detached } };
  }

  async exportFor(userId: string): Promise<CampaignExportSection> {
    const rows = await this.store.sentBy(userId);
    return {
      sent: rows.map((row) => ({
        id: row.id,
        title: row.title,
        place: row.placeName,
        sentAt: row.createdAt.toISOString(),
      })),
    };
  }
}
