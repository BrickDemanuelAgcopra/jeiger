/**
 * The ads rules (P79 · `ADS-1`, `ADS-2`; PDD §13; ADR-087): the auction's
 * order, the floor/ceiling clamp, pacing, invalid clicks, the campaign
 * lifecycle and where a sponsored unit sits in a list. Properties where the
 * claim is general, examples where it is a specific decision.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

/** Four ids the boost-surface block below tells apart. */
const EVENT_A = '33333333-3333-4333-8333-333333333333';
const EVENT_B = '44444444-4444-4444-8444-444444444444';
const EVENT_C = '55555555-5555-4555-8555-555555555555';
const OTHER_ID = '66666666-6666-4666-8666-666666666666';

import {
  AD_CAMPAIGN_STATUSES,
  AD_CAMPAIGN_TERMINAL,
  AD_CAMPAIGN_TRANSITIONS,
  BOOST_REFUSALS_LEFT_TO_THE_API,
  BOOST_SURFACE_REFUSALS,
  DENY_REASONS,
  AD_PLACEMENTS,
  AD_PLACEMENTS_ADDED_LATER,
  AdCampaignWriteSchema,
  AdEventBoostPurchaseSchema,
  AdInventorySchema,
  AdTargetingSchema,
  AdWeightsSchema,
  CLOSED_AD_INVENTORY,
  adAverageCostPerClickMinor,
  adClickThroughRate,
  MILLIS_PER_MINOR,
  PERSONAL_PROMOTION_KINDS,
  PROMOTION_RULES,
  adDestinationOf,
  adRelevance,
  adSlotPositions,
  BOOST_COUNTED_STATUSES,
  ORGANIZER_BOOST_REFUSALS,
  advertiserKeyOf,
  affordableMillis,
  boostIsCounted,
  boostsForEvent,
  campaignCancellableByBuyer,
  type AdCampaign,
  campaignDayOf,
  canTransitionCampaign,
  chargeMillis,
  classifyClick,
  clearingPrice,
  effectiveCpm,
  expectedCtr,
  interleaveSponsored,
  isPersonalPromotionKind,
  keywordMatches,
  millisToMinor,
  packagePriceFor,
  paceAllows,
  placementAccepts,
  rankAdCandidates,
  relatedByCategory,
  secondPriceMinor,
  selectAdWinners,
  targetingMatches,
  type AdAuctionCandidate,
  type AdWeights,
  type ClickFacts,
  type InvalidClickRules,
  type PacingState,
} from '../src/index.js';

const PRIOR = { clicks: 1, impressions: 100 };
const WEIGHTS: AdWeights = {
  relevance: { keyword: 2, category: 1, geo: 1, interest: 1 },
  ctrPrior: PRIOR,
};
const targeting = (partial: Partial<ReturnType<typeof AdTargetingSchema.parse>> = {}) =>
  AdTargetingSchema.parse(partial);
const business = (id: string) => ({ type: 'business' as const, id });

function candidate(
  overrides: Partial<AdAuctionCandidate> & { campaignId: string },
): AdAuctionCandidate {
  return {
    owner: { type: 'business', id: `b-${overrides.campaignId}` },
    subject: { type: 'product', id: `p-${overrides.campaignId}` },
    bidModel: 'cpm',
    bidMinor: 100,
    quality: 1,
    relevance: 1,
    performance: { impressions: 0, clicks: 0 },
    ...overrides,
  };
}

const arbCandidate = fc.record({
  campaignId: fc.uuid(),
  bidModel: fc.constantFrom('cpc' as const, 'cpm' as const),
  bidMinor: fc.integer({ min: 1, max: 100_000 }),
  quality: fc.double({ min: 0.01, max: 1, noNaN: true }),
  relevance: fc.double({ min: 0.01, max: 1, noNaN: true }),
  impressions: fc.integer({ min: 0, max: 1_000_000 }),
  clicks: fc.integer({ min: 0, max: 1_000_000 }),
});

