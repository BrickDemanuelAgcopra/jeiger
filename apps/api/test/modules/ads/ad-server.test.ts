/* oxlint-disable no-await-in-loop -- each serve must see the counters the previous one moved. */
/**
 * `AdServer` — which sponsored units a page gets (P79 · `ADS-1`, `ADS-2`;
 * PDD §13). The acceptance criteria this file carries: **auction ranking**,
 * **pacing** against the Redis budget, **ad-free**, and **sponsored labelled
 * in the API** (every unit is an impression with an id).
 *
 * The candidate cache is a fixture (what it reads is the integration suite's);
 * the counters, the viewer keys and the auction are the real ones over an
 * in-memory Redis.
 */

import { describe, expect, it } from 'vitest';
import {
  AdTargetingSchema,
  placementAccepts,
  type AdPlacement,
  type AdTargeting,
} from '@jeiger/contracts';

import { adKeys } from '../../../src/modules/ads/ads.constants.js';
import type { AdCandidate } from '../../../src/modules/ads/serving/ad-candidate.cache.js';
import { AdCountersService } from '../../../src/modules/ads/serving/ad-counters.service.js';
import {
  AdServer,
  type ImpressionRecord,
} from '../../../src/modules/ads/serving/ad-server.service.js';
import type { SponsoredUnitsRequest } from '../../../src/modules/ads/serving/sponsored-units.port.js';
import { AdUpgradePromptService } from '../../../src/modules/ads/serving/upgrade-prompts.service.js';
import { ViewerKeysService } from '../../../src/modules/ads/serving/viewer-keys.service.js';
import {
  FakeAdsRedis,
  FakeEntitlements,
  FakeFlags,
  WEIGHTS,
  fakeConfig,
  openInventory,
} from './support/ads-fakes.js';

// 10:00 UTC: 10/24 of a UTC campaign's day has passed.
const NOW = new Date('2026-09-19T10:00:00Z');
const VIEWER = '79797979-0000-4000-8000-000000000001';

const id = (n: number) => `79797979-0000-4000-8000-${String(n).padStart(12, '0')}`;

function candidate(
  n: number,
  overrides: Partial<Omit<AdCandidate, 'auction' | 'targeting'>> & {
    auction?: Partial<NonNullable<AdCandidate['auction']>> | null;
    targeting?: Partial<AdTargeting>;
  } = {},
): AdCandidate {
  const { auction, targeting, ...rest } = overrides;
  return {
    campaignId: id(n),
    owner: { type: 'business', id: id(100 + n) },
    kind: auction === null ? 'featured_masonry' : 'auction',
    subject: { type: 'product', id: id(200 + n) },
    placements: ['home_masonry', 'search', 'product_feed'],
    timezone: 'UTC',
    quality: 1,
    creative: { headline: `Ad ${n}`, body: null, cta: 'view', imageMediaId: null },
    enterprise: null,
    categoryLineage: [],
    ...rest,
    targeting: AdTargetingSchema.parse(targeting ?? {}),
    auction:
      auction === null
        ? null
        : {
            bidModel: 'cpm',
            priceMinor: 100,
            floorMinor: null,
            dailyBudgetMinor: 1000,
            monthlyBudgetMinor: null,
            pacing: 'asap',
            impressionsPerDay: null,
            clicksPerDay: null,
            performance: { impressions: 0, clicks: 0 },
            ...auction,
          },
  };
}

