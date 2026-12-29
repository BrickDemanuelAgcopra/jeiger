/**
 * An organization's campaigns (P101c · `ADS-3`; feature map §26 row 4
 * "Enterprise campaigns", §27 row 1 "brand & location ads"; ADR-143 §2).
 *
 * An `enterprise` campaign is a Showcase or a Spotlight built under the
 * organization's active contract, priced and capped by the contract line of
 * its product — so it has no bid, no budget and no package of its own, and
 * every campaign under one line draws on the line's one daily cap. Its
 * lifecycle is P79's table (`AD_CAMPAIGN_TRANSITIONS`): draft → submit →
 * review → active ⇄ paused, cancelled by the advertiser, suspended by an
 * administrator, and completed or cancelled by the system when the contract
 * ends. The creative is reviewed exactly as a self-serve one is.
 *
 * What it may promote: the organization itself (a **brand** Showcase, drawn
 * as whichever covered location a search is about), one of its active
 * locations, or a product of one — and only a listing the line covers.
 *
 * P101g · it may name one of the organization's audiences (ADR-145). The
 * audience is checked and share-locked in the campaign's own transaction, so
 * a delete cannot slip between the check and the write, and a campaign that
 * names one is submitted only while `ads_audiences` is on.
 */

import { Injectable, Optional } from '@nestjs/common';
import {
  AD_CAMPAIGN_TERMINAL,
  AdTargetingSchema,
  ENTERPRISE_AD_PRODUCT_RULES,
  canTransitionCampaign,
  contractInForce,
  contractLineCovers,
  contractToday,
  type AdActor,
  type AdCampaignStatus,
  type CampaignLocationBudget,
  type EnterpriseCampaignWrite,
} from '@jeiger/contracts';
import type { EntityManager } from 'typeorm';

import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import { AdsAnnouncer, type AdCampaignChange } from '../ads.announcer.js';
import { AdsRejectedError } from '../ads.errors.js';
import { AdsStore, type CampaignActor, type CampaignPatch } from '../ads.store.js';
import { AudienceService } from '../audiences/audience.service.js';
import { AdSubjectsService } from '../campaigns/ad-subjects.service.js';
import type { AdCampaignRow, AdContractLineRow, AdContractRow } from '../entities/ads.entities.js';
import { EnterpriseAdsStore } from './enterprise-ads.store.js';

@Injectable()
export class EnterpriseCampaignService {
  constructor(
    private readonly ads: AdsStore,
    private readonly store: EnterpriseAdsStore,
    private readonly subjects: AdSubjectsService,
    private readonly announcer: AdsAnnouncer,
    private readonly config: ConfigStore,
    // P101g. Optional so a hand-built service (and a root without audiences) refuses an audience.
    @Optional() private readonly audiences?: AudienceService,
    @Optional() private readonly flags?: FlagsService,
  ) {}

  /* ------------------------------------------------------------------ reads */

  list(organizationId: string): Promise<AdCampaignRow[]> {
    return this.store.campaignsOfOrganization(organizationId);
  }

  async get(organizationId: string, campaignId: string): Promise<AdCampaignRow> {
    const row = await this.ads.findCampaign(campaignId);
    // Another advertiser's campaign is the same 404 as none.
    if (row?.organizationId !== organizationId) {
      throw new AdsRejectedError('not_found', 'There is no such campaign.');
    }
    return row;
  }

  /** TASK-335 · a brand campaign's budgets per location; empty when it states none. */
  async locationBudgets(
    organizationId: string,
    campaignId: string,
  ): Promise<CampaignLocationBudget[]> {
    await this.get(organizationId, campaignId);
    return this.statedBudgets(campaignId);
  }

  /**
   * TASK-335 · the same list for an operator, who reads any advertiser's
   * campaign (`permission.ad.read`). A campaign that does not exist is a 404;
   * one that states no budget answers an empty list.
   */
  async locationBudgetsOfCampaign(campaignId: string): Promise<CampaignLocationBudget[]> {
    const row = await this.ads.findCampaign(campaignId);
    if (row === null) {
      throw new AdsRejectedError('not_found', 'There is no such campaign.');
    }
    return this.statedBudgets(campaignId);
  }

  private async statedBudgets(campaignId: string): Promise<CampaignLocationBudget[]> {
    const budgets = (await this.store.locationBudgetsOf([campaignId])).get(campaignId);
    return [...(budgets ?? new Map<string, number>())].map(([businessId, dailyBudgetMinor]) => ({
      businessId,
      dailyBudgetMinor,
    }));
  }

