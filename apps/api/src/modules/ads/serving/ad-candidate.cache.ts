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
 */

import { Injectable, Logger } from '@nestjs/common';
import {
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
import { AdSubjectsService, keyOf } from '../campaigns/ad-subjects.service.js';
import type { AdCampaignRow } from '../entities/ads.entities.js';

const PERFORMANCE_WINDOW_DAYS = 30;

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
    readonly dailyBudgetMinor: number;
    readonly monthlyBudgetMinor: number | null;
    readonly pacing: AdPacingMode;
    readonly impressionsPerDay: number | null;
    readonly clicksPerDay: number | null;
    readonly performance: AdPerformance;
  } | null;
  readonly quality: number;
  readonly creative: {
    readonly headline: string;
    readonly body: string | null;
    readonly cta: AdCta;
    readonly imageMediaId: string | null;
  };
}

@Injectable()
export class AdCandidateCache {
  private readonly logger = new Logger(AdCandidateCache.name);
  private cached: { readonly until: number; readonly candidates: readonly AdCandidate[] } | null =
    null;
  private building: Promise<readonly AdCandidate[]> | null = null;

  constructor(
    private readonly store: AdsStore,
    private readonly subjects: AdSubjectsService,
    private readonly pricing: AdPricingService,
    private readonly config: ConfigStore,
  ) {}

  /** Every live candidate. Single-flight: concurrent misses share one build. */
  async candidates(now: Date): Promise<readonly AdCandidate[]> {
    if (this.cached !== null && this.cached.until > now.getTime()) return this.cached.candidates;
    this.building ??= this.build(now).finally(() => {
      this.building = null;
    });
    return this.building;
  }

  /** Drop the cache — a test, or an administrator's decision that must show at once. */
  invalidate(): void {
    this.cached = null;
  }

  private async build(now: Date): Promise<readonly AdCandidate[]> {
    const rows = await this.store.servingCampaigns(now);
    const [advertisers, live, performance, ttl] = await Promise.all([
      this.store.advertisersOfStatus([
        ...new Set(rows.flatMap((row) => (row.businessId === null ? [] : [row.businessId]))),
      ]),
      this.subjects.liveSubjects(
        rows.map((row) => ({ type: row.subjectType, id: row.subjectId })),
        now,
      ),
      this.store.performanceSince(
        rows.filter((row) => row.kind === 'auction').map((row) => row.id),
        new Date(now.getTime() - PERFORMANCE_WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10),
      ),
      this.config.get('ads.cache_seconds'),
    ]);

    const candidates: AdCandidate[] = [];
    for (const row of rows) {
      const subject = { type: row.subjectType, id: row.subjectId };
      if (!live.has(keyOf(subject))) continue;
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
      candidates.push({
        campaignId: row.id,
        owner,
        kind: row.kind,
        subject,
        placements: row.placements,
        targeting: targeting.data,
        timezone: row.timezone,
        auction,
        quality: Number(row.quality),
        creative: {
          headline: row.headline,
          body: row.body,
          cta: row.cta,
          imageMediaId: row.imageMediaId,
        },
      });
    }

    this.cached = { until: now.getTime() + ttl * 1000, candidates };
    this.bounds.clear();
    return candidates;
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
      dailyBudgetMinor: Number(row.dailyBudgetMinor),
      monthlyBudgetMinor: row.monthlyBudgetMinor === null ? null : Number(row.monthlyBudgetMinor),
      pacing: row.pacing,
      impressionsPerDay: row.impressionsPerDay,
      clicksPerDay: row.clicksPerDay,
      performance: performance ?? { impressions: 0, clicks: 0 },
    };
  }
}