function harness(
  candidates: AdCandidate[],
  options: {
    config?: Record<string, unknown>;
    granted?: string[];
    placement?: AdPlacement;
    slots?: number;
    cap?: number | null;
    prompts?: boolean;
    /** TASK-314 · listing id → its categories with ancestors, as the subjects service answers. */
    lineages?: Record<string, string[]>;
    /** TASK-314 · listing id → the organization whose Enhanced Profile covers it. */
    enhanced?: Record<string, string>;
    /** TASK-316 · category id → its ancestors, and the place a viewer's point resolves to. */
    ancestors?: Record<string, string[]>;
    placeAt?: string[];
    /** TASK-326 · the listings whose own page is kept clear; `'unreadable'` makes the read throw. */
    clearPages?: readonly string[] | 'unreadable';
  } = {},
) {
  const redis = new FakeAdsRedis();
  const counters = new AdCountersService(redis);
  const flags = new FakeFlags();
  /** TASK-316 · how often the server asked for ancestors or for the viewer's place. */
  const lookups = { categories: 0, places: 0, clearPages: 0 };
  const config = fakeConfig({
    'ads.weights': WEIGHTS,
    'ads.inventory': openInventory(
      options.placement ?? 'home_masonry',
      options.slots ?? 2,
      options.cap ?? null,
    ),
    ...options.config,
  });
  const prompts =
    options.prompts === true
      ? new AdUpgradePromptService(counters, flags as never, config as never, {} as never)
      : undefined;
  const server = new AdServer(
    {
      candidates: async () => candidates,
      enhancedPages: async () => new Map(Object.entries(options.enhanced ?? {})),
    } as never,
    counters,
    new ViewerKeysService(counters),
    flags as never,
    new FakeEntitlements(new Set(options.granted ?? [])) as never,
    config as never,
    undefined,
    prompts,
    undefined,
    undefined,
    undefined,
    options.lineages === undefined &&
      options.ancestors === undefined &&
      options.placeAt === undefined
      ? undefined
      : ({
          categoryLineageOf: async (businessId: string) => options.lineages?.[businessId] ?? [],
          keepsCompetitorsOut: async (businessId: string) => {
            lookups.clearPages += 1;
            if (options.clearPages === 'unreadable') throw new Error('entitlements are down');
            return options.clearPages?.includes(businessId) ?? false;
          },
          withCategoryAncestors: async (ids: readonly string[]) => {
            lookups.categories += 1;
            return [...ids, ...ids.flatMap((category) => options.ancestors?.[category] ?? [])];
          },
          placeLineageAt: async () => {
            lookups.places += 1;
            return options.placeAt ?? [];
          },
        } as never),
  );
  return { server, redis, flags, config, prompts, lookups };
}

function request(overrides: Partial<SponsoredUnitsRequest> = {}): SponsoredUnitsRequest {
  return {
    placement: 'home_masonry',
    viewer: { userId: VIEWER, entitlement: { userId: VIEWER }, flags: {} },
    facts: { country: 'GB' },
    client: { ip: '203.0.113.9', userAgent: 'test' },
    now: NOW,
    ...overrides,
  };
}

/** TASK-315 · what a served unit's click would be charged at, read from its impression record. */
function priceOf(redis: FakeAdsRedis, impressionId: string): number | null {
  const record = JSON.parse(
    redis.values.get(adKeys.impression(impressionId)) ?? '{}',
  ) as ImpressionRecord;
  return record.priceMinor;
}

describe('the gates before the auction', () => {
  it('serves nothing when the ads flag is off', async () => {
    const { server, flags } = harness([candidate(1)]);
    flags.on = false;
    expect(await server.unitsFor(request())).toEqual({
      units: [],
      adFree: false,
      upgradePrompt: null,
    });
    expect(flags.asked).toEqual(['ads']);
  });

  it('serves nothing from a placement the inventory has not opened (the shipped default)', async () => {
    const { server } = harness([candidate(1)], { placement: 'search' });
    expect((await server.unitsFor(request({ placement: 'home_masonry' }))).units).toEqual([]);
  });

  it('hides every unit from a viewer who holds ads.free, and says so (ADS-2)', async () => {
    const { server, redis } = harness([candidate(1), candidate(2)], { granted: ['ads.free'] });
    expect(await server.unitsFor(request())).toEqual({
      units: [],
      adFree: true,
      upgradePrompt: null,
    });
    // Nothing was counted: an ad-free viewer costs no advertiser anything.
    expect(redis.sets.get(adKeys.dirty())?.size ?? 0).toBe(0);
  });

  it('runs no auction until ads.weights is set, and still serves a paid promotion', async () => {
    const { server, config } = harness([candidate(1), candidate(2, { auction: null })]);
    config.values.delete('ads.weights');
    expect((await server.unitsFor(request())).units.map((unit) => unit.campaignId)).toEqual([
      id(2),
    ]);
    config.values.set('ads.weights', WEIGHTS);
    expect((await server.unitsFor(request())).units).toHaveLength(2);
  });
});

