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
 * 4. **contract units, then promotions** — P101c's enterprise Showcase and
 *    Spotlight units take their placement first, under their contract line's
 *    price and shared daily cap (a brand drawn as one of its covered
 *    locations in the place asked about, `brandLocationFor`); then a paid
 *    Event Boost or Featured-masonry slot, ahead of any bid (feature map §26
 *    "ranking override"); each rotated by a per-request seed when there are
 *    more than slots. On a listing's own page an Enhanced Profile leaves only
 *    its own organization's units (ADR-143 §3);
 *    P101g · an enterprise candidate that names an **audience** is kept only
 *    when this viewer matches it — asked once per audience per serve, of the
 *    modules that own each rule's fact, about this viewer and nobody else
 *    (`AudienceRuleRegistry`); with `ads_audiences` off it is not served at
 *    all;
 * 5. **the auction** for what is left — targeting as a hard filter, the
 *    frequency cap, the impression/click limits, pacing against the Redis
 *    budget, then `rank = eCPM × quality × relevance` and at most one winner
 *    per business and per subject. No `ads.weights`, no auction (q500);
 * 6. **the impression** — a CPM winner's cost is reserved against its budget
 *    (a winner that no longer fits is dropped), the counters move, and the
 *    unit gets its `impressionId`: 128 random bits, stored in Redis for the
 *    click window with what a click will need to be judged and priced.
 *    P101g · an organization's unit rotates its own creative with its
 *    approved variants (`ads_creative_engine` on), a dynamic one filled for
 *    the location it was drawn as and skipped where it cannot be, and — with
 *    `ads_audiences` on — the viewer is remembered for that organization's
 *    retargeting (`RetargetingService`).
 *
 * It never throws: advertising is the last thing that should break a page.
 */

import { randomBytes, randomUUID } from 'node:crypto';
import { Injectable, Logger, Inject, Optional } from '@nestjs/common';
import {
  AD_CREATIVE_BODY_MAX,
  AD_CREATIVE_HEADLINE_MAX,
  ENTERPRISE_AD_PRODUCT_RULES,
  fillDynamicCreative,
  MILLIS_PER_MINOR,
  adDestinationOf,
  brandLocationFor,
  locationBudgetId,
  locationsWithBudgetLeft,
  type BrandLocation,
  adRelevance,
  advertiserKeyOf,
  campaignDayOf,
  chargeMillis,
  paceAllows,
  placementAccepts,
  rankAdCandidates,
  relatedByCategory,
  secondPriceMinor,
  seededFraction,
  selectAdWinners,
  targetingMatches,
  type AdCampaignOwner,
  type MediaView,
  type AdCta,
  type AdAuctionPricing,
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
import { AdSubjectsService } from '../campaigns/ad-subjects.service.js';
import { AudienceRuleRegistry, type AudienceViewer } from '../audiences/audience-rule.registry.js';
import { RetargetingService } from '../audiences/retargeting.service.js';
import { MEDIA_CARDS, type MediaCardsPort } from '../../content/media/media-cards.port.js';
import { AdCandidateCache, type AdCandidate, type ServingCoBrand } from './ad-candidate.cache.js';
import { coBrandLogoOf } from './ad-image.js';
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
  /**
   * P101c · whose spend counters cap this impression's click: an enterprise
   * line's (`line:<id>`, every campaign under it sharing one daily cap), or —
   * absent — the campaign's own.
   */
  readonly budgetId?: string | undefined;
  /**
   * P101d · the location an organization's unit was drawn as — the brand's
   * drawn listing, or the listing a Spotlight's product belongs to — so a
   * lead, a Store Visit and a tracking number all name the same place.
   */
  readonly locationId?: string | undefined;
  /**
   * P101g · the serve remembered this viewer for the organization's
   * retargeting (`ads_audiences` was on), so a valid click adds them to its
   * `clicked` list without asking the flag again.
   */
  readonly retarget?: true | undefined;
}

