/* oxlint-disable no-await-in-loop -- the two network cases run one after the other on purpose. */
/**
 * `ClickService` — a click on a sponsored unit, and invalid-click filtering
 * (P79 · `ADS-1`; PDD §13 "invalid-click filtering by device/IP heuristics";
 * PRD §12 q509). An invalid click is counted and never charged; a valid CPC
 * click is charged its price, clipped to what is left of the budget.
 */

import { describe, expect, it } from 'vitest';

import { adKeys } from '../../../src/modules/ads/ads.constants.js';
import { AdCountersService } from '../../../src/modules/ads/serving/ad-counters.service.js';
import type { ImpressionRecord } from '../../../src/modules/ads/serving/ad-server.service.js';
import { ClickService } from '../../../src/modules/ads/serving/click.service.js';
import { ViewerKeysService } from '../../../src/modules/ads/serving/viewer-keys.service.js';
import { FakeAdsRedis, fakeConfig } from './support/ads-fakes.js';

const CAMPAIGN = '79797979-1111-4000-8000-000000000001';
const BUSINESS = '79797979-1111-4000-8000-000000000002';
const PRODUCT = '79797979-1111-4000-8000-000000000003';
const VIEWER = '79797979-1111-4000-8000-000000000004';
const OWNER = '79797979-1111-4000-8000-000000000005';
const IMPRESSION = 'AAAAAAAAAAAAAAAAAAAAAA';
const SERVED = new Date('2026-09-19T12:00:00Z');
const DAY = '2026-09-19';

function record(overrides: Partial<ImpressionRecord> = {}): ImpressionRecord {
  return {
    campaignId: CAMPAIGN,
    owner: { type: 'business', id: BUSINESS },
    placement: 'search',
    subject: { type: 'product', id: PRODUCT },
    bidModel: 'cpc',
    priceMinor: 40,
    dailyBudgetMinor: 1000,
    monthlyBudgetMinor: null,
    day: DAY,
    month: '2026-09',
    viewerKey: `u:${VIEWER}`,
    servedAt: SERVED.toISOString(),
    destination: `/products/${PRODUCT}`,
    ...overrides,
  };
}

function harness(served: ImpressionRecord | null = record(), grants: { scopeId: string }[] = []) {
  const redis = new FakeAdsRedis();
  const counters = new AdCountersService(redis);
  if (served !== null) redis.values.set(adKeys.impression(IMPRESSION), JSON.stringify(served));
  const service = new ClickService(
    counters,
    new ViewerKeysService(counters),
    { grantsOf: async () => grants } as never,
    fakeConfig() as never,
  );
  const click = (overrides: Partial<Parameters<ClickService['click']>[0]> = {}) =>
    service.click({
      impressionId: IMPRESSION,
      userId: VIEWER,
      ip: '203.0.113.9',
      userAgent: 'test',
      now: new Date(SERVED.getTime() + 5000),
      ...overrides,
    });
  const spent = () => redis.number(adKeys.spendDay(CAMPAIGN, DAY));
  const stat = (field: 'clk' | 'inv' | 'spend') =>
    redis.number(adKeys.stat(field, CAMPAIGN, DAY, 'search'));
  return { redis, click, spent, stat, service };
}

describe('a valid click', () => {
  it('charges a CPC click its price, counts it and answers the destination', async () => {
    const { click, spent, stat } = harness();
    expect(await click()).toBe(`/products/${PRODUCT}`);
    // 40 minor units is 40 000 millis.
    expect(spent()).toBe(40_000);
    expect(stat('clk')).toBe(1);
    expect(stat('spend')).toBe(40_000);
    expect(stat('inv')).toBe(0);
  });

  it('charges a CPM or promotion click nothing — they paid for the impression', async () => {
    const cpm = harness(record({ bidModel: 'cpm', priceMinor: 300 }));
    await cpm.click();
    expect(cpm.spent()).toBe(0);
    expect(cpm.stat('clk')).toBe(1);
    const promotion = harness(record({ bidModel: null, priceMinor: null, dailyBudgetMinor: null }));
    await promotion.click();
    expect(promotion.spent()).toBe(0);
  });

  it('charges the last click of a day only what is left of the budget', async () => {
    const { click, redis, spent } = harness();
    redis.values.set(adKeys.spendDay(CAMPAIGN, DAY), String(1_000_000 - 10_000));
    await click();
    expect(spent()).toBe(1_000_000);
  });

  it('remembers a signed-in viewer’s click for attribution', async () => {
    const { click, redis } = harness();
    await click();
    const memo = redis.values.get(adKeys.attributionBusiness(VIEWER, BUSINESS));
    expect(JSON.parse(memo ?? '{}')).toMatchObject({
      campaignId: CAMPAIGN,
      placement: 'search',
      day: DAY,
    });
    expect(redis.values.has(adKeys.attributionSubject(VIEWER, 'product', PRODUCT))).toBe(true);
    // The window is `ads.attribution_window_hours`: 24 h.
    expect(redis.ttls.get(adKeys.attributionBusiness(VIEWER, BUSINESS))).toBe(24 * 3600);
  });
});

