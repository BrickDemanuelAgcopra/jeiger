/**
 * The auction's "cached campaign state" (PDD §13: "computed at query time from
 * cached campaign state"; P79; ADR-087 §2).
 *
 * Everything about a campaign that does not change per request is resolved
 * here, once per `ads.cache_seconds`, per process: which campaigns are live
 * and approved, whether their advertiser is paid up, whether the thing they
 * promote still exists, the bid after the `fee_schedule` floor and ceiling,
 * and the last thirty days' impressions and clicks the CTR prior smooths.
 * What *does* change per request — targeting, frequency, pacing — is the
 * serving path's.
 *
 * A pause, a suspension or a `past_due` advertiser therefore stops serving
 * within one cache lifetime; the per-request budget check stops a campaign
 * the moment its budget is gone, cache or not.
 *
 * In memory rather than in Redis: every replica computes the same set from the
 * same rows, the set is small (live campaigns, not impressions), and a Redis
 * copy would be one more thing to invalidate.
 *
 * P101c · an `enterprise` campaign is a candidate only while its contract line
 * may serve (`EnterpriseServingService`: in force, paid up, the organization
 * active and its founder's plan selling `enterprise.ads`) and what it promotes
 * is a covered active location of that organization — or, for a brand, while
 * one is. The same build keeps the Enhanced Profile pages.
 *
 * P101g · an enterprise campaign also carries the audience it is served to
 * (its rules parsed here; a campaign whose audience is gone or unreadable is
 * not a candidate — serving it to everybody would be the opposite of what was
 * bought), its approved creative variants (a co-branded one only while its
 * partner is still a published listing), and what a dynamic variant may say
 * about each location it can be drawn as.
 */

