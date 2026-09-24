/**
 * `AUTH-6`/`AUTH-7` for advertising (P79). The ads tables hold one kind of
 * personal data: *who* pays for a business's ads, created a campaign, or moved
 * one (`billing_user_id`, `created_by`, a transition's `actor_id`). Erasure
 * detaches the person from all three and keeps the rows — a campaign and its
 * invoices are the business's records, and the invoices are evidence of
 * charges that happened. An advertiser left with no billing member cannot
 * submit a campaign, and its next invoice fails to `past_due` until somebody
 * else takes it on.
 *
 * Impressions and clicks are never stored against a person: the viewer keys
 * are Redis-only and expire (ADR-087 §3).
 *
 * P87a adds the one row that is **somebody's own** rather than a business's:
 * an organizer's Event Boost. It cannot be detached and left running — nothing
 * should advertise on behalf of an account that no longer exists — and it
 * cannot be deleted, because the transition log is append-only and references
 * it. So it is **cancelled, then detached**, which is what the owner CHECK
 * requires and what `cancelAndDetachOrganizer` does in one transaction.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../infra/data-rights/data-rights.types.js';
import { AdsStore } from './ads.store.js';

@Injectable()
export class AdsDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly store: AdsStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'ads',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    const detached = await this.store.detachBillingUser(userId);
    const boosts = await this.store.cancelAndDetachOrganizer(userId);
    return {
      removed: {},
      retained: { advertisers_billed: detached, event_boosts_cancelled: boosts.detached },
    };
  }

  private async exportFor(userId: string): Promise<Record<string, unknown>> {
    const [advertisers, boosts] = await Promise.all([
      this.store.advertisersBilledBy(userId),
      this.store.campaignsOfOrganizer(userId, 500),
    ]);
    return {
      advertising: advertisers.map((row) => ({
        businessId: row.businessId,
        role: 'billing member',
        status: row.status,
        since: row.createdAt.toISOString(),
      })),
      // P87a. What they bought and for which event, never a price they did not
      // set: the amount is the `transactions` row commerce exports.
      eventBoosts: boosts.map((row) => ({
        campaignId: row.id,
        eventId: row.subjectId,
        status: row.status,
        startsAt: row.startsAt?.toISOString() ?? null,
        endsAt: row.endsAt?.toISOString() ?? null,
        boughtAt: row.createdAt.toISOString(),
      })),
    };
  }
}
