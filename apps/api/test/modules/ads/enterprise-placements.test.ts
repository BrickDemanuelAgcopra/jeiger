/* oxlint-disable no-await-in-loop -- each serve must see the counters the previous one moved. */
/**
 * **Acceptance — enterprise placement tests** (P101c · `ADS-3`; TASK-101c;
 * ADR-143): each placement is served, labelled and charged — or refused —
 * exactly as its contract says, and a placeholder placement serves nothing.
 *
 * Everything that decides is real: `GET /ads/serve` (`AdsController`, which
 * labels every unit), `AdServer`, `AdCandidateCache`, `EnterpriseServingService`,
 * the Redis counters and `ClickService`. The stores, the organization port and
 * the founder's plan are in-memory fixtures — what the SQL reads is the
 * integration suite's (`enterprise-ads.integration.test.ts`).
 */

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  AdServeResponseSchema,
  AdTargetingSchema,
  CLOSED_AD_INVENTORY,
  ENTERPRISE_AD_PRODUCTS,
  campaignDayOf,
  type AdContractBillingStatus,
  type AdContractStatus,
  type AdInventory,
  type AdPlacement,
  locationBudgetId,
  type BrandLocation,
  type EnterpriseAdProduct,
  type EnterprisePricing,
} from '@jeiger/contracts';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import { AdsController } from '../../../src/modules/ads/ads.controller.js';
import { adKeys } from '../../../src/modules/ads/ads.constants.js';
import { AdServeQueryDto } from '../../../src/modules/ads/ads.dto.js';
import type {
  AdCampaignRow,
  AdContractLineRow,
  AdContractRow,
} from '../../../src/modules/ads/entities/ads.entities.js';
import type { ContractWithLines } from '../../../src/modules/ads/enterprise/enterprise-ads.store.js';
import { EnterpriseServingService } from '../../../src/modules/ads/enterprise/enterprise-serving.service.js';
import { AdCandidateCache } from '../../../src/modules/ads/serving/ad-candidate.cache.js';
import { AdCountersService } from '../../../src/modules/ads/serving/ad-counters.service.js';
import { AdServer, lineBudgetId } from '../../../src/modules/ads/serving/ad-server.service.js';
import { ClickService } from '../../../src/modules/ads/serving/click.service.js';
import { ViewerKeysService } from '../../../src/modules/ads/serving/viewer-keys.service.js';
import type { OrganizationFacts } from '../../../src/modules/business/organizations/organization-locations.port.js';
import { FakeAdsRedis, FakeEntitlements, FakeFlags, fakeConfig } from './support/ads-fakes.js';

const NOW = new Date('2026-11-10T12:00:00Z');
const DAY = campaignDayOf(NOW, 'Europe/London').day;

// Every collaborator reads the clock with `new Date()`; the serve route passes no `now`.
beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterAll(() => {
  vi.useRealTimers();
});