describe('the auction — rank = eCPM × quality × relevance', () => {
  it('orders by rank, descending, and is a total order independent of input order', () => {
    fc.assert(
      fc.property(fc.array(arbCandidate, { maxLength: 20 }), fc.string(), (raw, seed) => {
        const candidates = raw.map((entry) =>
          candidate({
            campaignId: entry.campaignId,
            bidModel: entry.bidModel,
            bidMinor: entry.bidMinor,
            quality: entry.quality,
            relevance: entry.relevance,
            performance: {
              impressions: entry.impressions,
              clicks: Math.min(entry.clicks, entry.impressions),
            },
          }),
        );
        const ranked = rankAdCandidates(candidates, PRIOR, seed);
        for (let index = 1; index < ranked.length; index += 1) {
          expect(ranked[index - 1]!.rank).toBeGreaterThanOrEqual(ranked[index]!.rank);
        }
        const reversed = rankAdCandidates(candidates.toReversed(), PRIOR, seed);
        expect(reversed.map((entry) => entry.candidate.campaignId)).toEqual(
          ranked.map((entry) => entry.candidate.campaignId),
        );
      }),
    );
  });

  it('is monotone: raising a bid, the quality or the relevance never lowers the rank', () => {
    fc.assert(
      fc.property(arbCandidate, fc.integer({ min: 1, max: 1000 }), (entry, bump) => {
        const base = candidate({
          campaignId: 'a',
          bidModel: entry.bidModel,
          bidMinor: entry.bidMinor,
          quality: entry.quality / 2,
          relevance: entry.relevance / 2,
        });
        const rankOf = (value: AdAuctionCandidate) =>
          rankAdCandidates([value], PRIOR, 's')[0]!.rank;
        expect(rankOf({ ...base, bidMinor: base.bidMinor + bump })).toBeGreaterThanOrEqual(
          rankOf(base),
        );
        expect(rankOf({ ...base, quality: base.quality * 2 })).toBeGreaterThanOrEqual(rankOf(base));
        expect(rankOf({ ...base, relevance: base.relevance * 2 })).toBeGreaterThanOrEqual(
          rankOf(base),
        );
      }),
    );
  });

  it('values a CPC bid by its expected click-through, so a clicked ad beats an unclicked one at the same bid', () => {
    const clicked = candidate({
      campaignId: 'clicked',
      bidModel: 'cpc',
      performance: { impressions: 1000, clicks: 100 },
    });
    const ignored = candidate({
      campaignId: 'ignored',
      bidModel: 'cpc',
      performance: { impressions: 1000, clicks: 0 },
    });
    expect(
      rankAdCandidates([ignored, clicked], PRIOR, 's').map((entry) => entry.candidate.campaignId),
    ).toEqual(['clicked', 'ignored']);
    // A new CPC campaign is valued at the prior: 50p × 1% × 1000 = a 500 eCPM.
    expect(effectiveCpm('cpc', 50, expectedCtr({ impressions: 0, clicks: 0 }, PRIOR))).toBeCloseTo(
      500,
    );
    expect(effectiveCpm('cpm', 250, 0.5)).toBe(250);
  });

  it('rotates equal bidders between requests rather than always favouring one', () => {
    const a = candidate({ campaignId: '00000000-0000-4000-8000-00000000000a' });
    const b = candidate({ campaignId: '00000000-0000-4000-8000-00000000000b' });
    const winners = new Set(
      Array.from(
        { length: 50 },
        (_, index) => rankAdCandidates([a, b], PRIOR, `seed-${index}`)[0]!.candidate.campaignId,
      ),
    );
    expect(winners.size).toBe(2);
  });

  it('takes at most one winner per advertiser and per subject', () => {
    const ranked = [
      { owner: business('x'), subject: { type: 'product' as const, id: '1' } },
      { owner: business('x'), subject: { type: 'product' as const, id: '2' } },
      { owner: business('y'), subject: { type: 'product' as const, id: '1' } },
      { owner: business('z'), subject: { type: 'product' as const, id: '3' } },
    ];
    expect(selectAdWinners(ranked, 3)).toEqual([ranked[0], ranked[3]]);
    expect(selectAdWinners(ranked, 1)).toEqual([ranked[0]]);
  });

  /*
   * P87a. The rule is about an *advertiser*, not a business: an organizer with
   * two boosted events is one person buying two slots, which is the thing the
   * business rule exists to refuse. Keying on a bare id would also let a
   * business id and an account id collide, which `advertiserKeyOf` namespaces.
   */
  it('counts an organizer as one advertiser, and never confuses one with a business', () => {
    const ranked = [
      {
        owner: { type: 'organizer' as const, id: 'u' },
        subject: { type: 'event' as const, id: '1' },
      },
      {
        owner: { type: 'organizer' as const, id: 'u' },
        subject: { type: 'event' as const, id: '2' },
      },
      {
        owner: { type: 'business' as const, id: 'u' },
        subject: { type: 'event' as const, id: '3' },
      },
    ];
    expect(selectAdWinners(ranked, 3)).toEqual([ranked[0], ranked[2]]);
  });

  it('namespaces an advertiser key by owner type', () => {
    expect(advertiserKeyOf({ type: 'organizer', id: 'u' })).not.toBe(
      advertiserKeyOf({ type: 'business', id: 'u' }),
    );
  });

  /*
   * A person may buy the Event Boost and nothing else: a featured masonry
   * placement promotes a product, and a product belongs to a business.
   */
  it('lets a person buy only the Event Boost', () => {
    expect(PERSONAL_PROMOTION_KINDS).toEqual(['event_boost']);
    expect(isPersonalPromotionKind('event_boost')).toBe(true);
    expect(isPersonalPromotionKind('featured_masonry')).toBe(false);
    expect(isPersonalPromotionKind('auction')).toBe(false);
    for (const kind of PERSONAL_PROMOTION_KINDS) {
      expect(PROMOTION_RULES[kind].subject).toBe('event');
    }
  });
});

