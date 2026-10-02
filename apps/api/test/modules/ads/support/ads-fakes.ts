/**
 * Fakes for the ads module's unit tests (P79): an in-memory Redis over the
 * module's narrow `AdsRedis` port, a config reader over a plain object, a flag
 * switch and a `can()` that grants whichever keys a test names.
 */

import {
  CLOSED_AD_INVENTORY,
  CONFIG_KEYS,
  type AdInventory,
  type AdPlacement,
  type AdWeights,
  type Decision,
  allow,
  deny,
} from '@jeiger/contracts';

import type { RetargetingRedis } from '../../../../src/modules/ads/audiences/retargeting.service.js';
import type { AdsRedis } from '../../../../src/modules/ads/serving/ad-counters.service.js';
import { ConfigValueUnavailableError } from '../../../../src/modules/config/config-store.types.js';

export class FakeAdsRedis implements AdsRedis {
  readonly values = new Map<string, string>();
  readonly sets = new Map<string, Set<string>>();
  readonly ttls = new Map<string, number>();

  async get(key: string): Promise<string | null> {
    return this.values.get(key) ?? null;
  }

  async mget(...keys: string[]): Promise<(string | null)[]> {
    return keys.map((key) => this.values.get(key) ?? null);
  }

  async set(
    key: string,
    value: string,
    _token: 'EX',
    seconds: number,
    nx?: 'NX',
  ): Promise<'OK' | null> {
    if (nx === 'NX' && this.values.has(key)) return null;
    this.values.set(key, value);
    this.ttls.set(key, seconds);
    return 'OK';
  }

  async del(...keys: string[]): Promise<number> {
    let removed = 0;
    for (const key of keys) if (this.values.delete(key)) removed += 1;
    return removed;
  }

  async incr(key: string): Promise<number> {
    return this.incrby(key, 1);
  }

  async incrby(key: string, increment: number): Promise<number> {
    const next = Number(this.values.get(key) ?? 0) + increment;
    this.values.set(key, String(next));
    return next;
  }

  async decrby(key: string, decrement: number): Promise<number> {
    return this.incrby(key, -decrement);
  }

  async expire(key: string, seconds: number): Promise<number> {
    if (!this.values.has(key)) return 0;
    this.ttls.set(key, seconds);
    return 1;
  }

  async sadd(key: string, ...members: string[]): Promise<number> {
    const set = this.sets.get(key) ?? new Set<string>();
    const before = set.size;
    for (const member of members) set.add(member);
    this.sets.set(key, set);
    return set.size - before;
  }

  async spop(key: string, count: number): Promise<string[]> {
    const set = this.sets.get(key) ?? new Set<string>();
    const popped = [...set].slice(0, count);
    for (const member of popped) set.delete(member);
    return popped;
  }

  /** A counter's value, as a number. */
  number(key: string): number {
    return Number(this.values.get(key) ?? 0);
  }
}

/** A `ConfigStore` over the catalogue defaults, with overrides; an undefaulted key throws as the real one does. */
export function fakeConfig(overrides: Record<string, unknown> = {}) {
  const values = new Map<string, unknown>(
    CONFIG_KEYS.filter((definition) => definition.default !== undefined).map((definition) => [
      definition.key,
      definition.default,
    ]),
  );
  for (const [key, value] of Object.entries(overrides)) values.set(key, value);
  return {
    values,
    get: async (key: string) => {
      if (!values.has(key)) throw new ConfigValueUnavailableError(key);
      return values.get(key);
    },
  };
}

export const WEIGHTS: AdWeights = {
  relevance: { keyword: 2, category: 1, geo: 1, interest: 1 },
  ctrPrior: { clicks: 1, impressions: 100 },
};

/** An inventory with one placement open for `slots` units. */
export function openInventory(
  placement: AdPlacement,
  slots = 2,
  frequencyCapPerDay: number | null = null,
): AdInventory {
  return {
    ...CLOSED_AD_INVENTORY,
    [placement]: { enabled: true, slots, frequencyCapPerDay, bidModels: ['cpc', 'cpm'] },
  };
}

export class FakeFlags {
  on = true;
  /** Keys that are off whatever `on` says — P87a asks two flags, not one. */
  readonly off = new Set<string>();
  readonly asked: string[] = [];

  async isOn(key: string): Promise<boolean> {
    this.asked.push(key);
    return this.on && !this.off.has(key);
  }
}

export class FakeEntitlements {
  constructor(readonly granted = new Set<string>()) {}

  async can(_context: unknown, key: string): Promise<Decision> {
    return this.granted.has(key) ? allow() : deny('plan');
  }
}

/**
 * P101g · an in-memory Redis over retargeting's narrow port: strings with
 * TTLs, sorted sets, and a SCAN over the keys. TTLs are recorded, not run —
 * a test reads them to prove a list expires.
 */
export class FakeRetargetingRedis implements RetargetingRedis {
  readonly values = new Map<string, string>();
  readonly zsets = new Map<string, Map<string, number>>();
  readonly ttls = new Map<string, number>();

  async get(key: string): Promise<string | null> {
    return this.values.get(key) ?? null;
  }

  async set(
    key: string,
    value: string,
    _token: 'EX',
    seconds: number,
    nx: 'NX',
  ): Promise<'OK' | null> {
    if (nx === 'NX' && this.values.has(key)) return null;
    this.values.set(key, value);
    this.ttls.set(key, seconds);
    return 'OK';
  }

  async expire(key: string, seconds: number): Promise<number> {
    if (!this.values.has(key) && !this.zsets.has(key)) return 0;
    this.ttls.set(key, seconds);
    return 1;
  }

  async zadd(key: string, score: number, member: string): Promise<number> {
    const set = this.zsets.get(key) ?? new Map<string, number>();
    const added = set.has(member) ? 0 : 1;
    set.set(member, score);
    this.zsets.set(key, set);
    return added;
  }

  async zscore(key: string, member: string): Promise<string | null> {
    const score = this.zsets.get(key)?.get(member);
    return score === undefined ? null : String(score);
  }

  async zrem(key: string, ...members: string[]): Promise<number> {
    const set = this.zsets.get(key);
    if (set === undefined) return 0;
    let removed = 0;
    for (const member of members) if (set.delete(member)) removed += 1;
    return removed;
  }

  async zremrangebyscore(key: string, min: number | string, max: number | string): Promise<number> {
    const set = this.zsets.get(key);
    if (set === undefined) return 0;
    const low = min === '-inf' ? -Infinity : Number(min);
    const exclusive = typeof max === 'string' && max.startsWith('(');
    const high = Number(typeof max === 'string' ? max.replace('(', '') : max);
    let removed = 0;
    for (const [member, score] of set) {
      if (score >= low && (exclusive ? score < high : score <= high)) {
        set.delete(member);
        removed += 1;
      }
    }
    return removed;
  }

  async scan(
    _cursor: string | number,
    _match: 'MATCH',
    pattern: string,
    _count: 'COUNT',
    _n: number,
  ): Promise<[string, string[]]> {
    const prefix = pattern.replace(/\*$/u, '');
    return ['0', [...this.values.keys()].filter((key) => key.startsWith(prefix))];
  }
}
