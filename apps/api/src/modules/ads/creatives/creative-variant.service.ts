/**
 * The creative engine — variants on an organization's `enterprise` campaigns
 * (P101g · `ADS-3`; feature map §26 row 4 "co-branded, dynamic content ads",
 * Super Admin "creative engine"; ADR-145 §3).
 *
 * Three parties, each with its own verbs, every move asked of
 * `AD_CREATIVE_VARIANT_TRANSITIONS` under the variant's row lock:
 *
 * | Party | Gate | Verbs |
 * |---|---|---|
 * | the organization | `permission.marketing.manage` at it | create, edit (a draft, a rejected or a declined variant — back to draft), submit, recall from its partner, retire |
 * | the co-brand partner | `permission.marketing.manage` at the partner listing | approve (→ review), decline, withdraw consent (→ retired) |
 * | an administrator | `permission.ad.manage`, audited | approve, reject, retire |
 *
 * The `ads_creative_engine` flag (seeded off) is asked at every act that
 * begins something — creating, editing, submitting, a partner's approval;
 * recalling, declining, withdrawing and retiring are never gated, because a
 * switch turned off must stop new creatives, not keep somebody's name on an
 * advertisement they no longer agree to.
 *
 * Creative review gates **every** variant, whatever the campaign's own
 * status: approval is the reviewer's, or the system's when
 * `ads.review_mode` is `auto` — the same rule the campaign's own creative
 * follows. A co-branded variant reaches review only after its partner
 * approves.
 */

import { Injectable } from '@nestjs/common';
import {
  AD_CAMPAIGN_TERMINAL,
  AD_CREATIVE_BODY_MAX,
  AD_CREATIVE_HEADLINE_MAX,
  AD_CREATIVE_VARIANT_EDITABLE,
  canTransitionVariant,
  contractLineCovers,
  fillDynamicCreative,
  variantSubmitTarget,
  type AdCreativeDecision,
  type AdCreativePreview,
  type AdCreativeVariantActor,
  type AdCreativeVariantStatus,
  type AdCreativeVariantWrite,
  type AdSubject,
} from '@jeiger/contracts';
import type { EntityManager } from 'typeorm';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import { AdsRejectedError } from '../ads.errors.js';
import { AdsStore } from '../ads.store.js';
import { AdSubjectsService } from '../campaigns/ad-subjects.service.js';
import type { AdCampaignRow } from '../entities/ads.entities.js';
import { EnterpriseAdsStore } from '../enterprise/enterprise-ads.store.js';
import { CoBrandNotifier } from './co-brand-notifier.js';
import {
  CreativeVariantStore,
  type CreativeVariantMove,
  type CreativeVariantRow,
  type CreativeVariantText,
} from './creative-variant.store.js';

export const CREATIVE_AUDIT_ACTIONS = {
  approve: 'ads.creative.approve',
  reject: 'ads.creative.reject',
  retire: 'ads.creative.retire',
} as const;

/** A variant with what its readers are shown beside it. */
export interface CreativeVariantView {
  readonly row: CreativeVariantRow;
  /** The asking brand — what a co-brand partner is told (q1012). */
  readonly organizationName: string | null;
  readonly partnerName: string | null;
  readonly previews: readonly AdCreativePreview[];
}

@Injectable()
export class CreativeVariantService {
  constructor(
    private readonly store: CreativeVariantStore,
    private readonly ads: AdsStore,
    private readonly enterprise: EnterpriseAdsStore,
    private readonly subjects: AdSubjectsService,
    private readonly flags: FlagsService,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
    private readonly coBrand: CoBrandNotifier,
  ) {}

  /* ------------------------------------------------------- the organization */

  async list(organizationId: string, campaignId: string): Promise<CreativeVariantView[]> {
    const campaign = await this.campaignOf(organizationId, campaignId);
    return Promise.all(
      (await this.store.ofCampaign(campaignId)).map((row) => this.view(row, campaign)),
    );
  }

  async get(
    organizationId: string,
    campaignId: string,
    variantId: string,
  ): Promise<CreativeVariantView> {
    const campaign = await this.campaignOf(organizationId, campaignId);
    return this.view(await this.variantOf(campaign, variantId), campaign);
  }