describe('the auction — rank = eCPM × quality × relevance', () => {
  it('serves the highest rank first and every unit as a counted impression with an id', async () => {
    const { server, redis } = harness(
      [
        candidate(1, { auction: { priceMinor: 100 } }),
        candidate(2, { auction: { priceMinor: 300 } }),
        candidate(3, { auction: { priceMinor: 200 } }),
      ],
      { slots: 2 },
    );
    const { units } = await server.unitsFor(request());
    expect(units.map((unit) => unit.campaignId)).toEqual([id(2), id(3)]);
    for (const unit of units) {
      expect(unit.impressionId).toMatch(/^[A-Za-z0-9_-]{22}$/u);
      const record = JSON.parse(
        redis.values.get(adKeys.impression(unit.impressionId)) ?? '{}',
      ) as ImpressionRecord;
      expect(record.campaignId).toBe(unit.campaignId);
      expect(record.viewerKey).toBe(`u:${VIEWER}`);
      expect(unit.destination).toBe(`/products/${unit.subject.id}`);
    }
    // The CPM price was taken from the day's budget: 300 and 200 millis.
    expect(redis.number(adKeys.spendDay(id(2), '2026-09-19'))).toBe(300);
    expect(redis.number(adKeys.spendDay(id(3), '2026-09-19'))).toBe(200);
  });

  it('charges the next bidder’s price under second pricing, and the bid under first (TASK-315)', async () => {
    const bidders = () => [
      candidate(1, { auction: { priceMinor: 100 } }),
      candidate(2, { auction: { priceMinor: 300 } }),
      candidate(3, { auction: { priceMinor: 200, floorMinor: 150 } }),
    ];

    const second = harness(bidders(), { slots: 2, config: { 'ads.auction_pricing': 'second' } });
    const served = await second.server.unitsFor(request());
    // The ranking is the same; only the charge moves.
    expect(served.units.map((unit) => unit.campaignId)).toEqual([id(2), id(3)]);
    // 300 pays what beats 200; 200 would pay what beats 100, but its floor is 150.
    expect(served.units.map((unit) => priceOf(second.redis, unit.impressionId))).toEqual([
      200, 150,
    ]);
    expect(second.redis.number(adKeys.spendDay(id(2), '2026-09-19'))).toBe(200);
    expect(second.redis.number(adKeys.spendDay(id(3), '2026-09-19'))).toBe(150);

    // The shipped default is first price, and an unreadable row is first price too.
    const first = harness(bidders(), { slots: 2 });
    const firstServed = await first.server.unitsFor(request());
    expect(firstServed.units.map((unit) => priceOf(first.redis, unit.impressionId))).toEqual([
      300, 200,
    ]);
    const unread = harness(bidders(), { slots: 2 });
    unread.config.values.delete('ads.auction_pricing');
    const unreadServed = await unread.server.unitsFor(request());
    expect(unreadServed.units.map((unit) => priceOf(unread.redis, unit.impressionId))).toEqual([
      300, 200,
    ]);
  });

  it('prices a lone bidder at its floor, and never against its own second campaign', async () => {
    const config = { 'ads.auction_pricing': 'second' };
    const lone = harness([candidate(1, { auction: { priceMinor: 400, floorMinor: 60 } })], {
      slots: 2,
      config,
    });
    await lone.server.unitsFor(request());
    expect(lone.redis.number(adKeys.spendDay(id(1), '2026-09-19'))).toBe(60);

    // Two campaigns of one advertiser: the second is not a rival to price against.
    const owner = { type: 'business' as const, id: id(500) };
    const same = harness(
      [
        candidate(1, { owner, auction: { priceMinor: 400 } }),
        candidate(2, { owner, auction: { priceMinor: 300 } }),
        candidate(3, { auction: { priceMinor: 100 } }),
      ],
      { slots: 1, config },
    );
    await same.server.unitsFor(request());
    expect(same.redis.number(adKeys.spendDay(id(1), '2026-09-19'))).toBe(100);
  });

  it('lets quality and relevance outrank a bigger bid', async () => {
    const { server } = harness(
      [
        candidate(1, { auction: { priceMinor: 300 }, quality: 0.2 }),
        candidate(2, { auction: { priceMinor: 200 }, targeting: { countries: ['GB'] } }),
      ],
      { slots: 1 },
    );
    // 300 × 0.2 × (1/2) = 30 against 200 × 1 × (2/2) = 200.
    const { units } = await server.unitsFor(request());
    expect(units.map((unit) => unit.campaignId)).toEqual([id(2)]);
  });

  it('never serves two units of one advertiser in one response', async () => {
    const same = { type: 'business' as const, id: id(150) };
    const { server } = harness(
      [
        candidate(1, { owner: same, auction: { priceMinor: 300 } }),
        candidate(2, { owner: same, auction: { priceMinor: 200 } }),
        candidate(3, { auction: { priceMinor: 100 } }),
      ],
      { slots: 2 },
    );
    const { units } = await server.unitsFor(request());
    expect(units.map((unit) => unit.campaignId)).toEqual([id(1), id(3)]);
  });

  it('treats targeting as a hard filter: a keyword campaign never appears off search', async () => {
    const { server } = harness([candidate(1, { targeting: { keywords: ['pizza'] } })]);
    expect((await server.unitsFor(request())).units).toEqual([]);
  });

  it('leaves out the page’s own subject and anything the page excludes', async () => {
    const { server } = harness([candidate(1), candidate(2)]);
    const { units } = await server.unitsFor(request({ excludeSubjectIds: [id(201)] }));
    expect(units.map((unit) => unit.campaignId)).toEqual([id(2)]);
  });

  it('serves only placements the campaign bought and the subjects the placement can draw', async () => {
    const eventOnMasonry = candidate(1, {
      subject: { type: 'event', id: id(301) },
      placements: ['home_masonry'],
    });
    const searchOnly = candidate(2, { placements: ['search'] });
    const { server } = harness([eventOnMasonry, searchOnly]);
    expect((await server.unitsFor(request())).units).toEqual([]);
  });
});