describe('AdEventBoostPurchaseSchema — an organizer buying a boost', () => {
  const valid = {
    packageId: '11111111-1111-4111-8111-111111111111',
    eventId: '22222222-2222-4222-8222-222222222222',
    creative: { headline: 'Come along', body: null, imageMediaId: null, cta: 'view' as const },
  };

  it('names an event and never a subject kind the buyer chose', () => {
    expect(AdEventBoostPurchaseSchema.parse(valid).eventId).toBe(valid.eventId);
    expect(
      AdEventBoostPurchaseSchema.safeParse({
        ...valid,
        subject: { type: 'business', id: valid.eventId },
      }).success,
    ).toBe(false);
  });

  /* Feature map §11 asks for "geo & interest targeting" in those words. */
  it('accepts geo and interest targeting, and refuses an auction’s query dials', () => {
    const parsed = AdEventBoostPurchaseSchema.parse({
      ...valid,
      targeting: { countries: ['GB'], interests: ['hiking'] },
    });
    // An omitted dimension keeps `AdTargetingSchema`'s empty default, which
    // `targetingMatches` reads as "any" — so a buyer who names two dials has
    // not silently narrowed the other two.
    expect(parsed.targeting).toEqual({
      countries: ['GB'],
      interests: ['hiking'],
      locationIds: [],
      platforms: [],
    });
    expect(
      AdEventBoostPurchaseSchema.safeParse({ ...valid, targeting: { keywords: ['x'] } }).success,
    ).toBe(false);
    expect(
      AdEventBoostPurchaseSchema.safeParse({ ...valid, targeting: { categoryIds: [] } }).success,
    ).toBe(false);
  });
});

describe('clearingPrice — the fee_schedule floor and ceiling', () => {
  it('never charges outside [floor, ceiling] and never above the bid', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.option(fc.integer({ min: 0, max: 1_000_000 }), { nil: null }),
        fc.option(fc.integer({ min: 1, max: 1_000_000 }), { nil: null }),
        (bid, floor, ceiling) => {
          fc.pre(floor === null || ceiling === null || floor <= ceiling);
          const { eligible, priceMinor } = clearingPrice(bid, floor, ceiling);
          if (!eligible) {
            expect(floor !== null && bid < floor).toBe(true);
            return;
          }
          expect(priceMinor).toBeLessThanOrEqual(bid);
          if (floor !== null) expect(priceMinor).toBeGreaterThanOrEqual(floor);
          if (ceiling !== null) expect(priceMinor).toBeLessThanOrEqual(ceiling);
        },
      ),
    );
  });

  it('drops a bid under the floor from the auction rather than charging it less', () => {
    expect(clearingPrice(40, 50, null)).toEqual({ eligible: false, priceMinor: 0 });
    expect(clearingPrice(900, 50, 500)).toEqual({ eligible: true, priceMinor: 500 });
    expect(clearingPrice(120, null, null)).toEqual({ eligible: true, priceMinor: 120 });
  });
});

describe('report ratios — unmeasured is null, never zero (TASK-317)', () => {
  it('divides clicks by impressions and spend by clicks', () => {
    expect(adClickThroughRate({ impressions: 200, clicks: 5 })).toBe(0.025);
    expect(adAverageCostPerClickMinor({ spendMinor: 1000, clicks: 3 })).toBe(333);
    expect(adAverageCostPerClickMinor({ spendMinor: 1001, clicks: 2 })).toBe(501);
  });

  it('answers null where there is nothing to divide by', () => {
    expect(adClickThroughRate({ impressions: 0, clicks: 0 })).toBeNull();
    expect(adAverageCostPerClickMinor({ spendMinor: 500, clicks: 0 })).toBeNull();
  });

  it('never reports a rate above one, and is exact for whole ratios', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1e9 }),
        fc.integer({ min: 0, max: 1e9 }),
        (shown, n) => {
          const rate = adClickThroughRate({ impressions: shown, clicks: n });
          expect(rate).not.toBeNull();
          expect(rate).toBeGreaterThanOrEqual(0);
          expect(rate).toBeLessThanOrEqual(1);
          expect(adAverageCostPerClickMinor({ spendMinor: n * shown, clicks: shown })).toBe(n);
        },
      ),
    );
  });
});