/** P101g · the creative a unit is drawn with. */
interface ChosenCreative {
  readonly headline: string;
  readonly body: string | null;
  readonly cta: AdCta;
  readonly imageMediaId: string | null;
  readonly coBrand: ServingCoBrand | null;
}

/** What the serve decided once that every impression it records needs. */
interface ServeContext {
  readonly seed: string;
  readonly engineOn: boolean;
  readonly audiencesOn: boolean;
}

/** A winner, its cost now, and whether that cost is already taken from its budget. */
interface Winner {
  readonly candidate: AdCandidate;
  readonly costMillis: number;
  readonly taken: boolean;
  /**
   * TASK-315 · what this win is charged at when that is not the candidate's own
   * bid — a second price. A click is priced from the impression's record, so it
   * travels there.
   */
  readonly priceMinor?: number | undefined;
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
    // P101g. Optional so a hand-built server matches no audience and remembers nobody.
    @Optional() private readonly audienceRules?: AudienceRuleRegistry,
    @Optional() private readonly retargeting?: RetargetingService,
    // TASK-101o. Optional so a hand-built server draws co-brands by name alone.
    @Optional() @Inject(MEDIA_CARDS) private readonly media?: MediaCardsPort,
    // TASK-314. Optional so a hand-built server knows no page's categories and sells no listing page.
    @Optional() private readonly subjects?: AdSubjectsService,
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
    const excluded = new Set(request.excludeSubjectIds ?? []);
    // TASK-314 · a listing's page is sold to its competitors: the server reads
    // the page's own categories (a client's word for them is not asked), and a
    // page it cannot name or place in a category gets nothing.
    let pageLineage: readonly string[] | null = null;
    if (request.placement === 'business_page') {
      if (request.pageSubjectId === undefined || this.subjects === undefined) return NONE;
      pageLineage = await this.subjects.categoryLineageOf(request.pageSubjectId);
      if (pageLineage.length === 0) return NONE;
      // TASK-326 · `PAGE-2`: a listing that bought the Enhanced profile has no
      // competitor on its page. Asked after the cheap refusals, so a page that
      // was never going to be sold costs no entitlement read.
      if (await this.subjects.keepsCompetitorsOut(request.pageSubjectId)) return NONE;
      excluded.add(request.pageSubjectId);
    }
    const page = { id: request.pageSubjectId, lineage: pageLineage };
    const only = request.onlySubjectIds === undefined ? null : new Set(request.onlySubjectIds);
    if (only !== null && only.size === 0) return NONE;
    // P101c · `enterprise_ads` off: no contract unit, and no Enhanced Profile either.
    const enterpriseOn = await this.flags.isOn('enterprise_ads', request.viewer.flags);
    const pageOwner = enterpriseOn ? await this.enhancedOwnerOf(request, now) : null;
    const pool = await this.candidates.candidates(now);
    // P101g · two more switches, asked only when an organization's unit could be served.
    const anyEnterprise = enterpriseOn && pool.some((candidate) => candidate.enterprise !== null);
    const audiencesOn =
      anyEnterprise && (await this.flags.isOn('ads_audiences', request.viewer.flags));
    const engineOn =
      anyEnterprise && (await this.flags.isOn('ads_creative_engine', request.viewer.flags));
    const all = pool.filter(
      (candidate) =>
        candidate.placements.includes(request.placement) &&
        placementAccepts(request.placement, candidate.subject.type) &&
        !excluded.has(candidate.subject.id) &&
        // TASK-322 · a surface that names what may be promoted gets nothing else.
        (only === null || only.has(candidate.subject.id)) &&
        // TASK-314 · on a listing's page: never that listing's own campaign, and only a related one.
        (page.lineage === null ||
          (!(candidate.owner.type === 'business' && candidate.owner.id === page.id) &&
            relatedByCategory(page.lineage, candidate.categoryLineage))) &&
        (candidate.enterprise === null || enterpriseOn) &&
        // An audience nobody may ask about is not served to everybody instead (q997).
        (candidate.enterprise?.audience == null || audiencesOn) &&
        // An Enhanced Profile's page carries no other advertiser's unit.
        (pageOwner === null ||
          (candidate.owner.type === 'organization' && candidate.owner.id === pageOwner)),
    );
    if (all.length === 0) return NONE;
    const facts = await this.factsFor(request, pageLineage, all);