describe('promotions — a slot bought, ahead of any bid', () => {
  it('fills slots with paid promotions before the auction', async () => {
    const { server } = harness(
      [candidate(1, { auction: { priceMinor: 99_999 } }), candidate(2, { auction: null })],
      { slots: 1 },
    );
    const { units } = await server.unitsFor(request());
    expect(units.map((unit) => unit.campaignId)).toEqual([id(2)]);
  });
});

describe('pacing — Redis budgets', () => {
  it('stops serving a CPM campaign the moment its daily budget is spent', async () => {
    const { server, redis } = harness(
      [candidate(1, { auction: { priceMinor: 100, dailyBudgetMinor: 1 } })],
      {
        slots: 1,
      },
    );
    // A budget of 1 minor unit is 1000 millis: ten impressions at 100 millis.
    let served = 0;
    for (let index = 0; index < 25; index += 1) {
      served += (await server.unitsFor(request())).units.length;
    }
    expect(served).toBe(10);
    expect(redis.number(adKeys.spendDay(id(1), '2026-09-19'))).toBe(1000);
  });

  it('holds an even-paced campaign to the share of the day that has passed', async () => {
    // At 10:00 UTC, 10/24 of a 1-unit budget is ~416 millis. Pacing asks
    // whether spend *so far* is within that, so impressions are served at 0,
    // 100, 200, 300 and 400 millis spent — five — and the sixth is held.
    const { server } = harness(
      [candidate(1, { auction: { priceMinor: 100, dailyBudgetMinor: 1, pacing: 'even' } })],
      { slots: 1 },
    );
    let served = 0;
    for (let index = 0; index < 10; index += 1) {
      served += (await server.unitsFor(request())).units.length;
    }
    expect(served).toBe(5);
  });

  it('respects a campaign’s impressions-per-day limit', async () => {
    const { server } = harness([candidate(1, { auction: { impressionsPerDay: 3 } })], { slots: 1 });
    let served = 0;
    for (let index = 0; index < 6; index += 1) {
      served += (await server.unitsFor(request())).units.length;
    }
    expect(served).toBe(3);
  });

  it('caps how often one viewer sees one campaign in a day', async () => {
    const { server } = harness([candidate(1)], { slots: 1, cap: 2 });
    let served = 0;
    for (let index = 0; index < 5; index += 1) {
      served += (await server.unitsFor(request())).units.length;
    }
    expect(served).toBe(2);
    // Another viewer is not capped by the first.
    const other = await server.unitsFor(
      request({ viewer: { userId: id(999), entitlement: {}, flags: {} } }),
    );
    expect(other.units).toHaveLength(1);
  });
});