  async create(
    organizationId: string,
    campaignId: string,
    actorId: string,
    write: AdCreativeVariantWrite,
  ): Promise<CreativeVariantView> {
    await this.assertEngineOn();
    const campaign = await this.campaignOf(organizationId, campaignId);
    assertOpen(campaign);
    const text = await this.checkedText(organizationId, campaign, write);
    const { maxVariantsPerCampaign } = await this.config.get('ads.audiences');
    const id = await this.store.transaction(async (manager) => {
      // The campaign's row lock is what makes the count and the insert one act.
      await this.ads.lockCampaign(manager, campaignId);
      if ((await this.store.liveCount(manager, campaignId)) >= maxVariantsPerCampaign) {
        throw new AdsRejectedError(
          'too_many_variants',
          `A campaign rotates at most ${String(maxVariantsPerCampaign)} variants; retire one first.`,
          { max: maxVariantsPerCampaign },
        );
      }
      return this.store.insert(manager, {
        ...text,
        campaignId,
        organizationId,
        createdBy: actorId,
      });
    });
    return this.get(organizationId, campaignId, id);
  }

  /** Edit a draft, a rejected or a declined variant. Every decision about the old text is cleared. */
  async update(
    organizationId: string,
    campaignId: string,
    variantId: string,
    write: AdCreativeVariantWrite,
  ): Promise<CreativeVariantView> {
    await this.assertEngineOn();
    const campaign = await this.campaignOf(organizationId, campaignId);
    assertOpen(campaign);
    const text = await this.checkedText(organizationId, campaign, write);
    await this.store.transaction(async (manager) => {
      const locked = await this.lockOf(manager, campaign, variantId);
      if (!AD_CREATIVE_VARIANT_EDITABLE.includes(locked.status)) {
        throw new AdsRejectedError(
          'creative_locked',
          'A submitted creative runs as it was approved; retire it and write a new one.',
        );
      }
      await this.store.rewrite(manager, variantId, text);
    });
    return this.get(organizationId, campaignId, variantId);
  }

  /**
   * Send a draft on: a co-branded one to its partner, any other to review —
   * approved at once when `ads.review_mode` is `auto`.
   */
  async submit(
    organizationId: string,
    campaignId: string,
    variantId: string,
  ): Promise<CreativeVariantView> {
    await this.assertEngineOn();
    const campaign = await this.campaignOf(organizationId, campaignId);
    assertOpen(campaign);
    const current = await this.variantOf(campaign, variantId);
    // Checked again at submit: a partner listing may have closed since the draft was written.
    if (current.partnerBusinessId !== null)
      await this.assertPartner(organizationId, current.partnerBusinessId);
    const auto = (await this.config.get('ads.review_mode')) === 'auto';
    const target = await this.store.transaction(async (manager) => {
      const locked = await this.lockOf(manager, campaign, variantId);
      if (locked.status !== 'draft') {
        throw new AdsRejectedError('invalid_transition', 'Only a draft creative can be submitted.');
      }
      const to = variantSubmitTarget(locked.kind);
      await this.move(manager, locked, to, 'advertiser');
      if (to === 'in_review' && auto) {
        await this.move(manager, { ...locked, status: 'in_review' }, 'approved', 'system', {
          reviewNote: 'auto review',
          reviewedBy: null,
          reviewedAt: new Date(),
        });
      }
      return to;
    });
    const view = await this.get(organizationId, campaignId, variantId);
    // After the commit, so a partner is never told of a submit that rolled back.
    if (target === 'awaiting_partner') await this.coBrand.requested(view.row);
    return view;
  }

  /** Take a co-branded variant back from its partner before they decide. Never gated. */
  recall(
    organizationId: string,
    campaignId: string,
    variantId: string,
  ): Promise<CreativeVariantView> {
    return this.advertiserMove(organizationId, campaignId, variantId, 'draft', 'awaiting_partner');
  }

  /** Stop rotating a variant. Never gated. */
  retire(
    organizationId: string,
    campaignId: string,
    variantId: string,
  ): Promise<CreativeVariantView> {
    return this.advertiserMove(organizationId, campaignId, variantId, 'retired');
  }

  /* ------------------------------------------------------------- the partner */

  async listForPartner(businessId: string): Promise<CreativeVariantView[]> {
    const rows = await this.store.forPartner(businessId);
    return Promise.all(
      rows.map(async (row) => this.view(row, await this.ads.findCampaign(row.campaignId))),
    );
  }