  /**
   * TASK-335 · state the budgets, the whole list at once. Allowed in any
   * status: it limits spend and changes nothing a reviewer approved. It takes
   * effect within one candidate-cache lifetime (`ads.cache_seconds`).
   */
  async setLocationBudgets(
    organizationId: string,
    campaignId: string,
    actorId: string,
    budgets: readonly CampaignLocationBudget[],
  ): Promise<CampaignLocationBudget[]> {
    const campaign = await this.get(organizationId, campaignId);
    if (campaign.subjectType !== 'organization') {
      throw new AdsRejectedError(
        'location_not_covered',
        'This campaign promotes one location, so the contract line’s cap is its budget. Only a brand campaign has a budget per location.',
      );
    }
    const own = new Set(
      (await this.subjects.brandLocations(organizationId)).map((location) => location.businessId),
    );
    const stranger = budgets.find((row) => !own.has(row.businessId));
    if (stranger !== undefined) {
      throw new AdsRejectedError(
        'location_not_covered',
        'One of those is not an active location of this organization.',
        { businessId: stranger.businessId },
      );
    }
    await this.store.replaceLocationBudgets(campaignId, budgets, actorId);
    return this.locationBudgets(organizationId, campaignId);
  }

  /* ------------------------------------------------------------------ write */

  async create(
    organizationId: string,
    actorId: string,
    write: EnterpriseCampaignWrite,
    now = new Date(),
  ): Promise<AdCampaignRow> {
    const { contract, line } = await this.termsFor(organizationId, write.product, now);
    await this.assertPromotable(organizationId, write, line);

    const audienceId = write.audienceId ?? null;
    const row = await this.ads.transaction(async (manager) => {
      await this.assertAudience(manager, organizationId, audienceId);
      return this.ads.insertCampaign(
        manager,
        {
          businessId: null,
          organizerUserId: null,
          organizationId,
          contractLineId: line.id,
          enterpriseProduct: write.product,
          audienceId,
          kind: 'enterprise',
          status: 'draft',
          name: write.name,
          objective: write.objective,
          subjectType: write.subject.type,
          subjectId: write.subject.id,
          placements: [placementOf(write.product)],
          targeting: AdTargetingSchema.parse({}),
          bidModel: null,
          bidMinor: null,
          dailyBudgetMinor: null,
          monthlyBudgetMinor: null,
          pacing: 'asap',
          impressionsPerDay: null,
          clicksPerDay: null,
          currency: contract.currency,
          timezone: contract.timezone,
          region: null,
          startsAt: write.startsAt == null ? null : new Date(write.startsAt),
          endsAt: write.endsAt == null ? null : new Date(write.endsAt),
          packageId: null,
          priceMinor: null,
          durationDays: null,
          headline: write.creative.headline,
          body: write.creative.body ?? null,
          imageMediaId: write.creative.imageMediaId ?? null,
          cta: write.creative.cta,
          createdBy: actorId,
        },
        { type: 'advertiser', id: actorId },
      );
    });
    await this.announcer.changed(row, 'created', { type: 'user', id: actorId });
    return row;
  }

  /**
   * Edit a draft, or a rejected campaign (which sends it back to draft). A
   * submitted campaign's creative and subject are what was reviewed, and its
   * price is the contract's — so there is nothing left to tune, and a change
   * is a new campaign.
   */
  async update(
    organizationId: string,
    campaignId: string,
    actorId: string,
    write: EnterpriseCampaignWrite,
    now = new Date(),
  ): Promise<AdCampaignRow> {
    const current = await this.get(organizationId, campaignId);
    if (current.status !== 'draft' && current.status !== 'rejected') {
      throw new AdsRejectedError(
        'creative_locked',
        'A submitted campaign runs as reviewed; create a new campaign to change it.',
      );
    }
    const { line } = await this.termsFor(organizationId, write.product, now);
    await this.assertPromotable(organizationId, write, line);
    const patch: CampaignPatch = {
      // The product, and so the line, is part of what a draft may change.
      contractLineId: line.id,
      enterpriseProduct: write.product,
      audienceId: write.audienceId ?? null,
      name: write.name,
      objective: write.objective,
      subjectType: write.subject.type,
      subjectId: write.subject.id,
      placements: [placementOf(write.product)],
      startsAt: write.startsAt == null ? null : new Date(write.startsAt),
      endsAt: write.endsAt == null ? null : new Date(write.endsAt),
      headline: write.creative.headline,
      body: write.creative.body ?? null,
      imageMediaId: write.creative.imageMediaId ?? null,
      cta: write.creative.cta,
    };
    await this.ads.transaction(async (manager) => {
      const locked = await this.lockOwned(manager, organizationId, campaignId);
      await this.assertAudience(manager, organizationId, write.audienceId ?? null);
      if (locked.status !== current.status) {
        throw new AdsRejectedError(
          'invalid_transition',
          'The campaign changed; reload it and try again.',
        );
      }
      if (locked.status === 'rejected') {
        await this.move(manager, locked, 'draft', { type: 'advertiser', id: actorId }, null, {
          ...patch,
          reviewStatus: 'pending',
          reviewNote: null,
        });
      } else {
        await this.ads.patchCampaign(manager, campaignId, patch);
      }
    });
    await this.announcer.changed(current, 'updated', { type: 'user', id: actorId });
    return this.get(organizationId, campaignId);
  }