describe('secondPriceMinor — the least that still wins (TASK-315)', () => {
  it('is never above the bid, never under the floor, and still beats the runner-up', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.double({ min: 0.001, max: 1_000_000, noNaN: true }),
        fc.option(fc.double({ min: 0, max: 1, noNaN: true }), { nil: null }),
        fc.option(fc.integer({ min: 0, max: 1_000_000 }), { nil: null }),
        (bidMinor, rank, share, floor) => {
          // A winner's bid is at or above the floor: `clearingPrice` dropped the rest.
          fc.pre(floor === null || floor <= bidMinor);
          // The runner-up ranks at or below the winner.
          const runnerUpRank = share === null ? null : rank * share;
          const price = secondPriceMinor({ bidMinor, rank, runnerUpRank, floorMinor: floor });
          expect(Number.isInteger(price)).toBe(true);
          expect(price).toBeGreaterThanOrEqual(1);
          // Never more than first price would charge.
          expect(price).toBeLessThanOrEqual(bidMinor);
          if (floor !== null) expect(price).toBeGreaterThanOrEqual(Math.min(floor, bidMinor));
          // Rank is proportional to the bid, so at this price the winner still ranks at or above.
          if (runnerUpRank !== null) {
            expect((rank * price) / bidMinor).toBeGreaterThanOrEqual(runnerUpRank * (1 - 1e-9));
          }
        },
      ),
    );
  });

  it('charges the floor to a lone bidder, and the bid when there is no floor either', () => {
    expect(secondPriceMinor({ bidMinor: 500, rank: 9, runnerUpRank: null, floorMinor: 50 })).toBe(
      50,
    );
    expect(secondPriceMinor({ bidMinor: 500, rank: 9, runnerUpRank: null, floorMinor: null })).toBe(
      500,
    );
  });

  it('rounds up, so a tie is never bought for less', () => {
    // 300 × 200 ÷ 300 = 200 exactly; 300 × 100 ÷ 299 = 100.33… → 101.
    expect(
      secondPriceMinor({ bidMinor: 300, rank: 300, runnerUpRank: 200, floorMinor: null }),
    ).toBe(200);
    expect(
      secondPriceMinor({ bidMinor: 300, rank: 299, runnerUpRank: 100, floorMinor: null }),
    ).toBe(101);
    // An equal runner-up costs the whole bid; a floor above the second price wins.
    expect(secondPriceMinor({ bidMinor: 300, rank: 5, runnerUpRank: 5, floorMinor: null })).toBe(
      300,
    );
    expect(secondPriceMinor({ bidMinor: 300, rank: 300, runnerUpRank: 10, floorMinor: 80 })).toBe(
      80,
    );
  });
});

describe('targeting — a hard filter; relevance scores specificity', () => {
  it('matches keywords as whole words in order', () => {
    expect(keywordMatches('pizza', 'Best  Pizza near me')).toBe(true);
    expect(keywordMatches('pizza', 'pizzeria')).toBe(false);
    expect(keywordMatches('deep dish', 'chicago deep dish pizza')).toBe(true);
    expect(keywordMatches('dish deep', 'chicago deep dish pizza')).toBe(false);
  });

  it('refuses a targeted dimension the request cannot answer', () => {
    const city = targeting({ locationIds: ['11111111-1111-4111-8111-111111111111'] });
    expect(targetingMatches(city, { placement: 'home_masonry', country: 'GB' }).eligible).toBe(
      false,
    );
    const keyword = targeting({ keywords: ['pizza'] });
    expect(targetingMatches(keyword, { placement: 'event_page' }).eligible).toBe(false);
    expect(targetingMatches(keyword, { placement: 'search', query: 'pizza' }).eligible).toBe(true);
    const mobile = targeting({ platforms: ['ios', 'android'] });
    expect(targetingMatches(mobile, { placement: 'search' }).eligible).toBe(false);
    expect(targetingMatches(mobile, { placement: 'search', platform: 'ios' }).eligible).toBe(true);
    expect(targetingMatches(mobile, { placement: 'search', platform: 'web' }).eligible).toBe(false);
  });

  it('serves an untargeted campaign everywhere, less relevantly than one that named the request', () => {
    const facts = {
      placement: 'search' as const,
      query: 'pizza',
      country: 'GB',
      categoryIds: ['c1'],
    };
    const broad = targetingMatches(targeting(), facts);
    const aimed = targetingMatches(targeting({ keywords: ['pizza'], countries: ['GB'] }), facts);
    expect(broad.eligible && aimed.eligible).toBe(true);
    expect(adRelevance(aimed, WEIGHTS.relevance)).toBeGreaterThan(
      adRelevance(broad, WEIGHTS.relevance),
    );
    // (1 + 2 + 1) / (1 + 2 + 1 + 1) — keyword and geo matched, category answerable.
    expect(adRelevance(aimed, WEIGHTS.relevance)).toBeCloseTo(4 / 5);
    expect(adRelevance(broad, WEIGHTS.relevance)).toBeCloseTo(1 / 5);
  });

  it('keeps relevance in (0, 1], and at 1 for everybody when every weight is zero', () => {
    const zero = { keyword: 0, category: 0, geo: 0, interest: 0 };
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        (hasQuery, hasCountry, targetsCountry) => {
          const facts = {
            placement: 'search' as const,
            ...(hasQuery ? { query: 'coffee' } : {}),
            ...(hasCountry ? { country: 'US' } : {}),
          };
          const match = targetingMatches(
            targeting(targetsCountry ? { countries: ['US'] } : {}),
            facts,
          );
          if (!match.eligible) return;
          const relevance = adRelevance(match, WEIGHTS.relevance);
          expect(relevance).toBeGreaterThan(0);
          expect(relevance).toBeLessThanOrEqual(1);
          expect(adRelevance(match, zero)).toBe(1);
        },
      ),
    );
  });

  it('lets each placement draw only the subjects it can render', () => {
    expect(placementAccepts('home_masonry', 'product')).toBe(true);
    expect(placementAccepts('home_masonry', 'event')).toBe(false);
    expect(placementAccepts('search', 'event')).toBe(true);
    for (const [kind, rule] of Object.entries(PROMOTION_RULES)) {
      for (const placement of rule.placements) {
        expect(placementAccepts(placement, rule.subject), `${kind} in ${placement}`).toBe(true);
      }
    }
  });
});

