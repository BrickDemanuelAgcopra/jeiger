/* oxlint-disable no-await-in-loop -- each serve must see what the previous one remembered. */
/**
 * **Acceptance — audience tests** (P101g · `ADS-3`; TASK-101g; ADR-145): each
 * rule against fixtures, a visitor matches nothing personal, a retargeting
 * list expires, and creative review gates every variant that serves.
 *
 * What decides is real: `GET /ads/serve` (`AdsController`), `AdServer`,
 * `AdCandidateCache`, `EnterpriseServingService`, `AudienceRuleRegistry`, the
 * four owner resolvers (`FollowerAudienceRules`, `ReviewerAudienceRules`,
 * `DinerAudienceRules`, `ServiceCustomerAudienceRules`), `RetargetingService`
 * and `ClickService`. The owners' stores, the organization port and the
 * variants store are in-memory fixtures; what their SQL reads is the
 * integration suite's (`ad-audiences.integration.test.ts`).
 */

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  AdCoBrandSchema,
  AdServeResponseSchema,
  AdTargetingSchema,
  CLOSED_AD_INVENTORY,
  type AdAudienceRule,
  type AdInventory,
  type BrandLocation,
  type MediaView,
} from '@jeiger/contracts';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import { AdsController } from '../../../src/modules/ads/ads.controller.js';
import { adKeys } from '../../../src/modules/ads/ads.constants.js';
import { AdServeQueryDto } from '../../../src/modules/ads/ads.dto.js';
import { AudienceRuleRegistry } from '../../../src/modules/ads/audiences/audience-rule.registry.js';
import { RetargetingService } from '../../../src/modules/ads/audiences/retargeting.service.js';
import type { CreativeVariantRow } from '../../../src/modules/ads/creatives/creative-variant.store.js';
import type {
  AdCampaignRow,
  AdContractLineRow,
  AdContractRow,
} from '../../../src/modules/ads/entities/ads.entities.js';
import type { ContractWithLines } from '../../../src/modules/ads/enterprise/enterprise-ads.store.js';
import { EnterpriseServingService } from '../../../src/modules/ads/enterprise/enterprise-serving.service.js';
import { AdCandidateCache } from '../../../src/modules/ads/serving/ad-candidate.cache.js';
import { AdCountersService } from '../../../src/modules/ads/serving/ad-counters.service.js';
import { AdServer } from '../../../src/modules/ads/serving/ad-server.service.js';
import { ClickService } from '../../../src/modules/ads/serving/click.service.js';
import { cardTrackingOf } from '../../../src/modules/ads/serving/sponsored-units.port.js';
import { ViewerKeysService } from '../../../src/modules/ads/serving/viewer-keys.service.js';
import { ReviewerAudienceRules } from '../../../src/modules/content/reviews/reviewer-audience-rules.js';
import { DinerAudienceRules } from '../../../src/modules/restaurant/diner-audience-rules.js';
import { ServiceCustomerAudienceRules } from '../../../src/modules/services/leads/service-customer-audience-rules.js';
import { FollowerAudienceRules } from '../../../src/modules/social/follows/follower-audience-rules.js';
import {
  FakeAdsRedis,
  FakeEntitlements,
  FakeFlags,
  FakeRetargetingRedis,
  fakeConfig,
} from './support/ads-fakes.js';

const NOW = new Date('2026-11-10T12:00:00Z');
const DAY_MS = 86_400_000;

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterAll(() => {
  vi.useRealTimers();
});