  /** Submit for review. The contract must be in force and still sell the product here. */
  async submit(
    organizationId: string,
    campaignId: string,
    actorId: string,
    now = new Date(),
  ): Promise<AdCampaignRow> {
    const current = await this.get(organizationId, campaignId);
    if (current.status !== 'draft' || current.enterpriseProduct === null) {
      throw new AdsRejectedError('invalid_transition', 'Only a draft campaign can be submitted.');
    }
    const { contract, line } = await this.termsFor(organizationId, current.enterpriseProduct, now);
    if (!contractInForce(contract, contractToday(now, contract.timezone))) {
      throw new AdsRejectedError(
        'no_contract',
        'The contract has not started yet, or its term is over.',
      );
    }
    if (line.id !== current.contractLineId) {
      throw new AdsRejectedError(
        'no_contract',
        'The contract this campaign was built under has been replaced; build it again.',
      );
    }
    await this.assertPromotable(
      organizationId,
      {
        subject: {
          type: current.subjectType as EnterpriseCampaignWrite['subject']['type'],
          id: current.subjectId,
        },
        creative: { imageMediaId: current.imageMediaId },
      },
      line,
    );
    // A campaign that names an audience nobody may ask about would never serve.
    if (current.audienceId !== null && !(await this.audiencesOn())) {
      throw new AdsRejectedError('audiences_unavailable', 'Audiences are not available.');
    }
    const auto = (await this.config.get('ads.review_mode')) === 'auto';
    await this.ads.transaction(async (manager) => {
      const locked = await this.lockOwned(manager, organizationId, campaignId);
      await this.move(manager, locked, 'in_review', { type: 'advertiser', id: actorId }, null);
      if (auto) {
        const reviewed = await this.lockOwned(manager, organizationId, campaignId);
        await this.move(manager, reviewed, 'active', { type: 'system', id: null }, 'auto review', {
          reviewStatus: 'approved',
        });
      }
    });
    await this.announcer.changed(current, auto ? 'approved' : 'submitted', {
      type: 'user',
      id: actorId,
    });
    return this.get(organizationId, campaignId);
  }

  pause(organizationId: string, campaignId: string, actorId: string): Promise<AdCampaignRow> {
    return this.advertiserMove(organizationId, campaignId, actorId, 'paused', 'paused');
  }

  resume(organizationId: string, campaignId: string, actorId: string): Promise<AdCampaignRow> {
    return this.advertiserMove(organizationId, campaignId, actorId, 'active', 'resumed', 'paused');
  }

  /** Cancelling is never gated: a lapsed plan or a switched-off flag must still stop spending. */
  cancel(organizationId: string, campaignId: string, actorId: string): Promise<AdCampaignRow> {
    return this.advertiserMove(organizationId, campaignId, actorId, 'cancelled', 'cancelled');
  }

  /* ---------------------------------------------------------------- private */

  /** P101g · the audience is this organization's and audiences are on; nothing to check for none. */
  private async assertAudience(
    manager: EntityManager,
    organizationId: string,
    audienceId: string | null,
  ): Promise<void> {
    if (audienceId === null) return;
    if (this.audiences === undefined) {
      throw new AdsRejectedError('audiences_unavailable', 'Audiences are not available.');
    }
    await this.audiences.assertUsable(manager, organizationId, audienceId);
  }

  private async audiencesOn(): Promise<boolean> {
    return this.flags !== undefined && (await this.flags.isOn('ads_audiences'));
  }