function state(overrides: Partial<PacingState> = {}): PacingState {
  return {
    spentTodayMillis: 0,
    spentMonthMillis: 0,
    dailyBudgetMinor: 1000,
    monthlyBudgetMinor: null,
    pacing: 'asap',
    dayFraction: 0.5,
    ...overrides,
  };
}

describe('pacing — Redis budgets never overspend', () => {
  it('never lets accepted spend pass the daily or monthly budget', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 50_000 }), { maxLength: 200 }),
        fc.integer({ min: 1, max: 1000 }),
        fc.option(fc.integer({ min: 1, max: 1000 }), { nil: null }),
        fc.constantFrom('asap' as const, 'even' as const),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (costs, daily, monthly, pacing, dayFraction) => {
          let spent = 0;
          for (const cost of costs) {
            const current = state({
              spentTodayMillis: spent,
              spentMonthMillis: spent,
              dailyBudgetMinor: daily,
              monthlyBudgetMinor: monthly,
              pacing,
              dayFraction,
            });
            if (paceAllows(current, cost)) spent += cost;
          }
          expect(spent).toBeLessThanOrEqual(daily * MILLIS_PER_MINOR);
          if (monthly !== null) expect(spent).toBeLessThanOrEqual(monthly * MILLIS_PER_MINOR);
        },
      ),
    );
  });

  it('holds even pacing to the elapsed share of the day', () => {
    // A daily budget of 1000 minor units is 1 000 000 millis; half the day is 500 000.
    expect(
      paceAllows(state({ pacing: 'even', spentTodayMillis: 400_000, dayFraction: 0.5 }), 1000),
    ).toBe(true);
    expect(
      paceAllows(state({ pacing: 'even', spentTodayMillis: 600_000, dayFraction: 0.5 }), 1000),
    ).toBe(false);
    expect(
      paceAllows(state({ pacing: 'asap', spentTodayMillis: 600_000, dayFraction: 0.5 }), 1000),
    ).toBe(true);
  });

  it('serves nothing once the budget is spent, and charges a late click only what is left', () => {
    expect(paceAllows(state({ spentTodayMillis: 1_000_000 }), 0)).toBe(false);
    expect(affordableMillis(state({ spentTodayMillis: 990_000 }), 50_000)).toBe(10_000);
    expect(affordableMillis(state({ spentTodayMillis: 1_000_000 }), 50_000)).toBe(0);
  });

  it('accrues CPM per impression and CPC per click, and rounds invoices down', () => {
    expect(chargeMillis('cpm', 'impression', 250)).toBe(250);
    expect(chargeMillis('cpm', 'click', 250)).toBe(0);
    expect(chargeMillis('cpc', 'click', 40)).toBe(40_000);
    expect(chargeMillis('cpc', 'impression', 40)).toBe(0);
    expect(millisToMinor(1999)).toBe(1);
    expect(millisToMinor(-5)).toBe(0);
  });

  it('measures the campaign day in its own zone, DST included', () => {
    // 2026-03-29 is the UK's 23-hour day; 11:30 BST is 10:30 UTC.
    const spring = campaignDayOf(new Date('2026-03-29T10:30:00Z'), 'Europe/London');
    expect(spring.day).toBe('2026-03-29');
    expect(spring.fraction).toBeCloseTo(10.5 / 23);
    // 23:30 in New York on 1 Jan is already 2 Jan in UTC.
    expect(campaignDayOf(new Date('2026-01-02T04:30:00Z'), 'America/New_York').day).toBe(
      '2026-01-01',
    );
    expect(campaignDayOf(new Date('2026-01-02T04:30:00Z'), 'Not/AZone').day).toBe('2026-01-02');
  });
});