describe('failure', () => {
  it('serves nothing rather than failing the page', async () => {
    const { server } = harness([]);
    const broken = new AdServer(
      {
        candidates: async () => {
          throw new Error('database down');
        },
      } as never,
      new AdCountersService(new FakeAdsRedis()),
      new ViewerKeysService(new AdCountersService(new FakeAdsRedis())),
      new FakeFlags() as never,
      new FakeEntitlements() as never,
      fakeConfig({
        'ads.weights': WEIGHTS,
        'ads.inventory': openInventory('home_masonry'),
      }) as never,
    );
    expect(await broken.unitsFor(request())).toEqual({
      units: [],
      adFree: false,
      upgradePrompt: null,
    });
    expect(await server.unitsFor(request())).toEqual({
      units: [],
      adFree: false,
      upgradePrompt: null,
    });
  });
});

describe('the "remove ads" prompt (TASK-092g)', () => {
  it('is minted for a signed-in viewer who was served something, bound to that account', async () => {
    const { server, redis, flags, prompts } = harness([candidate(1)], { prompts: true });
    const result = await server.unitsFor(request());

    expect(result.units).toHaveLength(1);
    expect(flags.asked).toContain('ads_free_upsell');
    const prompt = result.upgradePrompt;
    expect(prompt?.promptId).toMatch(/^[A-Za-z0-9_-]{22}$/u);
    // The shipped window: 24 hours from the serve.
    expect(prompt?.expiresAt).toBe('2026-09-20T10:00:00.000Z');
    expect(JSON.parse((await redis.get(adKeys.upgradePrompt(prompt!.promptId)))!)).toEqual({
      userId: VIEWER,
      placement: 'home_masonry',
      servedAt: NOW.toISOString(),
    });

    expect(await prompts!.claim(prompt!.promptId, VIEWER)).toEqual({
      promptId: prompt!.promptId,
      placement: 'home_masonry',
      servedAt: NOW,
    });
    // Copied into somebody else's checkout, it attributes nothing.
    expect(await prompts!.claim(prompt!.promptId, id(999))).toBeNull();
    expect(await prompts!.claim('A'.repeat(22), VIEWER)).toBeNull();
    expect(await prompts!.claim('not-a-prompt', VIEWER)).toBeNull();
  });

  it('is not minted with the flag off, signed out, for an ad-free viewer or over an empty rail', async () => {
    const off = harness([candidate(1)], { prompts: true });
    off.flags.off.add('ads_free_upsell');
    const served = await off.server.unitsFor(request());
    expect(served.units).toHaveLength(1);
    expect(served.upgradePrompt).toBeNull();

    const anonymous = harness([candidate(1)], { prompts: true });
    expect(
      (
        await anonymous.server.unitsFor(
          request({ viewer: { userId: undefined, entitlement: {}, flags: {} } }),
        )
      ).upgradePrompt,
    ).toBeNull();

    const adFree = harness([candidate(1)], { prompts: true, granted: ['ads.free'] });
    expect(await adFree.server.unitsFor(request())).toEqual({
      units: [],
      adFree: true,
      upgradePrompt: null,
    });

    const empty = harness([], { prompts: true });
    expect((await empty.server.unitsFor(request())).upgradePrompt).toBeNull();
  });

  it('a Redis failure costs the prompt, never the units', async () => {
    const { server, redis } = harness([candidate(1)], { prompts: true });
    const set = redis.set.bind(redis);
    redis.set = (async (key: string, ...rest: unknown[]) => {
      if (key.startsWith(adKeys.upgradePrompt(''))) throw new Error('redis is down');
      return (set as (...args: unknown[]) => Promise<unknown>)(key, ...rest);
    }) as typeof redis.set;

    const result = await server.unitsFor(request());
    expect(result.units).toHaveLength(1);
    expect(result.upgradePrompt).toBeNull();
  });
});