  /**
   * The organization's contract in force (or about to be) and its line for
   * this product. Accepted is the bar for building; in force is the bar for
   * submitting and serving.
   *
   * @throws AdsRejectedError `enterprise_unavailable` or `no_contract`
   */
  private async termsFor(
    organizationId: string,
    product: EnterpriseCampaignWrite['product'],
    now: Date,
  ): Promise<{ readonly contract: AdContractRow; readonly line: AdContractLineRow }> {
    const organization = await this.subjects.organizationOf(organizationId);
    if (organization?.status !== 'active') {
      throw new AdsRejectedError(
        'enterprise_unavailable',
        'A suspended or closed organization does not advertise.',
      );
    }
    const contract = await this.store.openContractOf(organizationId);
    if (contract?.status !== 'active') {
      throw new AdsRejectedError(
        'no_contract',
        'There is no accepted contract for this organization yet.',
      );
    }
    const today = contractToday(now, contract.timezone);
    if (contract.endsOn !== null && contract.endsOn < today) {
      throw new AdsRejectedError('no_contract', 'The contract’s term is over.');
    }
    const lines = (await this.store.linesOf([contract.id])).get(contract.id) ?? [];
    const line = lines.find((candidate) => candidate.product === product);
    if (line === undefined) {
      throw new AdsRejectedError('no_contract', `The contract does not sell ${product}.`);
    }
    return { contract, line };
  }

  /** Whose subject and image, and whether the line covers the listing it promotes. */
  private async assertPromotable(
    organizationId: string,
    write: {
      readonly subject: EnterpriseCampaignWrite['subject'];
      readonly creative: { readonly imageMediaId?: string | null | undefined };
    },
    line: AdContractLineRow,
  ): Promise<void> {
    await this.subjects.assertOrganizationOwned(organizationId, write.subject);
    await this.subjects.assertOrganizationImage(
      organizationId,
      write.subject,
      write.creative.imageMediaId ?? null,
    );
    const listing = await this.subjects.listingOf(write.subject);
    if (listing !== null && !contractLineCovers(line, listing)) {
      throw new AdsRejectedError(
        'location_not_covered',
        'The contract line does not cover this location.',
      );
    }
  }

  private async advertiserMove(
    organizationId: string,
    campaignId: string,
    actorId: string,
    to: AdCampaignStatus,
    change: AdCampaignChange,
    from?: AdCampaignStatus,
  ): Promise<AdCampaignRow> {
    const row = await this.ads.transaction(async (manager) => {
      const locked = await this.lockOwned(manager, organizationId, campaignId);
      if (from !== undefined && locked.status !== from) {
        throw new AdsRejectedError('invalid_transition', `Only a ${from} campaign can do that.`);
      }
      await this.move(manager, locked, to, { type: 'advertiser', id: actorId }, null);
      return locked;
    });
    await this.announcer.changed(row, change, { type: 'user', id: actorId });
    return this.get(organizationId, campaignId);
  }

  /** Ask the table, then write — the one way a status changes (P79's `move`). */
  private async move(
    manager: EntityManager,
    campaign: AdCampaignRow,
    to: AdCampaignStatus,
    actor: CampaignActor,
    note: string | null,
    patch: CampaignPatch = {},
  ): Promise<void> {
    if (!canTransitionCampaign(campaign.status, to, actor.type as AdActor)) {
      throw new AdsRejectedError(
        'invalid_transition',
        AD_CAMPAIGN_TERMINAL.includes(campaign.status)
          ? `The campaign is ${campaign.status}.`
          : `A ${campaign.status} campaign cannot become ${to}.`,
      );
    }
    await this.ads.transition(manager, campaign, to, actor, note, patch);
  }

  private async lockOwned(
    manager: EntityManager,
    organizationId: string,
    campaignId: string,
  ): Promise<AdCampaignRow> {
    const locked = await this.ads.lockCampaign(manager, campaignId);
    if (locked?.organizationId !== organizationId) {
      throw new AdsRejectedError('not_found', 'There is no such campaign.');
    }
    return locked;
  }
}

/** Where a product's units are drawn — the catalogue's placement, never chosen by the buyer. */
function placementOf(product: EnterpriseCampaignWrite['product']) {
  const placement = ENTERPRISE_AD_PRODUCT_RULES[product].placement;
  if (placement === null) throw new Error(`${product} has no placement`);
  return placement;
}