    const clocks = new Map<string, CampaignClock & { fraction: number }>(
      all.map((candidate) => {
        const day = campaignDayOf(now, candidate.timezone);
        return [candidate.campaignId, { id: candidate.campaignId, ...day }];
      }),
    );
    const state = await this.counters.read([...clocks.values()], viewerKey);
    const seed = randomUUID();
    const context: ServeContext = { seed, engineOn, audiencesOn };

    const targeted = all.filter((candidate) => {
      if (!targetingMatches(candidate.targeting, facts).eligible) return false;
      const counters = state.get(candidate.campaignId);
      if (counters === undefined) return false;
      return (
        inventory.frequencyCapPerDay === null ||
        counters.viewerImpressions < inventory.frequencyCapPerDay
      );
    });
    // P101g · last, because it is the only filter that asks other modules anything.
    const eligible = await this.withinAudiences(
      targeted,
      { userId: request.viewer.userId ?? null, viewerKey },
      now,
    );

    // 4.
    const winners: Winner[] = await this.contractUnits(
      eligible,
      facts,
      excluded,
      clocks,
      seed,
      slots,
    );
    const promotions = eligible
      .filter((candidate) => candidate.auction === null && candidate.enterprise === null)
      .toSorted((a, b) => seededFraction(seed, b.campaignId) - seededFraction(seed, a.campaignId));
    winners.push(
      ...selectAdWinners(
        promotions.filter(
          (candidate) =>
            // One per advertiser and per subject across the tiers, not only within one.
            !winners.some(
              (winner) =>
                advertiserKeyOf(winner.candidate.owner) === advertiserKeyOf(candidate.owner) ||
                (winner.candidate.subject.type === candidate.subject.type &&
                  winner.candidate.subject.id === candidate.subject.id),
            ),
        ),
        slots - winners.length,
      ).map((candidate) => ({ candidate, costMillis: 0, taken: false })),
    );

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
    const partnerLogos: (string | null)[] = [];
    for (const { candidate, costMillis, taken: alreadyTaken, priceMinor } of winners) {
      const clock = clocks.get(candidate.campaignId);
      if (clock === undefined) continue;
      if (!alreadyTaken && candidate.auction !== null && costMillis > 0) {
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
      const { unit, partnerLogoMediaId } = await this.recordImpression(
        candidate,
        request.placement,
        clock,
        viewerKey,
        costMillis,
        now,
        context,
        priceMinor,
      );
      units.push(unit);
      partnerLogos.push(partnerLogoMediaId);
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
    return {
      units: await this.withPartnerLogos(units, partnerLogos),
      adFree: false,
      upgradePrompt,
    };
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
  ): Promise<Winner[]> {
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

    const ranked = rankAdCandidates(bidders, weights.ctrPrior, seed);
    const winners = selectAdWinners(
      ranked.map((entry) => entry.candidate),
      slots - taken.length,
    );
    if ((await this.auctionPricing()) === 'first') {
      return winners.map(({ candidate, costMillis }) => ({ candidate, costMillis, taken: false }));
    }
    // TASK-315 · second price: each winner pays the least that keeps it above the
    // next bidder ranked below it that is somebody else's.
    return winners.map((winner) => {
      const at = ranked.findIndex((entry) => entry.candidate.campaignId === winner.campaignId);
      const own = advertiserKeyOf(winner.owner);
      const runnerUp = ranked
        .slice(at + 1)
        .find((entry) => advertiserKeyOf(entry.candidate.owner) !== own);
      const priceMinor = secondPriceMinor({
        bidMinor: winner.bidMinor,
        rank: ranked[at]?.rank ?? 0,
        runnerUpRank: runnerUp?.rank ?? null,
        floorMinor: winner.candidate.auction?.floorMinor ?? null,
      });
      return {
        candidate: winner.candidate,
        costMillis: chargeMillis(winner.bidModel, 'impression', priceMinor),
        taken: false,
        priceMinor,
      };
    });
  }

  /**
   * P101c · the contract tier (ADR-143 §3). Each enterprise candidate is
   * resolved to what it draws — a brand to one covered location in the place
   * asked about, or nothing — then at most one per advertiser and subject take
   * slots in seeded order, and a CPM line's impression is taken from the
   * line's shared daily cap before it is served (a line whose cap is spent
   * serves nothing more today). A CPC line pays at the click; a flat monthly
   * line is invoiced by the month and costs nothing here.
   */
  private async contractUnits(
    eligible: readonly AdCandidate[],
    facts: AdRequestFacts,
    excluded: ReadonlySet<string>,
    clocks: ReadonlyMap<string, CampaignClock & { fraction: number }>,
    seed: string,
    slots: number,
  ): Promise<Winner[]> {
    const drawn = await Promise.all(
      eligible.map(async (candidate) => {
        const terms = candidate.enterprise;
        if (terms === null) return [];
        if (terms.brandLocations === null) return [candidate];
        const open = terms.brandLocations.filter((location) => !excluded.has(location.businessId));
        // TASK-335 · a location whose own budget is spent today is not drawn; the others are.
        const funded = await this.withBudgetLeft(candidate, open, clocks.get(candidate.campaignId));
        const businessId = brandLocationFor(funded, facts.locationIds, (id) =>
          seededFraction(seed, `${candidate.campaignId}:${id}`),
        );
        return businessId === null
          ? []
          : [{ ...candidate, subject: { type: 'business' as const, id: businessId } }];
      }),
    );
    const resolved = drawn.flat();
    const ordered = resolved.toSorted(
      (a, b) => seededFraction(seed, b.campaignId) - seededFraction(seed, a.campaignId),
    );
    const winners: Winner[] = [];
    for (const candidate of selectAdWinners(ordered, slots)) {
      const terms = candidate.enterprise;
      const clock = clocks.get(candidate.campaignId);
      if (terms === null || clock === undefined) continue;
      const costMillis =
        terms.line.pricing === 'cpm' ? chargeMillis('cpm', 'impression', terms.line.priceMinor) : 0;
      if (costMillis > 0) {
        // oxlint-disable-next-line no-await-in-loop -- one reservation per winner, at most `slots`.
        const taken = await this.counters.reserve(
          { id: lineBudgetId(terms.line.lineId), day: clock.day, month: clock.month },
          costMillis,
          (terms.line.dailyCapMinor ?? 0) * MILLIS_PER_MINOR,
          null,
        );
        if (!taken) continue;
        // TASK-335 · the same spend, counted for the location it was drawn as.
        // oxlint-disable-next-line no-await-in-loop -- one count per winner, at most `slots`.
        await this.countForLocation(candidate, clock, costMillis);
      }
      winners.push({ candidate, costMillis, taken: true });
    }
    return winners;
  }

  /**
   * TASK-335 · the locations a brand may still be drawn as today. One `MGET`
   * over the locations that state a budget; a campaign with none asks nothing.
   * A failed read keeps every location — the line's cap still holds, and
   * dropping a paying brand everywhere over a counter read would be the
   * larger error.
   */
  private async withBudgetLeft(
    candidate: AdCandidate,
    locations: readonly BrandLocation[],
    clock: CampaignClock | undefined,
  ): Promise<readonly BrandLocation[]> {
    const budgets = candidate.enterprise?.locationBudgets;
    if (budgets === undefined || budgets.size === 0 || clock === undefined) return locations;
    const budgeted = locations.filter((location) => budgets.has(location.businessId));
    if (budgeted.length === 0) return locations;
    try {
      const values = await this.counters.client.mget(
        ...budgeted.map((location) =>
          adKeys.spendDay(locationBudgetId(candidate.campaignId, location.businessId), clock.day),
        ),
      );
      const spent = new Map(
        budgeted.map((location, index) => [location.businessId, Number(values[index] ?? 0) || 0]),
      );
      return locationsWithBudgetLeft(locations, budgets, spent);
    } catch (error) {
      this.logger.warn(
        `could not read location budgets of ${candidate.campaignId}; drawing every location: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return locations;
    }
  }

  /** TASK-335 · add an impression's cost to the drawn location's own count. Never refuses: the pre-check did. */
  private async countForLocation(
    candidate: AdCandidate,
    clock: CampaignClock,
    costMillis: number,
  ): Promise<void> {
    const budgets = candidate.enterprise?.locationBudgets;
    if (candidate.subject.type !== 'business' || budgets?.has(candidate.subject.id) !== true)
      return;
    try {
      await this.counters.reserve(
        { ...clock, id: locationBudgetId(candidate.campaignId, candidate.subject.id) },
        costMillis,
        Number.MAX_SAFE_INTEGER,
        null,
      );
    } catch (error) {
      this.logger.warn(
        `could not count a location's spend on ${candidate.campaignId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /**
   * P101g · the candidates this viewer may be shown: every one without an
   * audience, and an organization's with one only when the viewer matches it.
   * Each audience is asked once per serve, however many campaigns name it.
   */
  private async withinAudiences(
    candidates: readonly AdCandidate[],
    viewer: AudienceViewer,
    now: Date,
  ): Promise<AdCandidate[]> {
    const answers = new Map<string, Promise<boolean>>();
    const kept = await Promise.all(
      candidates.map(async (candidate) => {
        const audience = candidate.enterprise?.audience ?? null;
        if (audience === null) return true;
        const registry = this.audienceRules;
        if (registry === undefined || candidate.owner.type !== 'organization') return false;
        const organizationId = candidate.owner.id;
        let answer = answers.get(audience.id);
        if (answer === undefined) {
          answer = this.candidates
            .activeLocationsOf(organizationId, now)
            .then((active) =>
              registry.matches(audience.rules, viewer, organizationId, active, now),
            );
          answers.set(audience.id, answer);
        }
        return answer;
      }),
    );
    return candidates.filter((_, index) => kept[index] === true);
  }

  /**
   * P101g · the creative this unit is drawn with: the campaign's own, or one
   * of its approved variants (engine on) — a dynamic one filled for the
   * location the unit was drawn as, and left out where that location cannot
   * fill a field it names. Rotated by the serve's seed, evenly.
   */
  private chooseCreative(
    candidate: AdCandidate,
    locationId: string | null,
    context: ServeContext,
  ): ChosenCreative {
    const own: ChosenCreative = { ...candidate.creative, coBrand: null };
    const enterprise = candidate.enterprise;
    if (!context.engineOn || enterprise === null || enterprise.variants.length === 0) return own;
    const options: { readonly key: string; readonly creative: ChosenCreative }[] = [
      { key: 'own', creative: own },
    ];
    for (const variant of enterprise.variants) {
      let headline: string | null = variant.headline;
      let body: string | null = variant.body;
      if (variant.kind === 'dynamic') {
        const facts = locationId === null ? undefined : enterprise.locationFacts.get(locationId);
        if (facts === undefined) continue;
        headline = fillDynamicCreative(variant.headline, facts, AD_CREATIVE_HEADLINE_MAX);
        body =
          variant.body === null
            ? null
            : fillDynamicCreative(variant.body, facts, AD_CREATIVE_BODY_MAX);
        if (headline === null || (variant.body !== null && body === null)) continue;
      }
      options.push({
        key: variant.variantId,
        creative: {
          headline,
          body,
          cta: variant.cta,
          imageMediaId: variant.imageMediaId,
          coBrand: variant.coBrand,
        },
      });
    }
    let best = options[0] ?? { key: 'own', creative: own };
    let bestScore = -1;
    for (const option of options) {
      const score = seededFraction(context.seed, `${candidate.campaignId}:${option.key}`);
      if (score > bestScore) {
        best = option;
        bestScore = score;
      }
    }
    return best.creative;
  }

  /**
   * The organization whose Enhanced Profile covers the listing this page is
   * about, or `null`: only on the placement the product treats, and only for a
   * page about a listing.
   */
  private async enhancedOwnerOf(request: SponsoredUnitsRequest, now: Date): Promise<string | null> {
    if (request.pageSubjectId === undefined) return null;
    // TASK-314 · the listing's own page is the other place an Enhanced Profile keeps clear.
    if (
      request.placement !== ENTERPRISE_AD_PRODUCT_RULES.enhanced_profile.placement &&
      request.placement !== 'business_page'
    ) {
      return null;
    }
    return (await this.candidates.enhancedPages(now)).get(request.pageSubjectId) ?? null;
  }

  private async recordImpression(
    candidate: AdCandidate,
    placement: AdPlacement,
    clock: CampaignClock,
    viewerKey: string,
    costMillis: number,
    now: Date,
    context: ServeContext,
    /** TASK-315 · a second price, when the win was not charged at the candidate's own bid. */
    priceMinor?: number,
  ): Promise<{ readonly unit: ServedAdUnit; readonly partnerLogoMediaId: string | null }> {
    const impressionId = randomBytes(16).toString('base64url');
    const destination = adDestinationOf(candidate.subject);
    const line = candidate.enterprise?.line ?? null;
    // P101d · where an organization's unit was drawn: the brand's drawn listing, or the product's.
    const locationId =
      candidate.enterprise === null
        ? null
        : candidate.subject.type === 'business'
          ? candidate.subject.id
          : candidate.enterprise.listingId;
    const trackingPhone =
      locationId === null ? undefined : candidate.enterprise?.trackingPhones.get(locationId);
    const creative = this.chooseCreative(candidate, locationId, context);
    // P101g · an organization's unit, served while audiences are on: remember the viewer for its retargeting.
    const retarget =
      context.audiencesOn &&
      candidate.owner.type === 'organization' &&
      this.retargeting !== undefined;
    const record: ImpressionRecord = {
      campaignId: candidate.campaignId,
      owner: candidate.owner,
      placement,
      subject: candidate.subject,
      ...(line === null
        ? {
            bidModel: candidate.auction?.bidModel ?? null,
            priceMinor: priceMinor ?? candidate.auction?.priceMinor ?? null,
            dailyBudgetMinor: candidate.auction?.dailyBudgetMinor ?? null,
            monthlyBudgetMinor: candidate.auction?.monthlyBudgetMinor ?? null,
          }
        : {
            // A contract line: its pricing, its price, its one daily cap.
            bidModel: line.pricing === 'flat_monthly' ? null : line.pricing,
            priceMinor: line.pricing === 'flat_monthly' ? null : line.priceMinor,
            dailyBudgetMinor: line.dailyCapMinor,
            monthlyBudgetMinor: null,
            budgetId: lineBudgetId(line.lineId),
          }),
      day: clock.day,
      month: clock.month,
      viewerKey,
      servedAt: now.toISOString(),
      destination,
      ...(locationId === null ? {} : { locationId }),
      ...(retarget ? { retarget: true as const } : {}),
    };
    const rules = await this.config.get('ads.invalid_click_rules');
    await this.counters.client.set(
      adKeys.impression(impressionId),
      JSON.stringify(record),
      'EX',
      rules.clickWindowMinutes * 60,
    );
    await this.counters.impression(clock, placement, viewerKey, costMillis);
    if (retarget && candidate.owner.type === 'organization') {
      await this.retargeting?.remember(candidate.owner.id, viewerKey, ['seen'], now);
    }
    const coBrand = creative.coBrand;
    return {
      unit: {
        impressionId,
        placement,
        campaignId: candidate.campaignId,
        owner: candidate.owner,
        subject: candidate.subject,
        headline: creative.headline,
        body: creative.body,
        cta: creative.cta,
        imageMediaId: creative.imageMediaId,
        destination,
        ...(trackingPhone === undefined ? {} : { trackingPhone }),
        ...(coBrand === null
          ? {}
          : { coBrand: { businessId: coBrand.businessId, name: coBrand.name } }),
        ...(locationId === null ? {} : { locationId }),
      },
      partnerLogoMediaId: coBrand?.logoMediaId ?? null,
    };
  }

  /**
   * TASK-101o (q998) · each co-brand's logo, resolved for this serve: one
   * signed rendition (`coBrandLogoOf`), or none when the media is gone, not
   * approved or marked sensitive. A failed read draws every partner by name.
   */
  private async withPartnerLogos(
    units: readonly ServedAdUnit[],
    logoIds: readonly (string | null)[],
  ): Promise<ServedAdUnit[]> {
    const ids = [...new Set(logoIds.filter((id): id is string => id !== null))];
    if (ids.length === 0 || this.media === undefined) return [...units];
    let cards: ReadonlyMap<string, MediaView>;
    try {
      cards = await this.media.cardsFor(ids);
    } catch (error) {
      this.logger.warn(
        `no co-brand logos this serve: ${error instanceof Error ? error.message : String(error)}`,
      );
      return [...units];
    }
    return units.map((unit, index) => {
      const id = logoIds[index] ?? null;
      const logo = id === null ? undefined : coBrandLogoOf(cards.get(id));
      return unit.coBrand === undefined || logo === undefined
        ? unit
        : { ...unit, coBrand: { ...unit.coBrand, logo } };
    });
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

  /**
   * What the request says about itself, completed for the campaigns that could
   * serve it (TASK-316). Two things are looked up only when one of them asks:
   *
   * - **a category's ancestors** — a campaign aimed at a parent category
   *   serves on a child's page (on a listing's page the server's own reading
   *   of the listing replaces whatever the page stated, TASK-314);
   * - **the viewer's place** — a surface with no place of its own (the home
   *   feed) hands over the edge's coordinates, and they become a place and its
   *   ancestors here, so a place-targeted campaign can serve there.
   *
   * With advertising off, the placement closed or nothing aimed at either,
   * neither lookup runs.
   */
  private async factsFor(
    request: SponsoredUnitsRequest,
    pageLineage: readonly string[] | null,
    candidates: readonly AdCandidate[],
  ): Promise<AdRequestFacts> {
    const stated = request.facts.categoryIds ?? [];
    const wantsCategory = candidates.some(
      (candidate) => candidate.targeting.categoryIds.length > 0,
    );
    const categoryIds =
      pageLineage ??
      (stated.length === 0 || !wantsCategory || this.subjects === undefined
        ? stated
        : await this.subjects.withCategoryAncestors(stated));
    const point = request.viewerPoint;
    const wantsPlace = candidates.some((candidate) => candidate.targeting.locationIds.length > 0);
    const locationIds =
      (request.facts.locationIds?.length ?? 0) > 0 ||
      point === undefined ||
      !wantsPlace ||
      this.subjects === undefined
        ? (request.facts.locationIds ?? [])
        : await this.subjects.placeLineageAt(point);
    return {
      ...request.facts,
      ...(categoryIds.length === 0 ? {} : { categoryIds }),
      ...(locationIds.length === 0 ? {} : { locationIds }),
      placement: request.placement,
      interests: await this.interestsOf(request.viewer.userId),
    };
  }

  /** TASK-315 · the pricing rule; first price when the row cannot be read, the rule since P79. */
  private async auctionPricing(): Promise<AdAuctionPricing> {
    try {
      return await this.config.get('ads.auction_pricing');
    } catch (error) {
      if (error instanceof ConfigValueUnavailableError) return 'first';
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

/**
 * The spend counters an enterprise line's campaigns share — "location
 * campaigns from one budget" (feature map §27). Namespaced so a line id can
 * never be read as a campaign's.
 */
export function lineBudgetId(lineId: string): string {
  return `line:${lineId}`;
}