describe('a sponsored listing on another listing’s page (TASK-314)', () => {
  const PAGE = id(900);
  const FOOD = id(701);
  const PIZZA = id(702);
  const SUSHI = id(703);
  const PLUMBING = id(704);

  /** A listing's own campaign, sold on a listing's page. */
  const listing = (n: number, lineage: string[]) =>
    candidate(n, {
      subject: { type: 'business', id: id(100 + n) },
      placements: ['business_page'],
      categoryLineage: lineage,
    });
  const onPage = (overrides: Partial<SponsoredUnitsRequest> = {}) =>
    request({ placement: 'business_page', pageSubjectId: PAGE, ...overrides });
  const pageOf = (lineage: string[]) => ({
    placement: 'business_page' as const,
    slots: 5,
    lineages: { [PAGE]: lineage },
  });

  it('shows the same category, a child and a sibling, and nothing unrelated', async () => {
    const { server } = harness(
      [
        listing(1, [FOOD, PIZZA]),
        listing(2, [FOOD, SUSHI]),
        listing(3, [FOOD]),
        listing(4, [PLUMBING]),
        listing(5, []),
      ],
      pageOf([FOOD, PIZZA]),
    );
    const { units } = await server.unitsFor(onPage());
    expect(units.map((unit) => unit.campaignId).toSorted()).toEqual([id(1), id(2), id(3)]);
    expect(units.every((unit) => unit.placement === 'business_page')).toBe(true);
  });

  /* TASK-326 · `PAGE-2`: the Enhanced profile keeps a listing's own page clear. */

  it('shows no competitor on a page whose listing bought the Enhanced profile', async () => {
    const sold = [listing(1, [FOOD, PIZZA]), listing(2, [FOOD])];
    const clear = harness(sold, { ...pageOf([FOOD, PIZZA]), clearPages: [PAGE] });
    expect((await clear.server.unitsFor(onPage())).units).toEqual([]);

    // Another listing's add-on does not clear this page, and when this one
    // lapses the same request is sold again.
    const lapsed = harness(sold, { ...pageOf([FOOD, PIZZA]), clearPages: [id(999)] });
    expect((await lapsed.server.unitsFor(onPage())).units).toHaveLength(2);
  });

  it('keeps the page clear when it cannot tell, rather than sell a page somebody paid for', async () => {
    const { server } = harness([listing(1, [FOOD])], {
      ...pageOf([FOOD]),
      clearPages: 'unreadable',
    });
    expect((await server.unitsFor(onPage())).units).toEqual([]);
  });

  it('asks only for a listing’s page that could have been sold', async () => {
    // A page in no category is refused before the entitlement read…
    const uncategorised = harness([listing(1, [FOOD])], { ...pageOf([]), clearPages: [PAGE] });
    await uncategorised.server.unitsFor(onPage());
    expect(uncategorised.lookups.clearPages).toBe(0);
    // …and every other placement never asks at all.
    const feed = harness([candidate(1)], { lineages: {}, clearPages: [PAGE] });
    await feed.server.unitsFor(request({ pageSubjectId: PAGE }));
    expect(feed.lookups.clearPages).toBe(0);
  });

  it('never shows the page its own business, whatever it advertises', async () => {
    const own = candidate(1, {
      owner: { type: 'business', id: PAGE },
      subject: { type: 'business', id: PAGE },
      placements: ['business_page'],
      categoryLineage: [FOOD, PIZZA],
    });
    const { server } = harness([own], pageOf([FOOD, PIZZA]));
    expect((await server.unitsFor(onPage())).units).toEqual([]);
  });

  it('shows only listings: a related product or event is not this place’s', async () => {
    const product = candidate(1, { placements: ['business_page'], categoryLineage: [FOOD] });
    const { server } = harness([product], pageOf([FOOD]));
    expect((await server.unitsFor(onPage())).units).toEqual([]);
  });

  it('serves nothing for a page it cannot name, cannot place, or cannot ask about', async () => {
    const related = [listing(1, [FOOD])];
    const named = harness(related, pageOf([FOOD]));
    expect((await named.server.unitsFor(onPage({ pageSubjectId: undefined }))).units).toEqual([]);
    const unfiled = harness(related, pageOf([]));
    expect((await unfiled.server.unitsFor(onPage())).units).toEqual([]);
    // No subjects service: the listing page is not sold at all.
    const blind = harness(related, { placement: 'business_page', slots: 5 });
    expect((await blind.server.unitsFor(onPage())).units).toEqual([]);
  });

  it('believes its own reading of the page, not the categories a client sends', async () => {
    const { server } = harness([listing(1, [PLUMBING])], pageOf([FOOD]));
    const { units } = await server.unitsFor(onPage({ facts: { categoryIds: [PLUMBING] } }));
    expect(units).toEqual([]);
  });

  it('keeps other advertisers off a page an Enhanced Profile covers', async () => {
    const ORG = id(950);
    const { server } = harness([listing(1, [FOOD])], {
      ...pageOf([FOOD]),
      enhanced: { [PAGE]: ORG },
    });
    expect((await server.unitsFor(onPage())).units).toEqual([]);
  });

  it('leaves every other placement as it was', async () => {
    const { server } = harness([candidate(1)], { lineages: {} });
    expect((await server.unitsFor(request())).units).toHaveLength(1);
  });
});

