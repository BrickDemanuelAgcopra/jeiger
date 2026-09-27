/**
 * The budget counters (`AdCountersService`) — taken first and given back on
 * overshoot, never read-then-written — and the salted viewer keys
 * (`ViewerKeysService`) that frequency caps and click filtering use.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AdCountersService } from '../../../src/modules/ads/serving/ad-counters.service.js';
import { ViewerKeysService } from '../../../src/modules/ads/serving/viewer-keys.service.js';
import { adKeys, dirtyMember } from '../../../src/modules/ads/ads.constants.js';
import { FakeAdsRedis } from './support/ads-fakes.js';

const CLOCK = { id: 'c1', day: '2026-05-01', month: '2026-05' };

describe('AdCountersService', () => {
  let redis: FakeAdsRedis;
  let counters: AdCountersService;

  beforeEach(() => {
    redis = new FakeAdsRedis();
    counters = new AdCountersService(redis);
  });

  it('reads nothing for no campaigns, and zero for unreadable values', async () => {
    expect((await counters.read([], 'v')).size).toBe(0);
    await redis.set(adKeys.spendDay('c1', CLOCK.day), 'junk', 'EX', 60);
    await redis.set(adKeys.clicksDay('c1', CLOCK.day), '4', 'EX', 60);
    expect((await counters.read([CLOCK], 'v')).get('c1')).toEqual({
      spentTodayMillis: 0,
      spentMonthMillis: 0,
      impressionsToday: 0,
      clicksToday: 4,
      viewerImpressions: 0,
    });
  });

  describe('reserve', () => {
    it('takes nothing for a free impression', async () => {
      expect(await counters.reserve(CLOCK, 0, 10, null)).toBe(true);
      expect(redis.values.size).toBe(0);
    });

    it('takes within both caps', async () => {
      expect(await counters.reserve(CLOCK, 5, 10, 100)).toBe(true);
      expect(redis.number(adKeys.spendDay('c1', CLOCK.day))).toBe(5);
      expect(redis.number(adKeys.spendMonth('c1', CLOCK.month))).toBe(5);
    });

    it('gives the day back when the day cap is passed', async () => {
      await counters.reserve(CLOCK, 8, 10, null);
      expect(await counters.reserve(CLOCK, 5, 10, null)).toBe(false);
      expect(redis.number(adKeys.spendDay('c1', CLOCK.day))).toBe(8);
    });

    it('gives both back when the month cap is passed', async () => {
      await redis.incrby(adKeys.spendMonth('c1', CLOCK.month), 98);
      expect(await counters.reserve(CLOCK, 5, 10, 100)).toBe(false);
      expect(redis.number(adKeys.spendDay('c1', CLOCK.day))).toBe(0);
      expect(redis.number(adKeys.spendMonth('c1', CLOCK.month))).toBe(98);
    });
  });

  describe('takeUpTo', () => {
    it('takes nothing for no cost', async () => {
      expect(await counters.takeUpTo(CLOCK, 0, 10, null)).toBe(0);
    });

    it('takes the whole cost when it fits', async () => {
      expect(await counters.takeUpTo(CLOCK, 4, 10, null)).toBe(4);
    });

    it('takes only what the day allows, and nothing once it is spent', async () => {
      await redis.incrby(adKeys.spendDay('c1', CLOCK.day), 8);
      expect(await counters.takeUpTo(CLOCK, 5, 10, null)).toBe(2);
      expect(redis.number(adKeys.spendDay('c1', CLOCK.day))).toBe(10);
      expect(await counters.takeUpTo(CLOCK, 5, 10, null)).toBe(0);
      expect(redis.number(adKeys.spendMonth('c1', CLOCK.month))).toBe(2);
    });

    it('takes only what the month allows', async () => {
      await redis.incrby(adKeys.spendMonth('c1', CLOCK.month), 97);
      expect(await counters.takeUpTo(CLOCK, 5, 100, 100)).toBe(3);
      expect(redis.number(adKeys.spendDay('c1', CLOCK.day))).toBe(3);
      expect(redis.number(adKeys.spendMonth('c1', CLOCK.month))).toBe(100);
    });
  });

  it('counts an impression, with spend only when it cost something', async () => {
    await counters.impression(CLOCK, 'search', 'v', 0);
    expect(redis.values.has(adKeys.stat('spend', 'c1', CLOCK.day, 'search'))).toBe(false);
    await counters.impression(CLOCK, 'search', 'v', 7);
    expect(redis.number(adKeys.stat('imp', 'c1', CLOCK.day, 'search'))).toBe(2);
    expect(redis.number(adKeys.stat('spend', 'c1', CLOCK.day, 'search'))).toBe(7);
    expect(redis.number(adKeys.frequency('v', 'c1', CLOCK.day))).toBe(2);
    expect(redis.sets.get(adKeys.dirty())?.has(dirtyMember('c1', CLOCK.day, 'search'))).toBe(true);
  });

  it('counts clicks, invalid clicks, leads and conversions', async () => {
    await counters.click(CLOCK, 'search', 'v', 0);
    await counters.click(CLOCK, 'search', 'v', 3);
    await counters.invalidClick(CLOCK, 'search');
    await counters.attributed('lead', CLOCK, 'search');
    await counters.attributed('conversion', CLOCK, 'search');
    expect(redis.number(adKeys.stat('clk', 'c1', CLOCK.day, 'search'))).toBe(2);
    expect(redis.number(adKeys.stat('spend', 'c1', CLOCK.day, 'search'))).toBe(3);
    expect(redis.number(adKeys.viewerClicks('v', 'c1', CLOCK.day))).toBe(2);
    expect(redis.number(adKeys.stat('inv', 'c1', CLOCK.day, 'search'))).toBe(1);
    expect(redis.number(adKeys.stat('lead', 'c1', CLOCK.day, 'search'))).toBe(1);
    expect(redis.number(adKeys.stat('conv', 'c1', CLOCK.day, 'search'))).toBe(1);
  });
});

describe('ViewerKeysService', () => {
  const NOW = new Date('2026-05-01T12:00:00Z');
  let redis: FakeAdsRedis;
  let keys: ViewerKeysService;

  beforeEach(() => {
    redis = new FakeAdsRedis();
    keys = new ViewerKeysService(new AdCountersService(redis));
  });

  it('is the account id for a signed-in viewer, and asks for no salt', async () => {
    expect(await keys.viewerKey('u1', '1.2.3.4', 'UA', NOW)).toBe('u:u1');
    expect(redis.values.size).toBe(0);
  });

  it('hashes an anonymous viewer with the day’s salt, the same all day', async () => {
    const first = await keys.viewerKey(undefined, '1.2.3.4', 'UA', NOW);
    expect(first).toMatch(/^a:[A-Za-z0-9_-]{32}$/u);
    expect(await keys.viewerKey(undefined, '1.2.3.4', 'UA', NOW)).toBe(first);
    expect(await keys.viewerKey(undefined, undefined, undefined, NOW)).not.toBe(first);
    expect(redis.ttls.get(adKeys.salt('2026-05-01'))).toBeGreaterThan(0);
  });

  it('has no network key without an address', async () => {
    expect(await keys.networkKey(undefined, NOW)).toBeNull();
    expect(await keys.networkKey('', NOW)).toBeNull();
    expect(await keys.networkKey('1.2.3.4', NOW)).toMatch(/^[A-Za-z0-9_-]{32}$/u);
  });

  it('uses the salt another replica minted first', async () => {
    const set = vi.spyOn(redis, 'set').mockResolvedValueOnce(null);
    const get = vi
      .spyOn(redis, 'get')
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce('their-salt');
    const theirs = await keys.networkKey('1.2.3.4', NOW);
    set.mockRestore();
    get.mockRestore();
    await redis.set(adKeys.salt('2026-05-01'), 'their-salt', 'EX', 60);
    expect(await keys.networkKey('1.2.3.4', NOW)).toBe(theirs);
  });

  it('falls back to its own salt when the winner’s cannot be read', async () => {
    vi.spyOn(redis, 'set').mockResolvedValueOnce(null);
    vi.spyOn(redis, 'get').mockResolvedValue(null);
    expect(await keys.networkKey('1.2.3.4', NOW)).toMatch(/^[A-Za-z0-9_-]{32}$/u);
  });
});