  /**
   * The partner's three verbs. Approving takes the variant to review (and,
   * in `auto` review mode, to approved) and is gated; declining and
   * withdrawing consent never are.
   */
  async partnerDecide(
    businessId: string,
    variantId: string,
    actorId: string,
    decision: 'approve' | 'decline' | 'withdraw',
    now = new Date(),
  ): Promise<CreativeVariantView> {
    if (decision === 'approve') await this.assertEngineOn();
    const auto = (await this.config.get('ads.review_mode')) === 'auto';
    await this.store.transaction(async (manager) => {
      const locked = await this.store.lock(manager, variantId);
      // A variant naming another partner is the same 404 as none.
      if (locked?.partnerBusinessId !== businessId) {
        throw new AdsRejectedError('not_found', 'There is no such creative.');
      }
      const decided = { partnerDecidedBy: actorId, partnerDecidedAt: now };
      if (decision === 'approve') {
        await this.move(manager, locked, 'in_review', 'partner', decided);
        if (auto) {
          await this.move(manager, { ...locked, status: 'in_review' }, 'approved', 'system', {
            reviewNote: 'auto review',
            reviewedBy: null,
            reviewedAt: now,
          });
        }
      } else if (decision === 'decline') {
        await this.move(manager, locked, 'declined', 'partner', decided);
      } else {
        await this.move(manager, locked, 'retired', 'partner', decided);
      }
    });
    const row = await this.store.find(variantId);
    if (row === null) throw new AdsRejectedError('not_found', 'There is no such creative.');
    return this.view(row, await this.ads.findCampaign(row.campaignId));
  }

  /* ---------------------------------------------------------- administrators */

  async page(filter: {
    readonly status?: AdCreativeVariantStatus | undefined;
    readonly organizationId?: string | undefined;
    readonly limit: number;
    readonly offset: number;
  }): Promise<{ readonly items: CreativeVariantView[]; readonly total: number }> {
    const found = await this.store.page(filter);
    const items = await Promise.all(
      found.items.map(async (row) => this.view(row, await this.ads.findCampaign(row.campaignId))),
    );
    return { items, total: found.total };
  }

  async adminGet(variantId: string): Promise<CreativeVariantView> {
    const row = await this.store.find(variantId);
    if (row === null) throw new AdsRejectedError('not_found', 'There is no such creative.');
    return this.view(row, await this.ads.findCampaign(row.campaignId));
  }

  /** Approve, reject or retire, audited in the same transaction. */
  async decide(
    variantId: string,
    adminId: string,
    decision: AdCreativeDecision,
    now = new Date(),
  ): Promise<CreativeVariantView> {
    const to: AdCreativeVariantStatus =
      decision.decision === 'approve'
        ? 'approved'
        : decision.decision === 'reject'
          ? 'rejected'
          : 'retired';
    await this.store.transaction(async (manager) => {
      const locked = await this.store.lock(manager, variantId);
      if (locked === null) throw new AdsRejectedError('not_found', 'There is no such creative.');
      await this.move(manager, locked, to, 'admin', {
        reviewNote: decision.note ?? null,
        reviewedBy: adminId,
        reviewedAt: now,
      });
      await this.audit.record(
        {
          actorId: adminId,
          action: CREATIVE_AUDIT_ACTIONS[decision.decision],
          entityType: 'ad_creative_variant',
          entityId: variantId,
          before: { status: locked.status },
          after: { status: to, note: decision.note ?? null },
        },
        manager,
      );
    });
    return this.adminGet(variantId);
  }

  /* ---------------------------------------------------------------- private */

  /** The organization's enterprise campaign, or the same 404 as none. */
  private async campaignOf(organizationId: string, campaignId: string): Promise<AdCampaignRow> {
    const campaign = await this.ads.findCampaign(campaignId);
    if (campaign?.organizationId !== organizationId || campaign.kind !== 'enterprise') {
      throw new AdsRejectedError('not_found', 'There is no such campaign.');
    }
    return campaign;
  }

  private async variantOf(campaign: AdCampaignRow, variantId: string): Promise<CreativeVariantRow> {
    const row = await this.store.find(variantId);
    if (row?.campaignId !== campaign.id) {
      throw new AdsRejectedError('not_found', 'There is no such creative.');
    }
    return row;
  }

  private async lockOf(
    manager: EntityManager,
    campaign: AdCampaignRow,
    variantId: string,
  ): Promise<CreativeVariantRow> {
    const locked = await this.store.lock(manager, variantId);
    if (locked?.campaignId !== campaign.id) {
      throw new AdsRejectedError('not_found', 'There is no such creative.');
    }
    return locked;
  }

  private async advertiserMove(
    organizationId: string,
    campaignId: string,
    variantId: string,
    to: AdCreativeVariantStatus,
    from?: AdCreativeVariantStatus,
  ): Promise<CreativeVariantView> {
    const campaign = await this.campaignOf(organizationId, campaignId);
    await this.store.transaction(async (manager) => {
      const locked = await this.lockOf(manager, campaign, variantId);
      if (from !== undefined && locked.status !== from) {
        throw new AdsRejectedError(
          'invalid_transition',
          `Only a creative ${from.replace('_', ' ')} can do that.`,
        );
      }
      await this.move(manager, locked, to, 'advertiser');
    });
    return this.get(organizationId, campaignId, variantId);
  }