describe('invalid clicks — counted, never charged', () => {
  it('a second click on one impression', async () => {
    const { click, spent, stat } = harness();
    await click();
    expect(await click({ now: new Date(SERVED.getTime() + 9000) })).toBe(`/products/${PRODUCT}`);
    expect(spent()).toBe(40_000);
    expect(stat('clk')).toBe(1);
    expect(stat('inv')).toBe(1);
  });

  it('a click by a member of the advertising business', async () => {
    const { click, spent, stat } = harness(record({ viewerKey: `u:${OWNER}` }), [
      { scopeId: BUSINESS },
    ]);
    await click({ userId: OWNER });
    expect(spent()).toBe(0);
    expect(stat('inv')).toBe(1);
  });

  it('a click faster than a person can make one', async () => {
    const { click, spent } = harness();
    await click({ now: new Date(SERVED.getTime() + 100) });
    expect(spent()).toBe(0);
  });

  it('a click from somebody the unit was not served to', async () => {
    const { click, spent, stat } = harness();
    await click({ userId: '79797979-1111-4000-8000-00000000ffff' });
    expect(spent()).toBe(0);
    expect(stat('inv')).toBe(1);
  });

  it('a viewer past the day’s click limit on one campaign', async () => {
    const { click, redis, spent } = harness();
    redis.values.set(adKeys.viewerClicks(`u:${VIEWER}`, CAMPAIGN, DAY), '3');
    await click();
    expect(spent()).toBe(0);
  });

  it('a network past its hourly click limit, whoever is clicking', async () => {
    // Twenty clicks an hour from one network are billed; the twenty-first is not.
    const at = new Date(SERVED.getTime() + 5000);
    const hour = Math.floor(at.getTime() / 3_600_000);
    for (const [before, billed] of [
      [19, true],
      [20, false],
    ] as const) {
      const { click, redis, spent } = harness();
      const network = await new ViewerKeysService(new AdCountersService(redis)).networkKey(
        '198.51.100.7',
        at,
      );
      redis.values.set(adKeys.networkClicks(network ?? '', hour), String(before));
      await click({ ip: '198.51.100.7', now: at });
      expect(spent() > 0, `after ${before} clicks from the network`).toBe(billed);
    }
  });

  it('an impression past its click window answers nothing and bills nothing', async () => {
    const { click, spent } = harness(null);
    expect(await click()).toBeNull();
    expect(spent()).toBe(0);
  });
});

describe('a click recorded on the server (TASK-322 · `SPONSORED_CLICKS`)', () => {
  const at = new Date(SERVED.getTime() + 5000);

  it('charges it by the same rules and says what it cost and what it promoted', async () => {
    const { service, spent, stat } = harness();
    expect(await service.record({ impressionId: IMPRESSION, userId: VIEWER, now: at })).toEqual({
      campaignId: CAMPAIGN,
      subjectId: PRODUCT,
      charged: true,
      costMillis: 40_000,
    });
    expect(spent()).toBe(40_000);
    expect(stat('clk')).toBe(1);
  });

  it('counts an invalid one and charges nothing for it', async () => {
    const { service, spent, stat } = harness();
    await service.record({ impressionId: IMPRESSION, userId: VIEWER, now: at });
    // The same unit again: a duplicate, however it arrives.
    expect(await service.record({ impressionId: IMPRESSION, userId: VIEWER, now: at })).toEqual({
      campaignId: CAMPAIGN,
      subjectId: PRODUCT,
      charged: false,
      costMillis: 0,
    });
    expect(spent()).toBe(40_000);
    expect(stat('inv')).toBe(1);
  });

  it('answers nothing for a unit past its window, and reads a subject without recording', async () => {
    const gone = harness(null);
    expect(await gone.service.record({ impressionId: IMPRESSION, userId: VIEWER })).toBeNull();
    expect(await gone.service.subjectOf(IMPRESSION)).toBeNull();

    const live = harness();
    expect(await live.service.subjectOf(IMPRESSION)).toBe(PRODUCT);
    expect(live.stat('clk')).toBe(0);
    expect(live.spent()).toBe(0);
  });
});
