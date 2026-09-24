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
import { AdTargetingSchema, type AdPlacement, type AdTargeting } from '@jeiger/contracts';

import { adKeys } from '../../../src/modules/ads/ads.constants.js';
import type { AdCandidate } from '../../../src/modules/ads/serving/ad-candidate.cache.js';
import { AdCountersService } from '../../../src/modules/ads/serving/ad-counters.service.js';
import {
  AdServer,
  type ImpressionRecord,
} from '../../../src/modules/ads/serving/ad-server.service.js';
import type { SponsoredUnitsRequest } from '../../../src/modules/ads/serving/sponsored-units.port.js';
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
    ...rest,
    targeting: AdTargetingSchema.parse(targeting ?? {}),
    auction:
      auction === null
        ? null
        : {
            bidModel: 'cpm',
            priceMinor: 100,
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
  } = {},
) {
  const redis = new FakeAdsRedis();
  const counters = new AdCountersService(redis);
  const flags = new FakeFlags();
  const config = fakeConfig({
    'ads.weights': WEIGHTS,
    'ads.inventory': openInventory(
      options.placement ?? 'home_masonry',
      options.slots ?? 2,
      options.cap ?? null,
    ),
    ...options.config,
  });
  const server = new AdServer(
    { candidates: async () => candidates } as never,
    counters,
    new ViewerKeysService(counters),
    flags as never,
    new FakeEntitlements(new Set(options.granted ?? [])) as never,
    config as never,
  );
  return { server, redis, flags, config };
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

describe('the gates before the auction', () => {
  it('serves nothing when the ads flag is off', async () => {
    const { server, flags } = harness([candidate(1)]);
    flags.on = false;
    expect(await server.unitsFor(request())).toEqual({ units: [], adFree: false });
    expect(flags.asked).toEqual(['ads']);
  });

  it('serves nothing from a placement the inventory has not opened (the shipped default)', async () => {
    const { server } = harness([candidate(1)], { placement: 'search' });
    expect((await server.unitsFor(request({ placement: 'home_masonry' }))).units).toEqual([]);
  });

  it('hides every unit from a viewer who holds ads.free, and says so (ADS-2)', async () => {
    const { server, redis } = harness([candidate(1), candidate(2)], { granted: ['ads.free'] });
    expect(await server.unitsFor(request())).toEqual({ units: [], adFree: true });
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
    expect(await broken.unitsFor(request())).toEqual({ units: [], adFree: false });
    expect(await server.unitsFor(request())).toEqual({ units: [], adFree: false });
  });
});