  /** Ask the table, then write — the one way a variant's status changes. */
  private async move(
    manager: EntityManager,
    variant: CreativeVariantRow,
    to: AdCreativeVariantStatus,
    actor: AdCreativeVariantActor,
    columns: CreativeVariantMove = {},
  ): Promise<void> {
    if (!canTransitionVariant(variant.status, to, actor)) {
      throw new AdsRejectedError(
        'invalid_transition',
        variant.status === 'retired'
          ? 'The creative is retired.'
          : `A creative that is ${variant.status.replace('_', ' ')} cannot become ${to.replace('_', ' ')}.`,
      );
    }
    await this.store.move(manager, variant.id, to, columns);
  }

  private async assertEngineOn(): Promise<void> {
    if (!(await this.flags.isOn('ads_creative_engine'))) {
      throw new AdsRejectedError('creatives_unavailable', 'Creative variants are not available.');
    }
  }

  /** The image is the organization's (or the promoted thing's), and a partner is a real, separate listing. */
  private async checkedText(
    organizationId: string,
    campaign: AdCampaignRow,
    write: AdCreativeVariantWrite,
  ): Promise<CreativeVariantText> {
    await this.subjects.assertOrganizationImage(
      organizationId,
      subjectOf(campaign),
      write.imageMediaId ?? null,
    );
    const partnerBusinessId = write.partnerBusinessId ?? null;
    if (partnerBusinessId !== null) await this.assertPartner(organizationId, partnerBusinessId);
    return {
      kind: write.kind,
      headline: write.headline,
      body: write.body ?? null,
      imageMediaId: write.imageMediaId ?? null,
      cta: write.cta,
      partnerBusinessId,
    };
  }

  /**
   * A co-brand partner is a published listing that is not one of the
   * organization's own locations — co-branding with yourself is just a
   * creative.
   */
  private async assertPartner(organizationId: string, businessId: string): Promise<void> {
    if ((await this.subjects.partnerName(businessId)) === null) {
      throw new AdsRejectedError('partner_not_allowed', 'The partner must be a published listing.');
    }
    if ((await this.subjects.activeLocationIdsOf(organizationId)).has(businessId)) {
      throw new AdsRejectedError(
        'partner_not_allowed',
        'A partner is somebody else’s listing, not one of this organization’s locations.',
      );
    }
  }

  private async view(
    row: CreativeVariantRow,
    campaign: AdCampaignRow | null,
  ): Promise<CreativeVariantView> {
    const [organization, partnerName] = await Promise.all([
      this.subjects.organizationOf(row.organizationId),
      row.partnerBusinessId === null ? null : this.subjects.partnerName(row.partnerBusinessId),
    ]);
    const previews =
      row.kind === 'dynamic' && campaign !== null ? await this.previewsOf(row, campaign) : [];
    return { row, organizationName: organization?.name ?? null, partnerName, previews };
  }

  /**
   * A dynamic variant filled for every location the campaign can be drawn
   * as: a location campaign's listing, or a brand's covered active locations.
   */
  private async previewsOf(
    row: CreativeVariantRow,
    campaign: AdCampaignRow,
  ): Promise<AdCreativePreview[]> {
    let locations: string[];
    if (campaign.subjectType === 'organization' && campaign.organizationId !== null) {
      const line =
        campaign.contractLineId === null
          ? null
          : await this.enterprise.findLine(campaign.contractLineId);
      locations = [...(await this.subjects.activeLocationIdsOf(campaign.organizationId))].filter(
        (id) => line === null || contractLineCovers(line, id),
      );
    } else {
      const listing = await this.subjects.listingOf(subjectOf(campaign));
      locations = listing === null ? [] : [listing];
    }
    const facts = await this.subjects.creativeFactsOf(locations);
    return locations.toSorted().map((businessId) => {
      const fact = facts.get(businessId);
      const headline =
        fact === undefined
          ? null
          : fillDynamicCreative(row.headline, fact, AD_CREATIVE_HEADLINE_MAX);
      const body =
        fact === undefined || row.body === null
          ? null
          : fillDynamicCreative(row.body, fact, AD_CREATIVE_BODY_MAX);
      const served = headline !== null && (row.body === null || body !== null);
      return { businessId, headline, body, served };
    });
  }
}

function subjectOf(campaign: AdCampaignRow): AdSubject {
  return { type: campaign.subjectType, id: campaign.subjectId };
}

/** A completed or cancelled campaign takes no new creative. */
function assertOpen(campaign: AdCampaignRow): void {
  if (AD_CAMPAIGN_TERMINAL.includes(campaign.status)) {
    throw new AdsRejectedError('invalid_transition', `The campaign is ${campaign.status}.`);
  }
}