const id = (n: number) => `10e10e10-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ORG = id(1);
const OTHER_ORG = id(2);
const FOUNDER = id(3);
const LOC_A = id(11);
const LOC_B = id(12);
const VIEWER = id(41);
const STRANGER = id(42);
const PARTNER = id(61);
const LOGO_MEDIA = id(77);
const CITY_A = id(52);
const CITY_B = id(53);
const LINE = id(701);
const AUDIENCE = id(801);

/* ------------------------------------------------------------- fixtures */

interface Facts {
  readonly follows: Set<string>;
  readonly reviews: { user: string; business: string; at: Date; status: string }[];
  readonly visits: { user: string; business: string; at: Date }[];
  readonly quotes: { user: string; business: string; at: Date }[];
}

const ago = (days: number) => new Date(NOW.getTime() - days * DAY_MS);

function emptyFacts(): Facts {
  return { follows: new Set(), reviews: [], visits: [], quotes: [] };
}

function contract(): ContractWithLines {
  const row = {
    id: id(900),
    organizationId: ORG,
    status: 'active' as const,
    billingStatus: 'active' as const,
    currency: 'GBP',
    timezone: 'Europe/London',
    invoicePeriod: 'monthly' as const,
    netDays: 30,
    startsOn: '2026-11-01',
    endsOn: null,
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
  } satisfies AdContractRow;
  const line: AdContractLineRow = {
    id: LINE,
    contractId: row.id,
    product: 'showcase',
    pricing: 'flat_monthly',
    priceMinor: '50000',
    dailyCapMinor: null,
    locationIds: [],
  };
  return { contract: row, lines: [line] };
}

function campaign(n: number, over: Partial<AdCampaignRow> = {}): AdCampaignRow {
  return {
    id: id(500 + n),
    businessId: null,
    organizerUserId: null,
    organizationId: ORG,
    contractLineId: LINE,
    enterpriseProduct: 'showcase',
    audienceId: null,
    kind: 'enterprise',
    status: 'active',
    name: `Campaign ${n}`,
    objective: 'traffic',
    subjectType: 'organization',
    subjectId: ORG,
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
    headline: `Own ${n}`,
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

function variant(n: number, over: Partial<CreativeVariantRow>): CreativeVariantRow {
  return {
    id: id(600 + n),
    campaignId: id(501),
    organizationId: ORG,
    kind: 'standard',
    status: 'approved',
    headline: `Variant ${n}`,
    body: null,
    imageMediaId: null,
    cta: 'shop',
    partnerBusinessId: null,
    partnerDecidedBy: null,
    partnerDecidedAt: null,
    reviewNote: null,
    reviewedBy: null,
    reviewedAt: null,
    createdBy: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

interface World {
  readonly campaigns: AdCampaignRow[];
  readonly audiences: Map<string, { rules: unknown }>;
  readonly variants: CreativeVariantRow[];
  /** Active locations → their city name (`null`: unreadable). */
  readonly locations: Map<string, string | null>;
  readonly facts: Facts;
  readonly partnerPublished: { value: boolean };
  /** TASK-101o · the partner's logo media id by its page's `branding` rule, and the media read. */
  readonly partnerLogo: { value: string | null };
  readonly media: Map<string, MediaView>;
}

function world(campaigns: AdCampaignRow[], rules?: AdAudienceRule[]): World {
  return {
    campaigns,
    audiences: rules === undefined ? new Map() : new Map([[AUDIENCE, { rules }]]),
    variants: [],
    locations: new Map<string, string | null>([
      [LOC_A, 'Leeds'],
      [LOC_B, null],
    ]),
    facts: emptyFacts(),
    partnerPublished: { value: true },
    partnerLogo: { value: null },
    media: new Map(),
  };
}

/** TASK-101o · the first co-branded unit a few serves draw, or `undefined`. */
async function coBrandOf(h: ReturnType<typeof harness>) {
  for (let i = 0; i < 40; i += 1) {
    // oxlint-disable-next-line no-await-in-loop -- serves are seeded per call; one is enough.
    const found = (await h.servedDirect()).units.find((unit) => unit.coBrand !== undefined);
    if (found !== undefined) return found;
  }
  return undefined;
}

function harness(state: World, configOverrides: Record<string, unknown> = {}) {
  const redis = new FakeAdsRedis();
  const retargetingRedis = new FakeRetargetingRedis();
  const counters = new AdCountersService(redis);
  const viewers = new ViewerKeysService(counters);
  const flags = new FakeFlags();
  const config = fakeConfig({ 'ads.inventory': openSearch(), ...configOverrides });
  const registry = new AudienceRuleRegistry();
  const retargeting = new RetargetingService(retargetingRedis, config as never, registry);

  // The four owners, each with its store as an in-memory fixture.
  const facts = state.facts;
  const asked: string[] = [];
  const follower = new FollowerAudienceRules(
    {
      followsAny: async (user: string, _type: string, ids: readonly string[]) => {
        asked.push('followers');
        return ids.some((business) => facts.follows.has(`${user}:${business}`));
      },
    } as never,
    registry,
  );
  const reviewer = new ReviewerAudienceRules(
    {
      publishedBusinessReviewSince: async (user: string, ids: readonly string[], since: Date) => {
        asked.push('reviewers');
        return facts.reviews.some(
          (r) =>
            r.user === user &&
            ids.includes(r.business) &&
            r.at >= since &&
            r.status === 'published',
        );
      },
    } as never,
    registry,
  );
  const diner = new DinerAudienceRules(
    {
      visitedSince: async (user: string, ids: readonly string[], since: Date) => {
        asked.push('diners');
        return facts.visits.some(
          (v) => v.user === user && ids.includes(v.business) && v.at >= since,
        );
      },
    } as never,
    registry,
  );
  const customer = new ServiceCustomerAudienceRules(
    {
      requestedQuoteSince: async (user: string, ids: readonly string[], since: Date) => {
        asked.push('service_customers');
        return facts.quotes.some(
          (q) => q.user === user && ids.includes(q.business) && q.at >= since,
        );
      },
    } as never,
    registry,
  );
  for (const resolver of [follower, reviewer, diner, customer]) resolver.onModuleInit();

  const subjects = {
    organizationOf: async (organizationId: string) =>
      organizationId === ORG
        ? { id: ORG, name: 'Brand', status: 'active' as const, ownerUserId: FOUNDER }
        : null,
    brandLocations: async (): Promise<BrandLocation[]> =>
      [...state.locations.keys()].map((businessId) => ({
        businessId,
        placeIds: [businessId === LOC_A ? CITY_A : CITY_B],
      })),
    listingOf: async () => null,
    liveSubjects: async (subjectsAsked: { type: string; id: string }[]) =>
      new Set(subjectsAsked.map((subject) => `${subject.type}:${subject.id}`)),
    creativeFactsOf: async (ids: readonly string[]) =>
      new Map(
        ids.flatMap((business) =>
          state.locations.has(business)
            ? [
                [
                  business,
                  {
                    name: `Shop ${business.slice(-2)}`,
                    city: state.locations.get(business) ?? null,
                  },
                ],
              ]
            : [],
        ),
      ),
    partnerName: async (business: string) =>
      business === PARTNER && state.partnerPublished.value ? 'Partner Café' : null,
    partnerLogoOf: async (business: string) =>
      business === PARTNER ? state.partnerLogo.value : null,
  };
  const enterprise = new EnterpriseServingService(
    { activeContracts: async () => [contract()] } as never,
    subjects as never,
    {
      can: async (_c: unknown, key: string) =>
        new FakeEntitlements(new Set(['enterprise.ads'])).can(_c, key),
    } as never,
    { rolesOf: async () => [] } as never,
  );
  const cache = new AdCandidateCache(
    {
      servingCampaigns: async () => state.campaigns,
      advertisersOfStatus: async () => new Map(),
      performanceSince: async () => new Map(),
    } as never,
    subjects as never,
    {} as never,
    config as never,
    enterprise,
    {
      byIds: async (ids: readonly string[]) =>
        new Map([...state.audiences].filter(([key]) => ids.includes(key))),
    } as never,
    {
      approvedOf: async (ids: readonly string[]) =>
        state.variants.filter((row) => ids.includes(row.campaignId) && row.status === 'approved'),
    } as never,
  );
  const server = new AdServer(
    cache,
    counters,
    viewers,
    flags as never,
    new FakeEntitlements(new Set()) as never,
    config as never,
    undefined,
    undefined,
    registry,
    retargeting,
    {
      cardsFor: async (ids: readonly string[]) =>
        new Map([...state.media].filter(([key]) => ids.includes(key))),
    } as never,
  );
  const controller = new AdsController(
    server,
    {} as never,
    {} as never,
    { ancestors: async (place: string) => [{ id: place }] } as never,
    { cardsFor: async () => new Map() } as never,
  );
  const clicks = new ClickService(
    counters,
    viewers,
    { grantsOf: async () => [] } as never,
    config as never,
    undefined,
    retargeting,
  );

  /** `GET /ads/serve` for a signed-in viewer, or — `null` — a signed-out visitor. */
  const serve = async (viewer: string | null = VIEWER, locationId: string = CITY_A) => {
    cache.invalidate();
    const dto = plainToInstance(AdServeQueryDto, { placement: 'search', locationId });
    expect(validateSync(dto)).toEqual([]);
    const answer = await controller.serve(
      {
        ...(viewer === null ? {} : { user: { id: viewer } }),
        ip: '203.0.113.9',
        headers: { 'user-agent': 'test' },
        geo: { country: 'GB' },
      } as never,
      dto,
    );
    return AdServeResponseSchema.parse(answer);
  };
  const servedDirect = (viewer: string | null = VIEWER) =>
    server.unitsFor({
      placement: 'search',
      viewer: {
        ...(viewer === null ? {} : { userId: viewer }),
        entitlement: {} as never,
        flags: {},
      },
      facts: { country: 'GB', locationIds: [CITY_A] },
      client: { ip: '203.0.113.9', userAgent: 'test' },
    });
  const click = (
    impressionId: string,
    viewer: string = VIEWER,
    at = new Date(NOW.getTime() + 5000),
  ) =>
    clicks.click({ impressionId, userId: viewer, ip: '203.0.113.9', userAgent: 'test', now: at });

  return {
    serve,
    servedDirect,
    click,
    flags,
    asked,
    retargeting,
    retargetingRedis,
    registry,
    config,
  };
}

function openSearch(): AdInventory {
  return {
    ...CLOSED_AD_INVENTORY,
    search: { enabled: true, slots: 3, frequencyCapPerDay: null, bidModels: ['cpc', 'cpm'] },
  } as AdInventory;
}

const targeted = campaign(1, { audienceId: AUDIENCE });

/* ---------------------------------------------------------------- rules */

describe('each rule, against fixtures', () => {
  it('followers — a viewer who follows one of its locations, and nobody else', async () => {
    const state = world([targeted], [{ kind: 'followers', locationIds: [] }]);
    const h = harness(state);
    expect((await h.serve()).units).toHaveLength(0);
    state.facts.follows.add(`${VIEWER}:${LOC_B}`);
    expect((await h.serve()).units).toHaveLength(1);
    expect((await h.serve(STRANGER)).units).toHaveLength(0);
  });

  it('followers of a named location only, and a location that left is nobody’s evidence', async () => {
    const state = world([targeted], [{ kind: 'followers', locationIds: [LOC_A] }]);
    const h = harness(state);
    state.facts.follows.add(`${VIEWER}:${LOC_B}`);
    expect((await h.serve()).units).toHaveLength(0);
    state.facts.follows.add(`${VIEWER}:${LOC_A}`);
    expect((await h.serve()).units).toHaveLength(1);
    // LOC_A leaves the organization: the rule names nothing that is still its location.
    state.locations.delete(LOC_A);
    expect((await h.serve(VIEWER, CITY_B)).units).toHaveLength(0);
  });

  it('reviewers — a published review inside the window, not an older or a pending one', async () => {
    const state = world([targeted], [{ kind: 'reviewers', withinDays: 30, locationIds: [] }]);
    const h = harness(state);
    state.facts.reviews.push({ user: VIEWER, business: LOC_A, at: ago(40), status: 'published' });
    state.facts.reviews.push({ user: VIEWER, business: LOC_A, at: ago(2), status: 'pending' });
    expect((await h.serve()).units).toHaveLength(0);
    state.facts.reviews.push({ user: VIEWER, business: LOC_B, at: ago(10), status: 'published' });
    expect((await h.serve()).units).toHaveLength(1);
  });

  it('diners — a visit inside the window', async () => {
    const state = world([targeted], [{ kind: 'diners', withinDays: 14, locationIds: [] }]);
    const h = harness(state);
    state.facts.visits.push({ user: VIEWER, business: LOC_A, at: ago(20) });
    expect((await h.serve()).units).toHaveLength(0);
    state.facts.visits.push({ user: VIEWER, business: LOC_A, at: ago(3) });
    expect((await h.serve()).units).toHaveLength(1);
  });

  it('service_customers — a quote request inside the window', async () => {
    const state = world(
      [targeted],
      [{ kind: 'service_customers', withinDays: 90, locationIds: [] }],
    );
    const h = harness(state);
    state.facts.quotes.push({ user: STRANGER, business: LOC_A, at: ago(3) });
    expect((await h.serve()).units).toHaveLength(0);
    state.facts.quotes.push({ user: VIEWER, business: LOC_B, at: ago(60) });
    expect((await h.serve()).units).toHaveLength(1);
  });

  it('retargeting — a viewer who saw, then clicked, one of its units', async () => {
    // One organization wins one slot per serve, so the two campaigns take turns.
    const untargeted = campaign(2, { headline: 'Seen first' });
    const retarget = campaign(3, { audienceId: AUDIENCE, headline: 'Welcome back' });
    const state = world([retarget], [{ kind: 'retargeting', event: 'seen', withinDays: 7 }]);
    const h = harness(state);
    const show = (campaigns: AdCampaignRow[]) => state.campaigns.splice(0, Infinity, ...campaigns);
    const headlines = async (viewer: string) =>
      (await h.serve(viewer)).units.map((u) => u.headline);

    // Nobody has seen anything yet.
    expect(await headlines(VIEWER)).toEqual([]);
    show([untargeted]);
    expect(await headlines(VIEWER)).toEqual(['Seen first']);
    // That serve remembered the viewer: the retargeting campaign now reaches them, and nobody else.
    show([retarget]);
    expect(await headlines(VIEWER)).toEqual(['Welcome back']);
    expect(await headlines(STRANGER)).toEqual([]);

    // `clicked` asks more: having seen a unit is not enough, a valid click is.
    state.audiences.set(AUDIENCE, {
      rules: [{ kind: 'retargeting', event: 'clicked', withinDays: 7 }],
    });
    expect(await headlines(VIEWER)).toEqual([]);
    show([untargeted]);
    const [unit] = (await h.serve(VIEWER)).units;
    expect(await h.click(unit?.impressionId ?? '')).not.toBeNull();
    show([retarget]);
    expect(await headlines(VIEWER)).toEqual(['Welcome back']);
  });

  it('ANDs the rules, and stops at the first that says no', async () => {
    const state = world(
      [targeted],
      [
        { kind: 'diners', withinDays: 30, locationIds: [] },
        { kind: 'followers', locationIds: [] },
      ],
    );
    const h = harness(state);
    state.facts.follows.add(`${VIEWER}:${LOC_A}`);
    expect((await h.serve()).units).toHaveLength(0);
    expect(h.asked).toEqual(['diners']);
    state.facts.visits.push({ user: VIEWER, business: LOC_A, at: ago(1) });
    expect((await h.serve()).units).toHaveLength(1);
  });

  it('asks each audience once per serve, however many campaigns name it', async () => {
    const state = world(
      [targeted, campaign(4, { audienceId: AUDIENCE, subjectType: 'business', subjectId: LOC_A })],
      [{ kind: 'followers', locationIds: [] }],
    );
    const h = harness(state);
    state.facts.follows.add(`${VIEWER}:${LOC_A}`);
    await h.serve();
    expect(h.asked).toEqual(['followers']);
  });
});

describe('a visitor matches nothing personal', () => {
  it('asks no owner about a signed-out visitor, and serves them no targeted unit', async () => {
    const state = world(
      [targeted, campaign(5, { headline: 'For everybody' })],
      [{ kind: 'followers', locationIds: [] }],
    );
    const h = harness(state);
    const answer = await h.serve(null);
    expect(answer.units.map((u) => u.headline)).toEqual(['For everybody']);
    expect(h.asked).toEqual([]);
  });

  it('every personal kind refuses a visitor before its owner is asked — even an owner that would say yes', async () => {
    const h = harness(world([], []));
    const spied: string[] = [];
    h.registry.register({
      kinds: ['followers', 'reviewers', 'diners', 'service_customers'],
      matches: async (rule) => {
        spied.push(rule.kind);
        return true;
      },
    });
    for (const rule of [
      { kind: 'followers', locationIds: [] },
      { kind: 'reviewers', withinDays: 30, locationIds: [] },
      { kind: 'diners', withinDays: 30, locationIds: [] },
      { kind: 'service_customers', withinDays: 30, locationIds: [] },
    ] as AdAudienceRule[]) {
      const visitor = { userId: null, viewerKey: 'a:x' };
      expect(await h.registry.matches([rule], visitor, ORG, new Set([LOC_A]), NOW)).toBe(false);
      // The same rule, for an account, reaches the owner: the guard is the visitor, not the rule.
      const account = { userId: VIEWER, viewerKey: `u:${VIEWER}` };
      expect(await h.registry.matches([rule], account, ORG, new Set([LOC_A]), NOW)).toBe(true);
    }
    expect(spied).toEqual(['followers', 'reviewers', 'diners', 'service_customers']);
  });

  it('never asks about a rule whose named locations have all left', async () => {
    const h = harness(world([], []));
    const spied: string[] = [];
    h.registry.register({
      kinds: ['followers'],
      matches: async () => {
        spied.push('followers');
        return true;
      },
    });
    const account = { userId: VIEWER, viewerKey: `u:${VIEWER}` };
    const rule: AdAudienceRule = { kind: 'followers', locationIds: [LOC_A] };
    expect(await h.registry.matches([rule], account, ORG, new Set([LOC_B]), NOW)).toBe(false);
    expect(spied).toEqual([]);
  });

  it('remembers a visitor by the day’s salted key, never by anything that names them', async () => {
    const state = world([campaign(6)]);
    const h = harness(state);
    await h.serve(null);
    const seen = h.retargetingRedis.zsets.get(adKeys.retargeting(ORG, 'seen'));
    expect(seen?.size).toBe(1);
    for (const member of seen?.keys() ?? []) {
      expect(member).not.toContain('203.0.113.9');
      expect(member).not.toMatch(/^[ua]:/u);
    }
  });
});

describe('switches and failures fail toward showing less', () => {
  it('with `ads_audiences` off, a targeted campaign is not served to anybody, and nobody is remembered', async () => {
    const state = world(
      [targeted, campaign(7, { headline: 'Untargeted' })],
      [{ kind: 'followers', locationIds: [] }],
    );
    state.facts.follows.add(`${VIEWER}:${LOC_A}`);
    const h = harness(state);
    h.flags.off.add('ads_audiences');
    expect((await h.serve()).units.map((u) => u.headline)).toEqual(['Untargeted']);
    expect(h.retargetingRedis.zsets.size).toBe(0);
  });

  it('an owner that cannot answer is a "no"', async () => {
    const state = world([targeted], [{ kind: 'followers', locationIds: [] }]);
    const h = harness(state);
    h.registry.register({
      kinds: ['followers'],
      matches: async () => {
        throw new Error('database down');
      },
    });
    state.facts.follows.add(`${VIEWER}:${LOC_A}`);
    expect((await h.serve()).units).toHaveLength(0);
  });

  it('a campaign whose audience is gone or unreadable is not served', async () => {
    const state = world([targeted]);
    const h = harness(state);
    expect((await h.serve()).units).toHaveLength(0);
    state.audiences.set(AUDIENCE, { rules: [{ kind: 'age', min: 18 }] });
    expect((await h.serve()).units).toHaveLength(0);
  });
});

/* ------------------------------------------------------------ retargeting */

describe('a retargeting list expires', () => {
  const rule: AdAudienceRule = { kind: 'retargeting', event: 'seen', withinDays: 7 };
  const viewer = { userId: VIEWER, viewerKey: `u:${VIEWER}` };

  it('matches inside the window and not after it', async () => {
    const h = harness(world([]));
    await h.retargeting.remember(ORG, viewer.viewerKey, ['seen'], ago(6));
    const scope = { organizationId: ORG, locationIds: [] };
    expect(await h.retargeting.matches(rule, viewer, scope, NOW)).toBe(true);
    expect(
      await h.retargeting.matches(rule, viewer, scope, new Date(NOW.getTime() + 2 * DAY_MS)),
    ).toBe(false);
  });

  it('expires the list and its salt with the configured window, and trims what is older on every write', async () => {
    const h = harness(world([]), {
      'ads.audiences': {
        maxAudiencesPerOrganization: 50,
        retargetingDays: 7,
        maxVariantsPerCampaign: 5,
      },
    });
    await h.retargeting.remember(ORG, `u:${STRANGER}`, ['seen'], ago(9));
    await h.retargeting.remember(ORG, viewer.viewerKey, ['seen'], NOW);
    const key = adKeys.retargeting(ORG, 'seen');
    expect(h.retargetingRedis.zsets.get(key)?.size).toBe(1);
    expect(h.retargetingRedis.ttls.get(key)).toBe(7 * 86_400);
    expect(h.retargetingRedis.ttls.get(adKeys.retargetingSalt(ORG))).toBe(7 * 86_400);
  });

  it('is one organization’s: another’s list never answers for it', async () => {
    const h = harness(world([]));
    await h.retargeting.remember(OTHER_ORG, viewer.viewerKey, ['seen'], NOW);
    expect(
      await h.retargeting.matches(rule, viewer, { organizationId: ORG, locationIds: [] }, NOW),
    ).toBe(false);
  });

  it('forgets an erased account on every organization’s lists', async () => {
    const h = harness(world([]));
    await h.retargeting.remember(ORG, viewer.viewerKey, ['seen', 'clicked'], NOW);
    await h.retargeting.remember(OTHER_ORG, viewer.viewerKey, ['seen'], NOW);
    expect(await h.retargeting.forget(VIEWER)).toBe(3);
    expect(
      await h.retargeting.matches(rule, viewer, { organizationId: ORG, locationIds: [] }, NOW),
    ).toBe(false);
  });
});

/* ------------------------------------------------------- the creative engine */

describe('creative variants at the serve', () => {
  it('rotates approved variants with the campaign’s own creative, and only approved ones', async () => {
    const state = world([campaign(1)]);
    state.variants.push(
      variant(1, { headline: 'Approved one' }),
      variant(2, { headline: 'Still in review', status: 'in_review' }),
      variant(3, { headline: 'Rejected', status: 'rejected' }),
      variant(4, {
        headline: 'Awaiting partner',
        status: 'awaiting_partner',
        kind: 'co_branded',
        partnerBusinessId: PARTNER,
      }),
    );
    const h = harness(state);
    const seen = new Set<string>();
    for (let i = 0; i < 40; i += 1) {
      for (const unit of (await h.serve()).units) seen.add(unit.headline);
    }
    expect([...seen].toSorted()).toEqual(['Approved one', 'Own 1']);
  });

  it('serves only the campaign’s own creative with `ads_creative_engine` off', async () => {
    const state = world([campaign(1)]);
    state.variants.push(variant(1, { headline: 'Approved one' }));
    const h = harness(state);
    h.flags.off.add('ads_creative_engine');
    for (let i = 0; i < 20; i += 1) {
      expect((await h.serve()).units.map((u) => u.headline)).toEqual(['Own 1']);
    }
  });

  it('fills a dynamic variant for the location drawn, and never draws it where a field is missing', async () => {
    const state = world([campaign(1)]);
    state.variants.push(
      variant(1, {
        kind: 'dynamic',
        headline: 'Now open in {{location.city}}',
        body: 'At {{location.name}}',
      }),
    );
    const h = harness(state);
    const inA = new Set<string>();
    const inB = new Set<string>();
    for (let i = 0; i < 40; i += 1) {
      for (const unit of (await h.serve(VIEWER, CITY_A)).units)
        inA.add(`${unit.headline}|${unit.body ?? ''}`);
      for (const unit of (await h.serve(VIEWER, CITY_B)).units) inB.add(unit.headline);
    }
    expect(inA).toContain('Now open in Leeds|At Shop 11');
    // LOC_B's city cannot be read: the template is never printed with a hole.
    expect([...inB]).toEqual(['Own 1']);
  });

  it('names a co-branded variant’s partner on the unit and on a card — and drops it when the partner closes', async () => {
    const state = world([campaign(1)]);
    state.variants.push(
      variant(1, { kind: 'co_branded', headline: 'Better together', partnerBusinessId: PARTNER }),
    );
    const h = harness(state);
    let coBranded: Awaited<ReturnType<typeof h.servedDirect>>['units'][number] | undefined;
    for (let i = 0; i < 40 && coBranded === undefined; i += 1) {
      coBranded = (await h.servedDirect()).units.find((unit) => unit.coBrand !== undefined);
    }
    expect(coBranded?.coBrand).toEqual({ businessId: PARTNER, name: 'Partner Café' });
    expect(cardTrackingOf(coBranded!).creative).toEqual({
      headline: 'Better together',
      body: null,
      cta: 'shop',
      coBrand: { businessId: PARTNER, name: 'Partner Café' },
    });
    let viaRoute = false;
    for (let i = 0; i < 40 && !viaRoute; i += 1) {
      viaRoute = (await h.serve()).units.some((unit) => unit.coBrand?.name === 'Partner Café');
    }
    expect(viaRoute).toBe(true);

    state.partnerPublished.value = false;
    for (let i = 0; i < 20; i += 1) {
      expect((await h.serve()).units.every((unit) => unit.coBrand === undefined)).toBe(true);
    }
  });

  it('draws the partner’s logo by its page’s branding rule, and never a sensitive one (q998)', async () => {
    const state = world([campaign(1)]);
    state.variants.push(
      variant(1, { kind: 'co_branded', headline: 'Better together', partnerBusinessId: PARTNER }),
    );
    const logo = (over: Partial<MediaView> = {}): MediaView =>
      ({
        id: LOGO_MEDIA,
        sensitive: false,
        variants: {
          thumb: { url: 'https://cdn.test/logo-thumb.webp', width: 160, height: 160 },
          small: { url: 'https://cdn.test/logo-small.webp', width: 320, height: 320 },
        },
        ...over,
      }) as unknown as MediaView;

    // Branded: the smallest rendition rides the unit and the card's creative.
    state.partnerLogo.value = LOGO_MEDIA;
    state.media.set(LOGO_MEDIA, logo());
    const branded = await coBrandOf(harness(state));
    expect(branded?.coBrand).toEqual({
      businessId: PARTNER,
      name: 'Partner Café',
      logo: { url: 'https://cdn.test/logo-thumb.webp', width: 160, height: 160 },
    });
    expect(cardTrackingOf(branded!).creative?.coBrand?.logo?.url).toBe(
      'https://cdn.test/logo-thumb.webp',
    );
    expect(AdCoBrandSchema.parse(branded?.coBrand)).toEqual(branded?.coBrand);

    // Sensitive, gone from the media read, or no `branding`: the name alone.
    state.media.set(LOGO_MEDIA, logo({ sensitive: true }));
    expect((await coBrandOf(harness(state)))?.coBrand).toEqual({
      businessId: PARTNER,
      name: 'Partner Café',
    });
    state.media.clear();
    expect((await coBrandOf(harness(state)))?.coBrand?.logo).toBeUndefined();
    state.media.set(LOGO_MEDIA, logo());
    state.partnerLogo.value = null;
    expect((await coBrandOf(harness(state)))?.coBrand?.logo).toBeUndefined();
  });

  it('carries no creative on a card for anybody but an organization', () => {
    const tracking = cardTrackingOf({
      impressionId: 'A'.repeat(22),
      placement: 'search',
      campaignId: id(9),
      owner: { type: 'business', id: LOC_A },
      subject: { type: 'business', id: LOC_A },
      headline: 'h',
      body: null,
      cta: 'view',
      imageMediaId: null,
      destination: '/businesses/x',
    });
    expect(tracking).toEqual({ impressionId: 'A'.repeat(22) });
  });
});
