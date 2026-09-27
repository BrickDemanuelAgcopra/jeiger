/**
 * `ClickService`'s edges beside `click.service.test.ts`: an unreadable
 * impression record, an organizer's boost (no RBAC, no lead memo), an RBAC
 * outage treated as a self-click, a monthly cap, and a request with no address.
 */

import { describe, expect, it } from 'vitest';

import { adKeys } from '../../../src/modules/ads/ads.constants.js';
import { AdCountersService } from '../../../src/modules/ads/serving/ad-counters.service.js';
import type { ImpressionRecord } from '../../../src/modules/ads/serving/ad-server.service.js';
import { ClickService } from '../../../src/modules/ads/serving/click.service.js';
import { ViewerKeysService } from '../../../src/modules/ads/serving/viewer-keys.service.js';
import { FakeAdsRedis, fakeConfig } from './support/ads-fakes.js';

const CAMPAIGN = '79797979-2222-4000-8000-000000000001';
const BUSINESS = '79797979-2222-4000-8000-000000000002';
const EVENT = '79797979-2222-4000-8000-000000000003';
const VIEWER = '79797979-2222-4000-8000-000000000004';
const ORGANIZER = '79797979-2222-4000-8000-000000000005';
const IMPRESSION = 'BBBBBBBBBBBBBBBBBBBBBB';
const SERVED = new Date('2026-09-19T12:00:00Z');
const DAY = '2026-09-19';

function record(overrides: Partial<ImpressionRecord> = {}): ImpressionRecord {
  return {
    campaignId: CAMPAIGN,
    owner: { type: 'business', id: BUSINESS },
    placement: 'search',
    subject: { type: 'event', id: EVENT },
    bidModel: 'cpc',
    priceMinor: 40,
    dailyBudgetMinor: 1000,
    monthlyBudgetMinor: null,
    day: DAY,
    month: '2026-09',
    viewerKey: `u:${VIEWER}`,
    servedAt: SERVED.toISOString(),
    destination: `/events/${EVENT}`,
    ...overrides,
  };
}

function harness(raw: string | null, rbac: { grantsOf: () => Promise<{ scopeId: string }[]> }) {
  const redis = new FakeAdsRedis();
  const counters = new AdCountersService(redis);
  if (raw !== null) redis.values.set(adKeys.impression(IMPRESSION), raw);
  const service = new ClickService(
    counters,
    new ViewerKeysService(counters),
    rbac as never,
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
  const stat = (field: 'clk' | 'inv' | 'spend') =>
    redis.number(adKeys.stat(field, CAMPAIGN, DAY, 'search'));
  return { redis, click, stat };
}

const noGrants = { grantsOf: async () => [] };

describe('ClickService edges', () => {
  it('answers null for a record that is not JSON or names no campaign', async () => {
    expect(await harness('not json', noGrants).click()).toBeNull();
    expect(await harness(JSON.stringify({ campaignId: 7 }), noGrants).click()).toBeNull();
  });

  it('treats the organizer clicking their own boost as a self-click, with no RBAC read', async () => {
    let asked = false;
    const h = harness(JSON.stringify(record({ owner: { type: 'organizer', id: ORGANIZER } })), {
      grantsOf: async () => {
        asked = true;
        return [];
      },
    });
    expect(await h.click({ userId: ORGANIZER })).toBe(`/events/${EVENT}`);
    expect(h.stat('inv')).toBe(1);
    expect(asked).toBe(false);
  });

  it('credits a stranger’s click on a boost to the event only, never to a business', async () => {
    const h = harness(
      JSON.stringify(record({ owner: { type: 'organizer', id: ORGANIZER } })),
      noGrants,
    );
    await h.click();
    expect(h.stat('clk')).toBe(1);
    expect(h.redis.values.has(adKeys.attributionSubject(VIEWER, 'event', EVENT))).toBe(true);
    expect(h.redis.values.has(adKeys.attributionBusiness(VIEWER, ORGANIZER))).toBe(false);
  });

  it('treats an unanswerable membership as the business’s own click', async () => {
    const h = harness(JSON.stringify(record()), {
      grantsOf: async () => Promise.reject(new Error('rbac down')),
    });
    await h.click();
    expect(h.stat('inv')).toBe(1);
    expect(h.stat('spend')).toBe(0);
  });

  it('clips a CPC click to what the month has left', async () => {
    const h = harness(JSON.stringify(record({ monthlyBudgetMinor: 10 })), noGrants);
    await h.click();
    expect(h.stat('spend')).toBe(10_000);
  });

  it('charges nothing for a CPM or unpriced unit, and counts a click with no address', async () => {
    const cpm = harness(JSON.stringify(record({ bidModel: 'cpm' })), noGrants);
    await cpm.click({ ip: undefined });
    expect(cpm.stat('clk')).toBe(1);
    expect(cpm.stat('spend')).toBe(0);
    const unpriced = harness(JSON.stringify(record({ priceMinor: null })), noGrants);
    await unpriced.click();
    expect(unpriced.stat('spend')).toBe(0);
  });

  it('judges the click at the current time when none is given', async () => {
    const h = harness(JSON.stringify(record()), noGrants);
    expect(await h.click({ now: undefined })).toBe(`/events/${EVENT}`);
  });
});
