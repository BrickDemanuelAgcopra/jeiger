/**
 * Which sponsored units a page gets (P79 · `ADS-1`, `ADS-2`; PDD §13;
 * feature map §26; ADR-087 §2, §6).
 *
 * In order, each step the cheapest thing that can still say "none":
 *
 * 1. **the `ads` flag** for this viewer — off, nothing is served anywhere;
 * 2. **the inventory** (`ads.inventory` for the viewer's region) — a
 *    placement that is not open, or has no slots, serves nothing;
 * 3. **the ad-free perk** — a viewer whose plan grants `ads.free` sees none,
 *    and the answer says so (`adFree: true`) so a surface can explain an empty
 *    rail rather than hide it (`ADS-2`);
 * 4. **promotions first** — a paid Event Boost or Featured-masonry slot takes
 *    its placement ahead of any bid (feature map §26 "ranking override"),
 *    rotated by a per-request seed when there are more than slots;
 * 5. **the auction** for what is left — targeting as a hard filter, the
 *    frequency cap, the impression/click limits, pacing against the Redis
 *    budget, then `rank = eCPM × quality × relevance` and at most one winner
 *    per business and per subject. No `ads.weights`, no auction (q500);
 * 6. **the impression** — a CPM winner's cost is reserved against its budget
 *    (a winner that no longer fits is dropped), the counters move, and the
 *    unit gets its `impressionId`: 128 random bits, stored in Redis for the
 *    click window with what a click will need to be judged and priced.
 *
 * It never throws: advertising is the last thing that should break a page.
 */

import { randomBytes, randomUUID } from 'node:crypto';
import { Injectable, Logger, Inject, Optional } from '@nestjs/common';
import {
  MILLIS_PER_MINOR,
  adDestinationOf,
  adRelevance,
  advertiserKeyOf,
  campaignDayOf,
  chargeMillis,
  paceAllows,
  placementAccepts,
  rankAdCandidates,
  seededFraction,
  selectAdWinners,
  targetingMatches,
  type AdCampaignOwner,
  type AdPlacement,
  type AdPlacementInventory,
  type AdRequestFacts,
  type AdWeights,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { ConfigValueUnavailableError } from '../../config/config-store.types.js';
import { EntitlementResolver } from '../../entitlement/can/entitlement-resolver.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import {
  PROFILE_ATTRIBUTES,
  type ProfileAttributeLookup,
} from '../../profile/directory/profile-attributes.port.js';
import { adKeys } from '../ads.constants.js';
import { AdCandidateCache, type AdCandidate } from './ad-candidate.cache.js';
import { AdCountersService, type CampaignClock } from './ad-counters.service.js';
import type {
  ServedAdUnit,
  SponsoredUnitsPort,
  SponsoredUnitsRequest,
  SponsoredUnitsResult,
} from './sponsored-units.port.js';
import { AdUpgradePromptService } from './upgrade-prompts.service.js';
import { ViewerKeysService } from './viewer-keys.service.js';

/** What a click needs to know about the impression it names. */
export interface ImpressionRecord {
  readonly campaignId: string;
  /** P87a: the buyer, which may be an organizer rather than a business. */
  readonly owner: AdCampaignOwner;
  readonly placement: AdPlacement;
  readonly subject: { readonly type: string; readonly id: string };
  readonly bidModel: 'cpc' | 'cpm' | null;
  readonly priceMinor: number | null;
  readonly dailyBudgetMinor: number | null;
  readonly monthlyBudgetMinor: number | null;
  readonly day: string;
  readonly month: string;
  readonly viewerKey: string;
  readonly servedAt: string;
  readonly destination: string;
}

const NONE: SponsoredUnitsResult = { units: [], adFree: false, upgradePrompt: null };

@Injectable()
export class AdServer implements SponsoredUnitsPort {
  private readonly logger = new Logger(AdServer.name);

  constructor(
    private readonly candidates: AdCandidateCache,
    private readonly counters: AdCountersService,
    private readonly viewers: ViewerKeysService,
    private readonly flags: FlagsService,
    private readonly entitlements: EntitlementResolver,
    private readonly config: ConfigStore,
    @Optional() @Inject(PROFILE_ATTRIBUTES) private readonly profiles?: ProfileAttributeLookup,
    // TASK-092g. Optional so the unit tests that build the server by hand keep working.
    @Optional() private readonly prompts?: AdUpgradePromptService,
  ) {}