describe('invalid clicks', () => {
  const rules: InvalidClickRules = {
    clickWindowMinutes: 60,
    minMsAfterServe: 500,
    maxClicksPerViewerPerCampaignPerDay: 3,
    maxClicksPerIpPerHour: 20,
  };
  const served = new Date('2026-09-19T12:00:00Z');
  const facts = (overrides: Partial<ClickFacts> = {}): ClickFacts => ({
    servedAt: served,
    servedViewerKey: 'viewer',
    clickedAt: new Date(served.getTime() + 5000),
    viewerKey: 'viewer',
    alreadyClicked: false,
    advertiserMember: false,
    viewerClicksToday: 0,
    ipClicksLastHour: 1,
    ...overrides,
  });

  it('accepts an ordinary click', () => {
    expect(classifyClick(facts(), rules)).toBeNull();
  });

  it('names each heuristic', () => {
    expect(classifyClick(facts({ servedAt: null }), rules)).toBe('expired');
    expect(
      classifyClick(facts({ clickedAt: new Date(served.getTime() + 61 * 60_000) }), rules),
    ).toBe('expired');
    expect(classifyClick(facts({ alreadyClicked: true }), rules)).toBe('duplicate');
    expect(classifyClick(facts({ viewerKey: 'someone-else' }), rules)).toBe('viewer_mismatch');
    expect(classifyClick(facts({ advertiserMember: true }), rules)).toBe('self_click');
    expect(classifyClick(facts({ clickedAt: new Date(served.getTime() + 100) }), rules)).toBe(
      'too_fast',
    );
    expect(classifyClick(facts({ viewerClicksToday: 3 }), rules)).toBe('viewer_velocity');
    expect(classifyClick(facts({ ipClicksLastHour: 21 }), rules)).toBe('ip_velocity');
  });
});

describe('the campaign lifecycle', () => {
  it('names only real statuses and leaves the terminal ones with no way out', () => {
    for (const from of AD_CAMPAIGN_STATUSES) {
      for (const to of Object.keys(AD_CAMPAIGN_TRANSITIONS[from])) {
        expect(AD_CAMPAIGN_STATUSES).toContain(to);
      }
    }
    expect(AD_CAMPAIGN_TRANSITIONS.completed).toEqual({});
    expect(AD_CAMPAIGN_TRANSITIONS.cancelled).toEqual({});
  });

  it('lets only an administrator lift a suspension or decide a review', () => {
    expect(canTransitionCampaign('suspended', 'active', 'admin')).toBe(true);
    expect(canTransitionCampaign('suspended', 'active', 'advertiser')).toBe(false);
    expect(canTransitionCampaign('in_review', 'rejected', 'admin')).toBe(true);
    expect(canTransitionCampaign('in_review', 'active', 'advertiser')).toBe(false);
    expect(canTransitionCampaign('rejected', 'draft', 'advertiser')).toBe(true);
    expect(canTransitionCampaign('draft', 'active', 'advertiser')).toBe(false);
  });
});

describe('sponsored units in a list', () => {
  it('places every unit inside the list, in order, never first', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 200 }),
        fc.integer({ min: 0, max: 10 }),
        (length, slots) => {
          const positions = adSlotPositions(length, slots);
          if (length === 0) expect(positions).toEqual([]);
          for (let index = 0; index < positions.length; index += 1) {
            expect(positions[index]).toBeGreaterThanOrEqual(1);
            expect(positions[index]).toBeLessThan(length + slots);
            if (index > 0) expect(positions[index]).toBeGreaterThan(positions[index - 1]!);
          }
        },
      ),
    );
  });

  it('interleaves without losing or reordering either list', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 50 }),
        fc.integer({ min: 0, max: 5 }),
        (length, slots) => {
          const items = Array.from({ length }, (_, index) => `o${index}`);
          const units = Array.from({ length: slots }, (_, index) => `s${index}`);
          const merged = interleaveSponsored(items, units);
          expect(merged.filter((entry) => entry.startsWith('o'))).toEqual(items);
          const placed = merged.filter((entry) => entry.startsWith('s'));
          expect(placed).toEqual(units.slice(0, placed.length));
          if (length > 0) expect(placed.length).toBe(slots);
        },
      ),
    );
    expect(interleaveSponsored(['a', 'b', 'c', 'd'], ['S'])).toEqual(['a', 'b', 'S', 'c', 'd']);
  });
});