describe('targets an advertiser can choose (TASK-316)', () => {
  const FOOD = id(701);
  const PIZZA = id(702);
  const CITY = id(801);
  const REGION = id(802);
  const POINT = { latitude: 14.6, longitude: 121 };

  it('serves a campaign aimed at a parent category on a child category’s page', async () => {
    const aimed = [candidate(1, { targeting: { categoryIds: [FOOD] } })];
    const known = harness(aimed, { ancestors: { [PIZZA]: [FOOD] } });
    const served = await known.server.unitsFor(request({ facts: { categoryIds: [PIZZA] } }));
    expect(served.units).toHaveLength(1);
    // Without the ancestors the same page matched nothing, which is what shipped before.
    const unknown = harness(aimed, { ancestors: {} });
    expect(
      (await unknown.server.unitsFor(request({ facts: { categoryIds: [PIZZA] } }))).units,
    ).toEqual([]);
    // A page about the parent never matched a campaign aimed at the child, and still does not.
    const child = harness([candidate(1, { targeting: { categoryIds: [PIZZA] } })], {
      ancestors: { [PIZZA]: [FOOD] },
    });
    expect(
      (await child.server.unitsFor(request({ facts: { categoryIds: [FOOD] } }))).units,
    ).toEqual([]);
  });

  it('serves a campaign aimed at a place to a reader the edge puts there', async () => {
    const aimed = [candidate(1, { targeting: { locationIds: [REGION] } })];
    const there = harness(aimed, { placeAt: [CITY, REGION] });
    expect((await there.server.unitsFor(request({ viewerPoint: POINT }))).units).toHaveLength(1);
    const elsewhere = harness(aimed, { placeAt: [id(899)] });
    expect((await elsewhere.server.unitsFor(request({ viewerPoint: POINT }))).units).toEqual([]);
    // No point, no place: the campaign does not serve, as before.
    expect((await there.server.unitsFor(request())).units).toEqual([]);
    // A place the page states itself is believed over the reader's point.
    const stated = harness(aimed, { placeAt: [id(899)] });
    expect(
      (
        await stated.server.unitsFor(
          request({ viewerPoint: POINT, facts: { country: 'GB', locationIds: [REGION] } }),
        )
      ).units,
    ).toHaveLength(1);
    expect(stated.lookups.places).toBe(0);
  });

  it('looks nothing up when no campaign that could serve asks for it', async () => {
    const plain = harness([candidate(1)], { ancestors: { [PIZZA]: [FOOD] }, placeAt: [CITY] });
    const served = await plain.server.unitsFor(
      request({ viewerPoint: POINT, facts: { country: 'GB', categoryIds: [PIZZA] } }),
    );
    expect(served.units).toHaveLength(1);
    expect(plain.lookups).toEqual({ categories: 0, places: 0, clearPages: 0 });

    // Advertising off: nothing is asked at all.
    const off = harness([candidate(1, { targeting: { locationIds: [REGION] } })], {
      placeAt: [REGION],
    });
    off.flags.on = false;
    await off.server.unitsFor(request({ viewerPoint: POINT }));
    expect(off.lookups).toEqual({ categories: 0, places: 0, clearPages: 0 });
  });
});

describe('a surface that names what may be promoted (TASK-322)', () => {
  const listing = (n: number) =>
    candidate(n, { subject: { type: 'business', id: id(100 + n) }, placements: ['quote_flow'] });

  it('promotes only the subjects it was given, and nothing when it gives none', async () => {
    const pool = [listing(1), listing(2), listing(3)];
    const { server } = harness(pool, { placement: 'quote_flow', slots: 5 });
    const ask = (onlySubjectIds?: string[]) =>
      server.unitsFor(
        request({
          placement: 'quote_flow',
          ...(onlySubjectIds === undefined ? {} : { onlySubjectIds }),
        }),
      );

    expect((await ask([id(102), id(999)])).units.map((unit) => unit.subject.id)).toEqual([id(102)]);
    expect((await ask([])).units).toEqual([]);
    // Unnamed, the placement serves whatever it accepts — the rule every other surface keeps.
    expect((await ask()).units).toHaveLength(3);
  });

  it('draws only businesses in a quote request, as the placement is sold', () => {
    expect(placementAccepts('quote_flow', 'business')).toBe(true);
    expect(placementAccepts('quote_flow', 'product')).toBe(false);
  });
});
