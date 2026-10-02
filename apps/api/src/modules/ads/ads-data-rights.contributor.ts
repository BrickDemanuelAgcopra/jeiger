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
 *
 * P101c · an enterprise contract names the billing member who accepted it and
 * the people who offered or ended it. Erasure removes every name and keeps
 * the contract — it is the organization's agreement and its invoices' terms;
 * an active one left with no billing member fails its next charge to
 * `past_due` until it is replaced (the advertiser's posture above).
 */

import { Injectable, Optional, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../infra/data-rights/data-rights.types.js';
import { AdsStore } from './ads.store.js';
import { AudienceStore } from './audiences/audience.store.js';
import { RetargetingService } from './audiences/retargeting.service.js';
import { CreativeVariantStore } from './creatives/creative-variant.store.js';
import { EnterpriseAdsStore } from './enterprise/enterprise-ads.store.js';

@Injectable()
export class AdsDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly store: AdsStore,
    private readonly enterprise: EnterpriseAdsStore,
    // P101g. Optional so a hand-built contributor erases what it was given.
    @Optional() private readonly audiences?: AudienceStore,
    @Optional() private readonly variants?: CreativeVariantStore,
    @Optional() private readonly retargeting?: RetargetingService,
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
    const contracts = await this.enterprise.transaction((manager) =>
      this.enterprise.forgetAccount(manager, userId),
    );
    // P101g · the organization keeps its audiences and creatives; they forget who wrote or decided them,
    // and the account leaves every organization's retargeting lists (Redis).
    const audiences = await this.audiences?.forgetAuthor(userId);
    const variants = await this.variants?.forgetPerson(userId);
    const retargeting = await this.retargeting?.forget(userId);
    return {
      removed: retargeting === undefined ? {} : { retargeting_memberships: retargeting },
      retained: {
        advertisers_billed: detached,
        event_boosts_cancelled: boosts.detached,
        ad_contracts_named: contracts,
        ...(audiences === undefined ? {} : { ad_audiences_written: audiences }),
        ...(variants === undefined ? {} : { ad_creative_variants_named: variants }),
      },
    };
  }

  private async exportFor(userId: string): Promise<Record<string, unknown>> {
    const [advertisers, boosts, contracts, audiences, variants] = await Promise.all([
      this.store.advertisersBilledBy(userId),
      this.store.campaignsOfOrganizer(userId, 500),
      this.enterprise.contractsAcceptedBy(userId),
      this.audiences?.writtenBy(userId) ?? Promise.resolve([]),
      this.variants?.writtenBy(userId) ?? Promise.resolve([]),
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
      // P101c · the enterprise contracts this account accepted, as the billing member.
      adContracts: contracts.map((row) => ({
        contractId: row.id,
        organizationId: row.organizationId,
        status: row.status,
        acceptedAt: row.acceptedAt?.toISOString() ?? null,
      })),
      // P101g · the audiences and creative variants this account wrote for an organization.
      adAudiences: audiences.map((row) => ({
        audienceId: row.id,
        organizationId: row.organizationId,
        name: row.name,
        createdAt: row.createdAt.toISOString(),
      })),
      adCreativeVariants: variants.map((row) => ({
        variantId: row.id,
        campaignId: row.campaignId,
        kind: row.kind,
        status: row.status,
        headline: row.headline,
        createdAt: row.createdAt.toISOString(),
      })),
    };
  }
}