describe('schemas', () => {
  it('ships a closed inventory that parses', () => {
    expect(AdInventorySchema.parse(CLOSED_AD_INVENTORY)).toEqual(CLOSED_AD_INVENTORY);
    for (const placement of AD_PLACEMENTS) {
      expect(CLOSED_AD_INVENTORY[placement]).toMatchObject({ enabled: false, slots: 0 });
    }
  });

  it('reads a row stored before a placement existed as closed there (TASK-314)', () => {
    const open = { enabled: true, slots: 2, frequencyCapPerDay: null, bidModels: ['cpc'] };
    const stored = Object.fromEntries(
      AD_PLACEMENTS.filter((placement) => !AD_PLACEMENTS_ADDED_LATER.includes(placement)).map(
        (placement) => [placement, open],
      ),
    );
    const parsed = AdInventorySchema.parse(stored);
    expect(parsed.search).toEqual(open);
    for (const placement of AD_PLACEMENTS_ADDED_LATER) {
      expect(parsed[placement]).toEqual(CLOSED_AD_INVENTORY[placement]);
    }
    // An original placement missing is still a broken row, and an unknown one is refused.
    const { search: _search, ...withoutSearch } = stored;
    expect(AdInventorySchema.safeParse(withoutSearch).success).toBe(false);
    expect(AdInventorySchema.safeParse({ ...stored, billboard: open }).success).toBe(false);
  });

  it('sells a listing page to listings only, related by category (TASK-314)', () => {
    expect(placementAccepts('business_page', 'business')).toBe(true);
    for (const subject of ['product', 'event', 'organization'] as const) {
      expect(placementAccepts('business_page', subject)).toBe(false);
    }
    // Same category, parent and child, and siblings under one parent are related.
    expect(relatedByCategory(['food', 'pizza'], ['food', 'pizza'])).toBe(true);
    expect(relatedByCategory(['food', 'pizza'], ['food'])).toBe(true);
    expect(relatedByCategory(['food', 'pizza'], ['food', 'sushi'])).toBe(true);
    expect(relatedByCategory(['food', 'pizza'], ['home', 'plumbing'])).toBe(false);
    // An unfiled listing is nobody's competitor.
    expect(relatedByCategory([], ['food'])).toBe(false);
    expect(relatedByCategory(['food'], [])).toBe(false);
  });

  it('refuses a prior with more clicks than impressions', () => {
    expect(
      AdWeightsSchema.safeParse({ ...WEIGHTS, ctrPrior: { clicks: 5, impressions: 1 } }).success,
    ).toBe(false);
  });

  it('refuses a campaign whose placement cannot show its subject', () => {
    const body = {
      name: 'Autumn',
      objective: 'traffic',
      subject: { type: 'event', id: '11111111-1111-4111-8111-111111111111' },
      placements: ['home_masonry'],
      bidModel: 'cpc',
      bidMinor: 50,
      dailyBudgetMinor: 1000,
      creative: { headline: 'Come along', cta: 'view' },
    };
    expect(AdCampaignWriteSchema.safeParse(body).success).toBe(false);
    expect(AdCampaignWriteSchema.safeParse({ ...body, placements: ['search'] }).success).toBe(true);
  });

  it('prices a package by country, else globally, else not at all', () => {
    const prices = [
      { country: null, currency: 'USD', amountMinor: 1000 },
      { country: 'GB', currency: 'GBP', amountMinor: 800 },
    ];
    expect(packagePriceFor(prices, 'GB')?.amountMinor).toBe(800);
    expect(packagePriceFor(prices, 'FR')?.amountMinor).toBe(1000);
    expect(packagePriceFor(prices.slice(1), 'FR')).toBeNull();
  });

  it('builds the destination path of each subject', () => {
    expect(adDestinationOf({ type: 'business', id: 'x' })).toBe('/businesses/x');
    expect(adDestinationOf({ type: 'product', id: 'y' })).toBe('/products/y');
    expect(adDestinationOf({ type: 'event', id: 'z' })).toBe('/events/z');
  });
});

/*
 * ---------------------------------------------------------------------------
 * What a surface over an organizer's boosts applies (P87e · TASK-087e)
 * ---------------------------------------------------------------------------
 */

