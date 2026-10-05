/**
 * The affiliate program's part of erasure and export (TASK-106c · `AUTH-6`,
 * `AUTH-8`).
 *
 * An account appears as the one who **claimed a click**, as the **buyer** of a
 * conversion, as **the partner itself**, or as the staff member who made a
 * partner, contract or link. Erasure detaches every one of them and keeps the
 * rows (`retained`): a commission is the partner's money, and the fraud review
 * must still see that a purchase was made through a link, just not by whom. A
 * partner that was only the erased account is terminated — it can never be
 * paid again.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { AffiliatesStore } from './affiliates.store.js';

@Injectable()
export class AffiliatesDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly store: AffiliatesStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'affiliates',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    const detached = await this.store.detachAccount(userId);
    return {
      removed: {},
      retained: {
        'affiliate_clicks.user_id': detached.clicks,
        'affiliate_conversions.buyer_user_id': detached.conversions,
        'partners.user_id': detached.partners,
      },
    };
  }

  private async exportFor(userId: string): Promise<Record<string, unknown>> {
    const rows = await this.store.ofAccount(userId);
    return {
      affiliateClicksClaimed: rows.clicks.map((row) => ({
        clickId: row.id,
        clickedAt: row.clickedAt.toISOString(),
        claimedAt: row.claimedAt?.toISOString() ?? null,
      })),
      purchasesCreditedToAffiliates: rows.conversions.map((row) => ({
        conversionId: row.id,
        occurredAt: row.occurredAt.toISOString(),
      })),
      partnerOf: rows.partners.map((row) => ({ partnerId: row.id, name: row.name })),
    };
  }
}