import { Injectable, Logger, Optional } from '@nestjs/common';
import {
  AdAudienceRulesSchema,
  contractLineCovers,
  type AdAudienceRule,
  type AdCreativeVariantKind,
  type AdDynamicCreativeFacts,
  type BrandLocation,
  clearingPrice,
  type AdBidModel,
  type AdCampaignKind,
  type AdCampaignOwner,
  type AdCta,
  type AdPacingMode,
  type AdPerformance,
  type AdPlacement,
  type AdSubject,
  type AdTargeting,
  AdTargetingSchema,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { AdsStore } from '../ads.store.js';
import { campaignOwnerOf } from '../ads.views.js';
import { AdPricingService } from '../campaigns/ad-pricing.service.js';
import { AudienceStore } from '../audiences/audience.store.js';
import { AdSubjectsService, keyOf } from '../campaigns/ad-subjects.service.js';
import { CreativeVariantStore } from '../creatives/creative-variant.store.js';
import type { AdCampaignRow } from '../entities/ads.entities.js';
import {
  EnterpriseServingService,
  NO_ENTERPRISE,
  type EnterpriseLineTerms,
  type EnterpriseServingState,
} from '../enterprise/enterprise-serving.service.js';

const PERFORMANCE_WINDOW_DAYS = 30;

/** P101g · one approved creative variant, ready to rotate with the campaign's own. */
export interface CandidateCreative {
  readonly variantId: string;
  readonly kind: AdCreativeVariantKind;
  readonly headline: string;
  readonly body: string | null;
  readonly cta: AdCta;
  readonly imageMediaId: string | null;
  /** A co-branded variant's partner, by name; `null` for any other kind. */
  readonly coBrand: ServingCoBrand | null;
}

/**
 * A co-brand partner as the cache holds it: its name, and its logo's media id
 * (TASK-101o, q998) — resolved to a signed rendition per serve, never cached,
 * because a signed URL may not outlive the cache.
 */
export interface ServingCoBrand {
  readonly businessId: string;
  readonly name: string;
  readonly logoMediaId: string | null;
}

/** P101g · an enterprise campaign's audience, parsed. */
export interface CandidateAudience {
  readonly id: string;
  readonly rules: readonly AdAudienceRule[];
}

/** One live campaign, as serving sees it. */
export interface AdCandidate {
  readonly campaignId: string;
  readonly owner: AdCampaignOwner;
  readonly kind: AdCampaignKind;
  readonly subject: AdSubject;
  readonly placements: readonly AdPlacement[];
  readonly targeting: AdTargeting;
  readonly timezone: string;
  /** Auction only: the model, the bid after the ceiling, and its budgets. */
  readonly auction: {
    readonly bidModel: AdBidModel;
    readonly priceMinor: number;
    /** TASK-315 · the fee row's minimum for this bid, which a second price never goes under. */
    readonly floorMinor: number | null;
    readonly dailyBudgetMinor: number;
    readonly monthlyBudgetMinor: number | null;
    readonly pacing: AdPacingMode;
    readonly impressionsPerDay: number | null;
    readonly clicksPerDay: number | null;
    readonly performance: AdPerformance;
  } | null;
  /**
   * P101c · an organization's campaign: the contract line that prices and caps
   * it, and — for a brand Showcase — the covered locations it may be drawn as.
   */
  readonly enterprise: {
    readonly line: EnterpriseLineTerms;
    readonly brandLocations: readonly BrandLocation[] | null;
    /** P101d · the listing a location campaign's subject belongs to; `null` for a brand (drawn per serve). */
    readonly listingId: string | null;
    /** P101d · location → the tracking number a unit drawn there shows. */
    readonly trackingPhones: ReadonlyMap<string, string>;
    /** P101g · location → what a dynamic variant may say about it. */
    readonly locationFacts: ReadonlyMap<string, AdDynamicCreativeFacts>;
    /** P101g · the audience it is served to, or `null` for everybody. */
    readonly audience: CandidateAudience | null;
    /** P101g · its approved variants, rotated with its own creative. */
    readonly variants: readonly CandidateCreative[];
    /** TASK-335 · location → its own daily budget (minor units); absent in a hand-built candidate. */
    readonly locationBudgets?: ReadonlyMap<string, number>;
  } | null;
  readonly quality: number;
  readonly creative: {
    readonly headline: string;
    readonly body: string | null;
    readonly cta: AdCta;
    readonly imageMediaId: string | null;
  };
  /**
   * TASK-314 · an advertised **listing's** categories with their ancestors,
   * read once per build for a campaign sold on `business_page`; empty for
   * anything else. What `relatedByCategory` compares with the page's.
   */
  readonly categoryLineage: readonly string[];
}

@Injectable()
export class AdCandidateCache {
  private readonly logger = new Logger(AdCandidateCache.name);
  private cached: {
    readonly until: number;
    readonly candidates: readonly AdCandidate[];
    readonly enterprise: EnterpriseServingState;
  } | null = null;
  private building: Promise<readonly AdCandidate[]> | null = null;

  constructor(
    private readonly store: AdsStore,
    private readonly subjects: AdSubjectsService,
    private readonly pricing: AdPricingService,
    private readonly config: ConfigStore,
    // P101c. Optional so a hand-built cache (and a root without it) serves no enterprise ads.
    @Optional() private readonly enterpriseServing?: EnterpriseServingService,
    // P101g. Optional so a hand-built cache targets nobody and rotates no variant.
    @Optional() private readonly audiences?: AudienceStore,
    @Optional() private readonly variants?: CreativeVariantStore,
  ) {}

  /** Every live candidate. Single-flight: concurrent misses share one build. */
  async candidates(now: Date): Promise<readonly AdCandidate[]> {
    if (this.cached !== null && this.cached.until > now.getTime()) return this.cached.candidates;
    this.building ??= this.build(now).finally(() => {
      this.building = null;
    });
    return this.building;
  }

  /**
   * P101c · the listings whose own page an Enhanced Profile keeps other
   * advertisers off, each with the organization whose units alone may show
   * there. Built with the candidates, so it is as fresh as they are.
   */
  async enhancedPages(now: Date): Promise<ReadonlyMap<string, string>> {
    await this.candidates(now);
    return this.cached?.enterprise.enhanced ?? NO_ENTERPRISE.enhanced;
  }

  /**
   * P101g · an organization's active locations as of the last build — what
   * an audience rule's locations are narrowed to at the serve.
   */
  async activeLocationsOf(organizationId: string, now: Date): Promise<ReadonlySet<string>> {
    await this.candidates(now);
    return this.cached?.enterprise.activeLocations.get(organizationId) ?? new Set<string>();
  }

  /** Drop the cache — a test, or an administrator's decision that must show at once. */
  invalidate(): void {
    this.cached = null;
  }

  private async build(now: Date): Promise<readonly AdCandidate[]> {
    const rows = await this.store.servingCampaigns(now);
    const enterpriseRows = rows.filter((row) => row.kind === 'enterprise');
    const [advertisers, live, performance, ttl, enterprise, audiences, variants, locationBudgets] =
      await Promise.all([
        this.store.advertisersOfStatus([
          ...new Set(rows.flatMap((row) => (row.businessId === null ? [] : [row.businessId]))),
        ]),
        // A brand's liveness is its drawable locations, which the enterprise state reads.
        this.subjects.liveSubjects(
          rows
            .filter((row) => row.subjectType !== 'organization')
            .map((row) => ({ type: row.subjectType, id: row.subjectId })),
          now,
        ),
        this.store.performanceSince(
          rows.filter((row) => row.kind === 'auction').map((row) => row.id),
          new Date(now.getTime() - PERFORMANCE_WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10),
        ),
        this.config.get('ads.cache_seconds'),
        this.enterpriseServing === undefined
          ? Promise.resolve(NO_ENTERPRISE)
          : this.enterpriseServing.state(now),
        this.audiencesOf(enterpriseRows),
        this.variantsOf(enterpriseRows.map((row) => row.id)),
        this.enterpriseServing === undefined
          ? Promise.resolve(new Map<string, ReadonlyMap<string, number>>())
          : this.enterpriseServing.locationBudgets(
              enterpriseRows
                .filter((row) => row.subjectType === 'organization')
                .map((row) => row.id),
            ),
      ]);

    const candidates: AdCandidate[] = [];
    for (const row of rows) {
      const subject = { type: row.subjectType, id: row.subjectId };
      if (subject.type !== 'organization' && !live.has(keyOf(subject))) continue;
      const targeting = AdTargetingSchema.safeParse(row.targeting);
      if (!targeting.success) {
        this.logger.error(`campaign ${row.id} has unreadable targeting; not serving it`);
        continue;
      }
      // A campaign with no owner is an erased organizer's cancelled boost
      // (P87a), which `servingCampaigns` cannot return — but saying so here is
      // what keeps `AdCandidate.owner` non-nullable for everything downstream.
      const owner = campaignOwnerOf(row);
      if (owner === null) continue;

      let auction: AdCandidate['auction'] = null;
      if (row.kind === 'auction') {
        // A postpaid advertiser that has not paid is not served (ADR-087 §4).
        // An auction campaign is always a business's — a CHECK says so — so a
        // null here is a row that should not exist, and it is not served.
        if (row.businessId === null) continue;
        if (advertisers.get(row.businessId)?.status !== 'active') continue;
        // oxlint-disable-next-line no-await-in-loop -- bounds are cached per model/region/currency below.
        auction = await this.auctionTerms(row, now, performance.get(row.id));
        if (auction === null) continue;
      }
      let enterpriseTerms: AdCandidate['enterprise'] = null;
      if (row.kind === 'enterprise') {
        // oxlint-disable-next-line no-await-in-loop -- a product's listing, once per enterprise campaign.
        const terms = await this.enterpriseTerms(row, enterprise);
        if (terms === null) continue;
        let audience: CandidateAudience | null = null;
        if (row.audienceId !== null) {
          // Gone or unreadable: not served — serving it to everybody is the opposite of what was bought.
          const found = audiences?.get(row.audienceId);
          if (found === undefined) continue;
          audience = found;
        }
        const drawable =
          terms.brandLocations === null
            ? terms.listingId === null
              ? []
              : [terms.listingId]
            : terms.brandLocations.map((location) => location.businessId);
        const campaignVariants = variants.get(row.id) ?? [];
        enterpriseTerms = {
          ...terms,
          audience,
          variants: campaignVariants,
          locationBudgets: locationBudgets.get(row.id) ?? new Map<string, number>(),
          locationFacts: campaignVariants.some((variant) => variant.kind === 'dynamic')
            ? // oxlint-disable-next-line no-await-in-loop -- only a campaign with a dynamic variant reads its listings.
              await this.subjects.creativeFactsOf(drawable)
            : new Map<string, AdDynamicCreativeFacts>(),
        };
      } else if (subject.type === 'organization') {
        // A brand is only ever a Showcase's (`ad_campaigns_enterprise_check`).
        continue;
      }
      candidates.push({
        campaignId: row.id,
        owner,
        kind: row.kind,
        subject,
        categoryLineage:
          subject.type === 'business' && row.placements.includes('business_page')
            ? // oxlint-disable-next-line no-await-in-loop -- once per listing campaign sold on a listing's page.
              await this.subjects.categoryLineageOf(subject.id)
            : [],
        placements: row.placements,
        targeting: targeting.data,
        timezone: row.timezone,
        auction,
        enterprise: enterpriseTerms,
        quality: Number(row.quality),
        creative: {
          headline: row.headline,
          body: row.body,
          cta: row.cta,
          imageMediaId: row.imageMediaId,
        },
      });
    }

    this.cached = { until: now.getTime() + ttl * 1000, candidates, enterprise };
    this.bounds.clear();
    return candidates;
  }

  /**
   * An enterprise campaign's line, when that line may serve and what the
   * campaign promotes is still a covered active location of its organization
   * (a brand: while one is). `null` is "not a candidate".
   */
  private async enterpriseTerms(
    row: AdCampaignRow,
    enterprise: EnterpriseServingState,
  ): Promise<Omit<
    NonNullable<AdCandidate['enterprise']>,
    'audience' | 'variants' | 'locationFacts'
  > | null> {
    const phonesOf = (campaignId: string): ReadonlyMap<string, string> =>
      enterprise.trackingPhones.get(campaignId) ?? new Map<string, string>();
    if (row.contractLineId === null || row.organizationId === null) return null;
    const line = enterprise.lines.get(row.contractLineId);
    if (line?.organizationId !== row.organizationId) return null;
    // A line prices the product it sells, and nothing else.
    if (line.product !== row.enterpriseProduct) return null;
    if (row.subjectType === 'organization') {
      if (row.subjectId !== row.organizationId) return null;
      const brand = enterprise.brandLocations.get(line.lineId) ?? [];
      return brand.length === 0
        ? null
        : { line, brandLocations: brand, listingId: null, trackingPhones: phonesOf(row.id) };
    }
    const listing = await this.subjects.listingOf({ type: row.subjectType, id: row.subjectId });
    const locations = enterprise.activeLocations.get(row.organizationId);
    if (listing === null || locations?.has(listing) !== true) return null;
    if (!contractLineCovers(line, listing)) return null;
    return { line, brandLocations: null, listingId: listing, trackingPhones: phonesOf(row.id) };
  }

  /**
   * P101g · the parsed audiences these campaigns name, or `null` when they
   * cannot be read at all — then every campaign that names one is skipped.
   */
  private async audiencesOf(
    rows: readonly AdCampaignRow[],
  ): Promise<ReadonlyMap<string, CandidateAudience> | null> {
    const ids = [
      ...new Set(rows.flatMap((row) => (row.audienceId === null ? [] : [row.audienceId]))),
    ];
    if (ids.length === 0) return new Map();
    if (this.audiences === undefined) return null;
    try {
      const found = await this.audiences.byIds(ids);
      const parsed = new Map<string, CandidateAudience>();
      for (const [id, row] of found) {
        const rules = AdAudienceRulesSchema.safeParse(row.rules);
        if (rules.success) parsed.set(id, { id, rules: rules.data });
        else this.logger.error(`audience ${id} has unreadable rules; its campaigns are not served`);
      }
      return parsed;
    } catch (error) {
      this.logger.warn(
        `no audiences this build; their campaigns are not served: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  /**
   * P101g · approved variants by campaign. A co-branded one serves only while
   * its partner is a published listing — its name is what the unit prints.
   * Never throws: a failed read rotates nothing but each campaign's own
   * creative.
   */
  private async variantsOf(
    campaignIds: readonly string[],
  ): Promise<Map<string, CandidateCreative[]>> {
    const byCampaign = new Map<string, CandidateCreative[]>();
    if (this.variants === undefined || campaignIds.length === 0) return byCampaign;
    try {
      const rows = await this.variants.approvedOf(campaignIds);
      const partnerIds = new Set(
        rows.flatMap((row) => (row.partnerBusinessId === null ? [] : [row.partnerBusinessId])),
      );
      const partners = new Map(
        await Promise.all(
          [...partnerIds].map(
            async (id) =>
              [
                id,
                {
                  name: await this.subjects.partnerName(id),
                  logoMediaId: await this.subjects.partnerLogoOf(id),
                },
              ] as const,
          ),
        ),
      );
      for (const row of rows) {
        let coBrand: ServingCoBrand | null = null;
        if (row.partnerBusinessId !== null) {
          const partner = partners.get(row.partnerBusinessId);
          if (partner?.name === null || partner === undefined) continue;
          coBrand = {
            businessId: row.partnerBusinessId,
            name: partner.name,
            logoMediaId: partner.logoMediaId,
          };
        }
        const list = byCampaign.get(row.campaignId) ?? [];
        list.push({
          variantId: row.id,
          kind: row.kind,
          headline: row.headline,
          body: row.body,
          cta: row.cta,
          imageMediaId: row.imageMediaId,
          coBrand,
        });
        byCampaign.set(row.campaignId, list);
      }
    } catch (error) {
      this.logger.warn(
        `no creative variants this build: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return byCampaign;
  }

  private readonly bounds = new Map<
    string,
    Promise<{ floorMinor: number | null; ceilingMinor: number | null } | null>
  >();

  private async auctionTerms(
    row: AdCampaignRow,
    now: Date,
    performance: AdPerformance | undefined,
  ): Promise<AdCandidate['auction']> {
    if (row.bidModel === null || row.bidMinor === null || row.dailyBudgetMinor === null)
      return null;
    const key = `${row.bidModel}|${row.region ?? ''}|${row.currency}`;
    let pending = this.bounds.get(key);
    if (pending === undefined) {
      pending = this.pricing
        .boundsFor(row.bidModel, row.region, row.currency, now)
        .catch(() => null);
      this.bounds.set(key, pending);
    }
    const bounds = await pending;
    if (bounds === null) return null;
    const price = clearingPrice(Number(row.bidMinor), bounds.floorMinor, bounds.ceilingMinor);
    if (!price.eligible) return null;
    return {
      bidModel: row.bidModel,
      priceMinor: price.priceMinor,
      floorMinor: bounds.floorMinor,
      dailyBudgetMinor: Number(row.dailyBudgetMinor),
      monthlyBudgetMinor: row.monthlyBudgetMinor === null ? null : Number(row.monthlyBudgetMinor),
      pacing: row.pacing,
      impressionsPerDay: row.impressionsPerDay,
      clicksPerDay: row.clicksPerDay,
      performance: performance ?? { impressions: 0, clicks: 0 },
    };
  }
}