  async unitsFor(request: SponsoredUnitsRequest): Promise<SponsoredUnitsResult> {
    try {
      return await this.serve(request);
    } catch (error) {
      this.logger.error(
        `no advertising for ${request.placement}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return NONE;
    }
  }

  private async serve(request: SponsoredUnitsRequest): Promise<SponsoredUnitsResult> {
    const now = request.now ?? new Date();

    // 1.
    if (!(await this.flags.isOn('ads', request.viewer.flags))) return NONE;

    // 2.
    const scope = request.facts.country === undefined ? {} : { region: request.facts.country };
    const inventory = (await this.config.get('ads.inventory', scope))[request.placement];
    const slots = Math.min(inventory.slots, request.maxUnits ?? inventory.slots);
    if (!inventory.enabled || slots <= 0) return NONE;

    // 3.
    const adFree = await this.entitlements.can(request.viewer.entitlement, 'ads.free');
    if (adFree.allowed) return { units: [], adFree: true, upgradePrompt: null };

    const viewerKey = await this.viewers.viewerKey(
      request.viewer.userId,
      request.client.ip,
      request.client.userAgent,
      now,
    );
    const facts: AdRequestFacts = {
      ...request.facts,
      placement: request.placement,
      interests: await this.interestsOf(request.viewer.userId),
    };
    const excluded = new Set(request.excludeSubjectIds ?? []);
    const all = (await this.candidates.candidates(now)).filter(
      (candidate) =>
        candidate.placements.includes(request.placement) &&
        placementAccepts(request.placement, candidate.subject.type) &&
        !excluded.has(candidate.subject.id),
    );
    if (all.length === 0) return NONE;

    const clocks = new Map<string, CampaignClock & { fraction: number }>(
      all.map((candidate) => {
        const day = campaignDayOf(now, candidate.timezone);
        return [candidate.campaignId, { id: candidate.campaignId, ...day }];
      }),
    );
    const state = await this.counters.read([...clocks.values()], viewerKey);
    const seed = randomUUID();

    const eligible = all.filter((candidate) => {
      if (!targetingMatches(candidate.targeting, facts).eligible) return false;
      const counters = state.get(candidate.campaignId);
      if (counters === undefined) return false;
      return (
        inventory.frequencyCapPerDay === null ||
        counters.viewerImpressions < inventory.frequencyCapPerDay
      );
    });

    // 4.
    const promotions = eligible
      .filter((candidate) => candidate.auction === null)
      .toSorted((a, b) => seededFraction(seed, b.campaignId) - seededFraction(seed, a.campaignId));
    const winners: { candidate: AdCandidate; costMillis: number }[] = selectAdWinners(
      promotions,
      slots,
    ).map((candidate) => ({ candidate, costMillis: 0 }));

    // 5.
    if (winners.length < slots) {
      const auctionWinners = await this.auction(
        eligible,
        facts,
        inventory,
        state,
        clocks,
        seed,
        slots,
        winners,
      );
      winners.push(...auctionWinners);
    }

    // 6.
    const units: ServedAdUnit[] = [];
    for (const { candidate, costMillis } of winners) {
      const clock = clocks.get(candidate.campaignId);
      if (clock === undefined) continue;
      if (candidate.auction !== null && costMillis > 0) {
        // oxlint-disable-next-line no-await-in-loop -- one reservation per winner, at most `slots`.
        const taken = await this.counters.reserve(
          clock,
          costMillis,
          candidate.auction.dailyBudgetMinor * MILLIS_PER_MINOR,
          candidate.auction.monthlyBudgetMinor === null
            ? null
            : candidate.auction.monthlyBudgetMinor * MILLIS_PER_MINOR,
        );
        if (!taken) continue;
      }
      // oxlint-disable-next-line no-await-in-loop -- at most `slots` impressions, in rank order.
      const unit = await this.recordImpression(
        candidate,
        request.placement,
        clock,
        viewerKey,
        costMillis,
        now,
      );
      units.push(unit);
    }
    const upgradePrompt =
      this.prompts === undefined
        ? null
        : await this.prompts.mint({
            userId: request.viewer.userId,
            flags: request.viewer.flags,
            placement: request.placement,
            unitsServed: units.length,
            now,
          });
    return { units, adFree: false, upgradePrompt };
  }

  private async auction(
    eligible: readonly AdCandidate[],
    facts: AdRequestFacts,
    inventory: AdPlacementInventory,
    state: Awaited<ReturnType<AdCountersService['read']>>,
    clocks: ReadonlyMap<string, CampaignClock & { fraction: number }>,
    seed: string,
    slots: number,
    taken: readonly { candidate: AdCandidate }[],
  ): Promise<{ candidate: AdCandidate; costMillis: number }[]> {
    const weights = await this.weights();
    if (weights === null) return [];

    const takenAdvertisers = new Set(taken.map((entry) => advertiserKeyOf(entry.candidate.owner)));
    const takenSubjects = new Set(
      taken.map((entry) => `${entry.candidate.subject.type}:${entry.candidate.subject.id}`),
    );
    const bidders = eligible.flatMap((candidate) => {
      const terms = candidate.auction;
      if (terms === null || !inventory.bidModels.includes(terms.bidModel)) return [];
      if (takenAdvertisers.has(advertiserKeyOf(candidate.owner))) return [];
      if (takenSubjects.has(`${candidate.subject.type}:${candidate.subject.id}`)) return [];
      const counters = state.get(candidate.campaignId);
      const clock = clocks.get(candidate.campaignId);
      if (counters === undefined || clock === undefined) return [];
      if (terms.impressionsPerDay !== null && counters.impressionsToday >= terms.impressionsPerDay)
        return [];
      if (terms.clicksPerDay !== null && counters.clicksToday >= terms.clicksPerDay) return [];
      const costMillis = chargeMillis(terms.bidModel, 'impression', terms.priceMinor);
      const paced = paceAllows(
        {
          spentTodayMillis: counters.spentTodayMillis,
          spentMonthMillis: counters.spentMonthMillis,
          dailyBudgetMinor: terms.dailyBudgetMinor,
          monthlyBudgetMinor: terms.monthlyBudgetMinor,
          pacing: terms.pacing,
          dayFraction: clock.fraction,
        },
        costMillis,
      );
      if (!paced) return [];
      return [
        {
          candidate,
          costMillis,
          campaignId: candidate.campaignId,
          owner: candidate.owner,
          subject: candidate.subject,
          bidModel: terms.bidModel,
          bidMinor: terms.priceMinor,
          quality: candidate.quality,
          relevance: adRelevance(targetingMatches(candidate.targeting, facts), weights.relevance),
          performance: terms.performance,
        },
      ];
    });

    const ranked = rankAdCandidates(bidders, weights.ctrPrior, seed).map(
      (entry) => entry.candidate,
    );
    return selectAdWinners(ranked, slots - taken.length).map(({ candidate, costMillis }) => ({
      candidate,
      costMillis,
    }));
  }

  private async recordImpression(
    candidate: AdCandidate,
    placement: AdPlacement,
    clock: CampaignClock,
    viewerKey: string,
    costMillis: number,
    now: Date,
  ): Promise<ServedAdUnit> {
    const impressionId = randomBytes(16).toString('base64url');
    const destination = adDestinationOf(candidate.subject);
    const record: ImpressionRecord = {
      campaignId: candidate.campaignId,
      owner: candidate.owner,
      placement,
      subject: candidate.subject,
      bidModel: candidate.auction?.bidModel ?? null,
      priceMinor: candidate.auction?.priceMinor ?? null,
      dailyBudgetMinor: candidate.auction?.dailyBudgetMinor ?? null,
      monthlyBudgetMinor: candidate.auction?.monthlyBudgetMinor ?? null,
      day: clock.day,
      month: clock.month,
      viewerKey,
      servedAt: now.toISOString(),
      destination,
    };
    const rules = await this.config.get('ads.invalid_click_rules');
    await this.counters.client.set(
      adKeys.impression(impressionId),
      JSON.stringify(record),
      'EX',
      rules.clickWindowMinutes * 60,
    );
    await this.counters.impression(clock, placement, viewerKey, costMillis);
    return {
      impressionId,
      placement,
      campaignId: candidate.campaignId,
      owner: candidate.owner,
      subject: candidate.subject,
      headline: candidate.creative.headline,
      body: candidate.creative.body,
      cta: candidate.creative.cta,
      imageMediaId: candidate.creative.imageMediaId,
      destination,
    };
  }

  /** `ads.weights`, or `null` when nobody has set them: no auction (q500). */
  private async weights(): Promise<AdWeights | null> {
    try {
      return await this.config.get('ads.weights');
    } catch (error) {
      if (error instanceof ConfigValueUnavailableError) return null;
      throw error;
    }
  }

  /** The viewer's *public* interests (q507); none for a visitor or on failure. */
  private async interestsOf(userId: string | undefined): Promise<readonly string[] | undefined> {
    if (userId === undefined || this.profiles === undefined) return undefined;
    try {
      const attributes = await this.profiles.publicAttributesOf([userId]);
      const interests = attributes.get(userId)?.interests ?? [];
      return interests.length === 0 ? undefined : interests;
    } catch {
      return undefined;
    }
  }
}