const id = (n: number) => `10c10c10-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ORG = id(1);
const FOUNDER = id(2);
const LOC_A = id(11); // in city A
const LOC_B = id(12); // in city B
const PRODUCT_A = id(21);
const PRODUCT_B = id(22);
const RIVAL = id(31); // a self-serve business advertising elsewhere
const RIVAL_PRODUCT = id(32);
const VIEWER = id(41);
const COUNTRY = id(51);
const CITY_A = id(52);
const CITY_B = id(53);
const CITY_C = id(54);

const LINEAGE: Record<string, string[]> = {
  [CITY_A]: [COUNTRY, CITY_A],
  [CITY_B]: [COUNTRY, CITY_B],
  [CITY_C]: [COUNTRY, CITY_C],
};

/* ------------------------------------------------------------- fixtures */

interface LineSpec {
  readonly id: string;
  readonly product: EnterpriseAdProduct;
  readonly pricing: EnterprisePricing;
  readonly priceMinor: number;
  readonly dailyCapMinor?: number | null;
  readonly locationIds?: string[];
}

function contract(
  lines: readonly LineSpec[],
  over: Partial<AdContractRow> = {},
): ContractWithLines {
  const row = {
    id: id(900),
    organizationId: ORG,
    status: 'active' as AdContractStatus,
    billingStatus: 'active' as AdContractBillingStatus,
    currency: 'GBP',
    timezone: 'Europe/London',
    invoicePeriod: 'monthly' as const,
    netDays: 30,
    startsOn: '2026-11-01',
    endsOn: '2027-04-30',
    note: null,
    billingUserId: FOUNDER,
    acceptedBy: FOUNDER,
    acceptedAt: new Date('2026-10-20T09:00:00Z'),
    endedBy: null,
    endedAt: null,
    endNote: null,
    createdBy: null,
    createdAt: new Date('2026-10-15T09:00:00Z'),
    updatedAt: new Date('2026-10-20T09:00:00Z'),
    ...over,
  } satisfies AdContractRow;
  return {
    contract: row,
    lines: lines.map((line): AdContractLineRow => ({
      id: line.id,
      contractId: row.id,
      product: line.product,
      pricing: line.pricing,
      priceMinor: String(line.priceMinor),
      dailyCapMinor: line.dailyCapMinor == null ? null : String(line.dailyCapMinor),
      locationIds: line.locationIds ?? [],
    })),
  };
}

function campaign(
  n: number,
  over: Partial<AdCampaignRow> & Pick<AdCampaignRow, 'subjectType' | 'subjectId'>,
): AdCampaignRow {
  return {
    id: id(500 + n),
    businessId: null,
    organizerUserId: null,
    organizationId: ORG,
    contractLineId: null,
    enterpriseProduct: 'showcase',
    audienceId: null,
    kind: 'enterprise',
    status: 'active',
    name: `Campaign ${n}`,
    objective: 'traffic',
    placements: ['search'],
    targeting: AdTargetingSchema.parse({}),
    bidModel: null,
    bidMinor: null,
    dailyBudgetMinor: null,
    monthlyBudgetMinor: null,
    pacing: 'asap',
    impressionsPerDay: null,
    clicksPerDay: null,
    currency: 'GBP',
    timezone: 'Europe/London',
    region: null,
    startsAt: null,
    endsAt: null,
    packageId: null,
    priceMinor: null,
    durationDays: null,
    paymentTransactionId: null,
    headline: `Visit ${n}`,
    body: null,
    imageMediaId: null,
    cta: 'view',
    reviewStatus: 'approved',
    reviewNote: null,
    reviewReason: null,
    quality: '1',
    statusNote: null,
    createdBy: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

/** A self-serve promotion by a business that is no part of the organization. */
function rivalPromotion(placement: AdPlacement): AdCampaignRow {
  return campaign(99, {
    businessId: RIVAL,
    organizationId: null,
    contractLineId: null,
    enterpriseProduct: null,
    kind: 'featured_masonry',
    subjectType: 'product',
    subjectId: RIVAL_PRODUCT,
    placements: [placement],
    packageId: id(990),
    priceMinor: '500',
    durationDays: 7,
  });
}

interface World {
  readonly contracts: ContractWithLines[];
  readonly campaigns: AdCampaignRow[];
  organization: OrganizationFacts;
  /** The organization's active locations, in which city each one is. */
  readonly locations: Map<string, string>;
  readonly grants: Set<string>;
  /** TASK-335 · campaign → (location → its own daily budget, minor units). */
  budgets?: Map<string, Map<string, number>>;
}

function world(contracts: ContractWithLines[], campaigns: AdCampaignRow[]): World {
  return {
    contracts,
    campaigns,
    organization: { id: ORG, name: 'Brand', status: 'active', ownerUserId: FOUNDER },
    locations: new Map([
      [LOC_A, CITY_A],
      [LOC_B, CITY_B],
    ]),
    grants: new Set(['enterprise.ads']),
  };
}

const PRODUCTS: Record<string, string> = {
  [PRODUCT_A]: LOC_A,
  [PRODUCT_B]: LOC_B,
  [RIVAL_PRODUCT]: RIVAL,
};

function harness(state: World, inventory: AdInventory = openEverywhere()) {
  const redis = new FakeAdsRedis();
  const counters = new AdCountersService(redis);
  const viewers = new ViewerKeysService(counters);
  const flags = new FakeFlags();
  const config = fakeConfig({ 'ads.inventory': inventory });

  const subjects = {
    organizationOf: async (organizationId: string) =>
      organizationId === ORG ? state.organization : null,
    brandLocations: async (organizationId: string): Promise<BrandLocation[]> =>
      organizationId !== ORG || state.organization.status !== 'active'
        ? []
        : [...state.locations].map(([businessId, city]) => ({
            businessId,
            placeIds: LINEAGE[city] ?? [city],
          })),
    listingOf: async (subject: { type: string; id: string }) =>
      subject.type === 'business'
        ? subject.id
        : subject.type === 'product'
          ? (PRODUCTS[subject.id] ?? null)
          : null,
    liveSubjects: async (asked: { type: string; id: string }[]) =>
      new Set(asked.map((subject) => `${subject.type}:${subject.id}`)),
  };
  const enterprise = new EnterpriseServingService(
    {
      activeContracts: async () => state.contracts.filter((c) => c.contract.status === 'active'),
      locationBudgetsOf: async () => state.budgets ?? new Map<string, Map<string, number>>(),
    } as never,
    subjects as never,
    {
      can: async (_c: unknown, key: string) => new FakeEntitlements(state.grants).can(_c, key),
    } as never,
    { rolesOf: async () => [] } as never,
  );
  const cache = new AdCandidateCache(
    {
      servingCampaigns: async () =>
        state.campaigns.filter((row) => row.status === 'active' && row.reviewStatus === 'approved'),
      advertisersOfStatus: async () => new Map(),
      performanceSince: async () => new Map(),
    } as never,
    subjects as never,
    {} as never,
    config as never,
    enterprise,
  );
  const server = new AdServer(
    cache,
    counters,
    viewers,
    flags as never,
    new FakeEntitlements(new Set()) as never,
    config as never,
  );
  const controller = new AdsController(
    server,
    {} as never,
    {} as never,
    {
      ancestors: async (place: string) => (LINEAGE[place] ?? [place]).map((node) => ({ id: node })),
    } as never,
    { cardsFor: async () => new Map() } as never,
  );
  const clicks = new ClickService(
    counters,
    viewers,
    { grantsOf: async () => [] } as never,
    config as never,
  );

  /** `GET /ads/serve`, parsed with the schema every client parses it with. */
  const serve = async (query: Record<string, unknown>) => {
    cache.invalidate();
    const dto = plainToInstance(AdServeQueryDto, query);
    expect(validateSync(dto)).toEqual([]);
    const answer = await controller.serve(
      {
        user: { id: VIEWER },
        ip: '203.0.113.9',
        headers: { 'user-agent': 'test' },
        geo: { country: 'GB' },
      } as never,
      dto,
    );
    return AdServeResponseSchema.parse(answer);
  };
  const lineSpend = (lineId: string) => redis.number(adKeys.spendDay(lineBudgetId(lineId), DAY));
  const statSpend = (campaignId: string, placement: AdPlacement) =>
    redis.number(adKeys.stat('spend', campaignId, DAY, placement));
  const click = (impressionId: string, at = new Date(NOW.getTime() + 5000)) =>
    clicks.click({ impressionId, userId: VIEWER, ip: '203.0.113.9', userAgent: 'test', now: at });

  return { serve, flags, redis, lineSpend, statSpend, click, cache };
}

function openEverywhere(): AdInventory {
  const open = { enabled: true, slots: 3, frequencyCapPerDay: null, bidModels: ['cpc', 'cpm'] };
  return {
    ...CLOSED_AD_INVENTORY,
    search: open,
    home_masonry: open,
    product_feed: open,
  } as AdInventory;
}

/** Kept so each call site reads as "at the test's instant"; the clock is faked above. */
function atNow<T>(work: () => Promise<T>): Promise<T> {
  return work();
}

/* ---------------------------------------------------------------- tests */

const SHOWCASE_LINE = id(701);
const SPOTLIGHT_LINE = id(702);
const ENHANCED_LINE = id(703);

describe('Showcase — the brand unit in search', () => {
  const lines: LineSpec[] = [
    { id: SHOWCASE_LINE, product: 'showcase', pricing: 'cpm', priceMinor: 900, dailyCapMinor: 50 },
  ];
  const brand = campaign(1, {
    contractLineId: SHOWCASE_LINE,
    subjectType: 'organization',
    subjectId: ORG,
  });

  it('is served as the location in the city searched, labelled, and charged its CPM to the line', async () => {
    const { serve, lineSpend, statSpend } = harness(world([contract(lines)], [brand]));
    const answer = await atNow(() => serve({ placement: 'search', locationId: CITY_A }));
    expect(answer.units).toHaveLength(1);
    const [unit] = answer.units;
    expect(unit).toMatchObject({
      sponsored: true,
      placement: 'search',
      campaignId: brand.id,
      owner: { type: 'organization', id: ORG },
      subject: { type: 'business', id: LOC_A },
      destination: `/businesses/${LOC_A}`,
    });
    // CPM: 900 minor units per thousand is 900 millis an impression, from the line's budget.
    expect(lineSpend(SHOWCASE_LINE)).toBe(900);
    expect(statSpend(brand.id, 'search')).toBe(900);
  });

  it('is not served for a city where the brand has no location', async () => {
    const { serve, lineSpend } = harness(world([contract(lines)], [brand]));
    const answer = await atNow(() => serve({ placement: 'search', locationId: CITY_C }));
    expect(answer.units).toEqual([]);
    expect(lineSpend(SHOWCASE_LINE)).toBe(0);
  });

  it('is drawn only as a location the line covers', async () => {
    const narrow = [{ ...lines[0]!, locationIds: [LOC_B] }];
    const { serve } = harness(world([contract(narrow)], [brand]));
    expect((await atNow(() => serve({ placement: 'search', locationId: CITY_A }))).units).toEqual(
      [],
    );
    const inB = await atNow(() => serve({ placement: 'search', locationId: CITY_B }));
    expect(inB.units[0]?.subject).toEqual({ type: 'business', id: LOC_B });
  });

  it('stops when the line’s one daily cap is spent — for every campaign under it', async () => {
    const second = campaign(2, {
      contractLineId: SHOWCASE_LINE,
      subjectType: 'business',
      subjectId: LOC_A,
    });
    // A cap of 2 minor units is 2 000 millis: two impressions at 900, not three.
    const capped = [{ ...lines[0]!, dailyCapMinor: 2 }];
    const { serve, lineSpend } = harness(world([contract(capped)], [brand, second]));
    const served: number[] = [];
    for (let attempt = 0; attempt < 4; attempt += 1) {
      served.push(
        (await atNow(() => serve({ placement: 'search', locationId: CITY_A }))).units.length,
      );
    }
    expect(served.reduce((sum, n) => sum + n, 0)).toBe(2);
    expect(lineSpend(SHOWCASE_LINE)).toBe(1800);
  });

  it('a CPC Showcase costs nothing to serve and its price at a valid click, from the line', async () => {
    const cpc = [{ ...lines[0]!, pricing: 'cpc' as const, priceMinor: 35, dailyCapMinor: 100 }];
    const { serve, lineSpend, statSpend, click } = harness(world([contract(cpc)], [brand]));
    const answer = await atNow(() => serve({ placement: 'search', locationId: CITY_A }));
    expect(lineSpend(SHOWCASE_LINE)).toBe(0);
    const destination = await click(answer.units[0]?.impressionId ?? '');
    expect(destination).toBe(`/businesses/${LOC_A}`);
    expect(lineSpend(SHOWCASE_LINE)).toBe(35_000);
    expect(statSpend(brand.id, 'search')).toBe(35_000);
  });
});

describe('a budget per location (TASK-335 · ADS-5)', () => {
  const lines: LineSpec[] = [
    { id: SHOWCASE_LINE, product: 'showcase', pricing: 'cpm', priceMinor: 900, dailyCapMinor: 50 },
  ];
  const brand = campaign(1, {
    contractLineId: SHOWCASE_LINE,
    subjectType: 'organization',
    subjectId: ORG,
  });
  const spentAt = (redis: { number(key: string): number }, location: string) =>
    redis.number(adKeys.spendDay(locationBudgetId(brand.id, location), DAY));

  it('a location that has spent its budget stops serving while the others continue', async () => {
    const state = world([contract(lines)], [brand]);
    // 1 minor unit a day in city A is 1 000 millis: two impressions at 900 reach it.
    state.budgets = new Map([[brand.id, new Map([[LOC_A, 1]])]]);
    const { serve, redis, lineSpend } = harness(state);
    const inA = () => atNow(() => serve({ placement: 'search', locationId: CITY_A }));
    const inB = () => atNow(() => serve({ placement: 'search', locationId: CITY_B }));

    expect((await inA()).units).toHaveLength(1);
    expect((await inA()).units).toHaveLength(1);
    expect(spentAt(redis, LOC_A)).toBe(1800);
    // City A is spent for today; the line itself has plenty left.
    expect((await inA()).units).toEqual([]);
    expect((await inA()).units).toEqual([]);
    expect(spentAt(redis, LOC_A)).toBe(1800);

    const elsewhere = await inB();
    expect(elsewhere.units[0]?.subject).toEqual({ type: 'business', id: LOC_B });
    // A location with no budget of its own keeps no count and is limited only by the line.
    expect(spentAt(redis, LOC_B)).toBe(0);
    expect(lineSpend(SHOWCASE_LINE)).toBe(2700);
  });

  it('a search about no place draws a location that still has budget', async () => {
    const state = world([contract(lines)], [brand]);
    state.budgets = new Map([[brand.id, new Map([[LOC_A, 1]])]]);
    const { serve, redis } = harness(state);
    // City A's budget is already spent today.
    await redis.incrby(adKeys.spendDay(locationBudgetId(brand.id, LOC_A), DAY), 1000);
    const drawn: string[] = [];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const answer = await atNow(() => serve({ placement: 'search' }));
      drawn.push(...answer.units.map((unit) => unit.subject.id));
    }
    expect(drawn).toEqual(Array.from({ length: 6 }, () => LOC_B));
  });

  it('a paid click counts for the location the unit was drawn as', async () => {
    const cpc = [{ ...lines[0]!, pricing: 'cpc' as const, priceMinor: 35, dailyCapMinor: 100 }];
    const state = world([contract(cpc)], [brand]);
    // 30 minor units in city A: one click at 35 reaches it.
    state.budgets = new Map([[brand.id, new Map([[LOC_A, 30]])]]);
    const { serve, redis, click } = harness(state);
    const inA = () => atNow(() => serve({ placement: 'search', locationId: CITY_A }));

    const first = await inA();
    await click(first.units[0]?.impressionId ?? '');
    // What the click was charged is what the location is counted.
    expect(spentAt(redis, LOC_A)).toBe(35_000);
    expect((await inA()).units).toEqual([]);
    // The brand's other location is untouched by it.
    const elsewhere = await atNow(() => serve({ placement: 'search', locationId: CITY_B }));
    expect(elsewhere.units[0]?.subject).toEqual({ type: 'business', id: LOC_B });
  });

  it('without budgets nothing is counted per location and nothing changes', async () => {
    const { serve, redis } = harness(world([contract(lines)], [brand]));
    expect(
      (await atNow(() => serve({ placement: 'search', locationId: CITY_A }))).units,
    ).toHaveLength(1);
    expect(spentAt(redis, LOC_A)).toBe(0);
  });
});

describe('Spotlight — a location’s product at the head of the masonry', () => {
  const spotlight = campaign(3, {
    contractLineId: SPOTLIGHT_LINE,
    enterpriseProduct: 'spotlight',
    subjectType: 'product',
    subjectId: PRODUCT_A,
    placements: ['home_masonry'],
  });

  it('a flat monthly line serves its unit, ahead of a paid promotion, and charges nothing per event', async () => {
    const flat = contract([
      { id: SPOTLIGHT_LINE, product: 'spotlight', pricing: 'flat_monthly', priceMinor: 40_000 },
    ]);
    const { serve, lineSpend, statSpend, click } = harness(
      world([flat], [rivalPromotion('home_masonry'), spotlight]),
      {
        ...openEverywhere(),
        home_masonry: {
          enabled: true,
          slots: 1,
          frequencyCapPerDay: null,
          bidModels: ['cpc', 'cpm'],
        },
      },
    );
    const answer = await atNow(() => serve({ placement: 'home_masonry' }));
    expect(answer.units.map((unit) => unit.campaignId)).toEqual([spotlight.id]);
    expect(answer.units[0]).toMatchObject({
      sponsored: true,
      subject: { type: 'product', id: PRODUCT_A },
    });
    await click(answer.units[0]?.impressionId ?? '');
    expect(lineSpend(SPOTLIGHT_LINE)).toBe(0);
    expect(statSpend(spotlight.id, 'home_masonry')).toBe(0);
  });

  it('a product of a location the line does not cover is refused', async () => {
    const narrow = contract([
      {
        id: SPOTLIGHT_LINE,
        product: 'spotlight',
        pricing: 'cpm',
        priceMinor: 500,
        dailyCapMinor: 10,
        locationIds: [LOC_B],
      },
    ]);
    const { serve } = harness(world([narrow], [spotlight]));
    expect((await atNow(() => serve({ placement: 'home_masonry' }))).units).toEqual([]);
  });

  it('a campaign whose line sells another product serves nothing', async () => {
    // The line is a Showcase's; a Spotlight campaign naming it is not priced by it.
    const wrong = contract([
      {
        id: SPOTLIGHT_LINE,
        product: 'showcase',
        pricing: 'cpm',
        priceMinor: 500,
        dailyCapMinor: 10,
      },
    ]);
    const { serve, lineSpend } = harness(world([wrong], [spotlight]));
    expect((await atNow(() => serve({ placement: 'home_masonry' }))).units).toEqual([]);
    expect(lineSpend(SPOTLIGHT_LINE)).toBe(0);
  });
});

describe('Enhanced Profile — a covered location’s own page', () => {
  const enhanced = contract([
    {
      id: ENHANCED_LINE,
      product: 'enhanced_profile',
      pricing: 'flat_monthly',
      priceMinor: 20_000,
      locationIds: [LOC_A],
    },
  ]);
  const rival = rivalPromotion('product_feed');

  it('carries no other advertiser’s unit, while an uncovered location’s page still does', async () => {
    const { serve } = harness(world([enhanced], [rival]));
    const covered = await atNow(() => serve({ placement: 'product_feed', pageSubjectId: LOC_A }));
    expect(covered.units).toEqual([]);
    const uncovered = await atNow(() => serve({ placement: 'product_feed', pageSubjectId: LOC_B }));
    expect(uncovered.units.map((unit) => unit.campaignId)).toEqual([rival.id]);
  });

  it('suppresses nothing with the flag off, past due, or once the founder’s plan lapses', async () => {
    const offFlag = harness(world([enhanced], [rival]));
    offFlag.flags.off.add('enterprise_ads');
    expect(
      (await atNow(() => offFlag.serve({ placement: 'product_feed', pageSubjectId: LOC_A }))).units,
    ).toHaveLength(1);

    const pastDue = harness(
      world([contract(enhanced.lines.map(toSpec), { billingStatus: 'past_due' })], [rival]),
    );
    expect(
      (await atNow(() => pastDue.serve({ placement: 'product_feed', pageSubjectId: LOC_A }))).units,
    ).toHaveLength(1);

    const lapsed = world([enhanced], [rival]);
    lapsed.grants.clear();
    expect(
      (
        await atNow(() =>
          harness(lapsed).serve({ placement: 'product_feed', pageSubjectId: LOC_A }),
        )
      ).units,
    ).toHaveLength(1);
  });
});

describe('a contract that does not say so serves nothing', () => {
  const lines: LineSpec[] = [
    { id: SHOWCASE_LINE, product: 'showcase', pricing: 'cpm', priceMinor: 900, dailyCapMinor: 50 },
  ];
  const brand = campaign(4, {
    contractLineId: SHOWCASE_LINE,
    subjectType: 'organization',
    subjectId: ORG,
  });

  it.each([
    ['not yet in force', { startsOn: '2026-12-01' }],
    ['past its term', { endsOn: '2026-10-31' }],
    ['past due', { billingStatus: 'past_due' as const }],
    ['ended', { status: 'ended' as const, endedAt: NOW }],
    ['still only offered', { status: 'offered' as const, acceptedAt: null }],
  ])('%s', async (_label, over) => {
    const { serve, lineSpend } = harness(world([contract(lines, over)], [brand]));
    expect((await atNow(() => serve({ placement: 'search', locationId: CITY_A }))).units).toEqual(
      [],
    );
    expect(lineSpend(SHOWCASE_LINE)).toBe(0);
  });

  it('for a suspended organization, a lapsed founder plan, or with the flag off', async () => {
    const suspended = world([contract(lines)], [brand]);
    suspended.organization = { ...suspended.organization, status: 'suspended' };
    expect(
      (await atNow(() => harness(suspended).serve({ placement: 'search', locationId: CITY_A })))
        .units,
    ).toEqual([]);

    const lapsed = world([contract(lines)], [brand]);
    lapsed.grants.clear();
    expect(
      (await atNow(() => harness(lapsed).serve({ placement: 'search', locationId: CITY_A }))).units,
    ).toEqual([]);

    const off = harness(world([contract(lines)], [brand]));
    off.flags.off.add('enterprise_ads');
    expect(
      (await atNow(() => off.serve({ placement: 'search', locationId: CITY_A }))).units,
    ).toEqual([]);
  });

  it('for a campaign naming a line of another organization', async () => {
    const stranger = campaign(5, {
      organizationId: id(2_000),
      contractLineId: SHOWCASE_LINE,
      subjectType: 'business',
      subjectId: LOC_A,
    });
    const { serve } = harness(world([contract(lines)], [stranger]));
    expect((await atNow(() => serve({ placement: 'search', locationId: CITY_A }))).units).toEqual(
      [],
    );
  });
});

describe('a placeholder placement', () => {
  it('cannot even be asked for: display, video, CTV and audio are not placements', () => {
    for (const product of ['display', 'video', 'ctv', 'audio'] as const) {
      expect(ENTERPRISE_AD_PRODUCTS).toContain(product);
      const dto = plainToInstance(AdServeQueryDto, { placement: product });
      expect(validateSync(dto).map((error) => error.property)).toContain('placement');
    }
  });

  it('a placeholder line in a contract serves nothing anywhere and keeps no page', async () => {
    // The schema and the database refuse such a line; were one to exist, serving ignores it.
    const placeholder = contract([
      { id: id(704), product: 'video', pricing: 'cpm', priceMinor: 1, dailyCapMinor: 1 },
    ]);
    const { serve } = harness(world([placeholder], [rivalPromotion('product_feed')]));
    for (const placement of ['search', 'home_masonry', 'event_page', 'group_page'] as const) {
      expect((await atNow(() => serve({ placement }))).units).toEqual([]);
    }
    // No suppression either: the rival's unit on the location's page is untouched.
    expect(
      (await atNow(() => serve({ placement: 'product_feed', pageSubjectId: LOC_A }))).units,
    ).toHaveLength(1);
  });
});

function toSpec(line: AdContractLineRow): LineSpec {
  return {
    id: line.id,
    product: line.product,
    pricing: line.pricing,
    priceMinor: Number(line.priceMinor),
    dailyCapMinor: line.dailyCapMinor === null ? null : Number(line.dailyCapMinor),
    locationIds: line.locationIds,
  };
}