describe('an organizer’s boosts, as a screen reads them', () => {
  const campaign = (over: Partial<AdCampaign>): AdCampaign => ({
    id: '11111111-1111-4111-8111-111111111111',
    owner: { type: 'organizer', id: '22222222-2222-4222-8222-222222222222' },
    kind: 'event_boost',
    status: 'active',
    name: 'Event Boost',
    objective: 'conversions',
    subject: { type: 'event', id: EVENT_A },
    placements: ['search'],
    targeting: {
      countries: [],
      locationIds: [],
      keywords: [],
      categoryIds: [],
      interests: [],
      platforms: [],
    },
    bidModel: null,
    bidMinor: null,
    dailyBudgetMinor: null,
    monthlyBudgetMinor: null,
    pacing: 'even',
    limits: { impressionsPerDay: null, clicksPerDay: null },
    currency: 'USD',
    timezone: 'UTC',
    startsAt: null,
    endsAt: null,
    enterpriseProduct: null,
    audienceId: null,
    packageId: null,
    priceMinor: 1000,
    creative: {
      headline: 'Come along',
      body: null,
      imageMediaId: null,
      cta: 'view',
      reviewStatus: 'approved',
      reviewNote: null,
      quality: 1,
    },
    statusNote: null,
    createdAt: '2026-09-24T00:00:00.000Z',
    updatedAt: '2026-09-24T00:00:00.000Z',
    ...over,
  });

  it('picks out only the boosts of the event whose screen is asking', () => {
    const mine = campaign({});
    const other = campaign({ id: OTHER_ID, subject: { type: 'event', id: EVENT_B } });
    expect(boostsForEvent([mine, other], EVENT_A)).toEqual([mine]);
    expect(boostsForEvent([mine, other], EVENT_B)).toEqual([other]);
    expect(boostsForEvent([mine, other], EVENT_C)).toEqual([]);
  });

  it('never picks a subject that is not an event, whatever its id says', () => {
    // A person can only have bought an `event_boost`, so a product subject
    // carrying the event's id is a shape to leave alone rather than guess at.
    const product = campaign({ subject: { type: 'product', id: EVENT_A } });
    expect(boostsForEvent([product], EVENT_A)).toEqual([]);
  });

  it('counts exactly the statuses `liveBoostCount` counts, and no others', () => {
    /*
     * The list restates the owner's SQL predicate. Asserting it against
     * "not terminal" is the mistake this test exists to refuse: `rejected` and
     * `suspended` are both non-terminal and neither is counted.
     */
    expect([...BOOST_COUNTED_STATUSES]).toEqual([
      'awaiting_payment',
      'in_review',
      'active',
      'paused',
    ]);
    const uncounted = AD_CAMPAIGN_STATUSES.filter(
      (status) => !boostIsCounted(campaign({ status })),
    );
    expect(uncounted).toEqual(['draft', 'rejected', 'suspended', 'completed', 'cancelled']);
    for (const status of AD_CAMPAIGN_TERMINAL) {
      expect(boostIsCounted(campaign({ status }))).toBe(false);
    }
  });

  it('offers Cancel exactly where the transition table lets the buyer cancel', () => {
    // Derived, never hand-listed: a transition added later is already drawn.
    for (const status of AD_CAMPAIGN_STATUSES) {
      expect(campaignCancellableByBuyer(status)).toBe(
        AD_CAMPAIGN_TRANSITIONS[status].cancelled?.includes('advertiser') ?? false,
      );
    }
    expect(campaignCancellableByBuyer('active')).toBe(true);
    expect(campaignCancellableByBuyer('awaiting_payment')).toBe(true);
    expect(campaignCancellableByBuyer('completed')).toBe(false);
    expect(campaignCancellableByBuyer('cancelled')).toBe(false);
  });

  it('keeps the refusal catalogue closed and free of duplicates', () => {
    expect(new Set(ORGANIZER_BOOST_REFUSALS).size).toBe(ORGANIZER_BOOST_REFUSALS.length);
    // The two a surface most needs a sentence for: the switch and the cap.
    expect(ORGANIZER_BOOST_REFUSALS).toContain('boost_unavailable');
    expect(ORGANIZER_BOOST_REFUSALS).toContain('too_many_boosts');
  });

  it('leaves exactly three refusals to the API and words the rest (P87f)', () => {
    /*
     * `too_many_boosts` carries `ads.organizer_boosts_max`, which no client can
     * read, and the two payment codes never reach a client at all — they are
     * 503s, and a 5xx is stripped of its message and its details (q680). Both
     * surfaces have to make the same three exceptions, which is why the list is
     * here rather than twice.
     */
    expect([...BOOST_REFUSALS_LEFT_TO_THE_API]).toEqual([
      'too_many_boosts',
      'not_payable',
      'unconfigured',
    ]);
    for (const code of BOOST_REFUSALS_LEFT_TO_THE_API) {
      expect(ORGANIZER_BOOST_REFUSALS).toContain(code);
      expect(BOOST_SURFACE_REFUSALS).not.toContain(code);
    }
  });

  it('gives a surface every other module code, every can() step and the 503 envelope', () => {
    for (const code of ORGANIZER_BOOST_REFUSALS) {
      expect(BOOST_SURFACE_REFUSALS.includes(code)).toBe(
        !BOOST_REFUSALS_LEFT_TO_THE_API.includes(code),
      );
    }
    for (const step of DENY_REASONS) expect(BOOST_SURFACE_REFUSALS).toContain(step);
    /*
     * The envelope code of a 503, which is all a 5xx ever carries. Without it a
     * deployment that cannot take payments says "an unexpected error occurred"
     * to somebody who has just pressed Pay.
     */
    expect(BOOST_SURFACE_REFUSALS).toContain('service_unavailable');
    expect(new Set(BOOST_SURFACE_REFUSALS).size).toBe(BOOST_SURFACE_REFUSALS.length);
  });
});
