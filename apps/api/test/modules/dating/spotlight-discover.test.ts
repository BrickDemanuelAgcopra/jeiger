/**
 * Spotlight and Discover (P68 · `DATE-5`, `DATE-3`; ADR-076 §8, §9).
 *
 * Spotlight: refused, its credit handed back, while neither the credit's pack
 * nor the region has terms (TASK-092g: a pack's own terms win); a window used during a running one queues behind it. Discover: one set
 * per person per Discover day — drawn once, stored, the same all day, a new
 * one from the refresh time — with acted-on people kept and marked.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { DatingDiscoverPageSchema, type DatingWeights } from '@jeiger/contracts';

import type {
  WalletReceipt,
  WalletSpendRequest,
} from '../../../src/modules/commerce/wallet/wallet.port.js';
import { ConfigValueUnavailableError } from '../../../src/modules/config/config-store.types.js';
import type {
  SpotlightWindow,
  StoredDiscoverSet,
} from '../../../src/modules/dating/consumables/dating-consumables.store.js';
import { DiscoverService } from '../../../src/modules/dating/consumables/discover.service.js';
import { SpotlightService } from '../../../src/modules/dating/consumables/spotlight.service.js';
import {
  ALICE,
  BOB,
  CARA,
  candidateFacts,
  FakeDatingProfiles,
  FakeSocialGraph,
  VIEWER,
} from './support/dating-fakes.js';
import { FakeScopedConfig, FakeSwipeStore } from './support/swipe-fakes.js';

const actor = {
  userId: VIEWER,
  entitlement: { userId: VIEWER, audience: 'consumer' as const, country: 'DE' },
};

class FakeWallet {
  readonly spent: WalletSpendRequest[] = [];
  readonly released: WalletReceipt[] = [];
  /** TASK-092g · the terms of the pack the next credit comes from. */
  boost: WalletReceipt['boost'] = null;
  async spend(request: WalletSpendRequest): Promise<WalletReceipt> {
    this.spent.push(request);
    return {
      userId: request.userId,
      kind: request.kind,
      from: 'purchase',
      available: 0,
      lotId: 'lot',
      boost: this.boost,
      idempotencyKey: request.idempotencyKey,
    };
  }
  async release(receipt: WalletReceipt | null): Promise<void> {
    if (receipt !== null) this.released.push(receipt);
  }

  async view(): Promise<never> {
    throw new Error('not used by the dating services');
  }
}

class FakeConsumables {
  readonly windows: (SpotlightWindow & { userId: string })[] = [];
  readonly sets = new Map<string, StoredDiscoverSet & { country: string | null }>();
  failSpotlightWrite = false;

  async latestSpotlightEnd(_manager: unknown, userId: string): Promise<Date | null> {
    const mine = this.windows.filter((window) => window.userId === userId);
    return mine.length === 0
      ? null
      : new Date(Math.max(...mine.map((window) => window.endsAt.getTime())));
  }
  readonly multipliers: (number | null)[] = [];
  async insertSpotlight(
    _manager: unknown,
    userId: string,
    window: SpotlightWindow,
    _at?: Date,
    multiplier: number | null = null,
  ): Promise<void> {
    if (this.failSpotlightWrite) throw new Error('postgres is down');
    this.windows.push({ userId, ...window });
    this.multipliers.push(multiplier);
  }
  async currentSpotlight(userId: string, now: Date): Promise<SpotlightWindow | null> {
    return (
      this.windows
        .filter((window) => window.userId === userId && window.endsAt > now)
        .toSorted((a, b) => a.startsAt.getTime() - b.startsAt.getTime())[0] ?? null
    );
  }
  async discoverSet(userId: string, day: string): Promise<StoredDiscoverSet | null> {
    return this.sets.get(`${userId}:${day}`) ?? null;
  }
  async saveDiscoverSet(
    userId: string,
    set: StoredDiscoverSet,
    country: string | null,
  ): Promise<StoredDiscoverSet> {
    const key = `${userId}:${set.day}`;
    if (!this.sets.has(key)) this.sets.set(key, { ...set, country });
    return this.sets.get(key) as StoredDiscoverSet;
  }
}

let config: FakeScopedConfig;
let wallet: FakeWallet;
let consumables: FakeConsumables;
let profiles: FakeDatingProfiles;

beforeEach(() => {
  config = new FakeScopedConfig();
  config.unavailable = (key) => new ConfigValueUnavailableError(key);
  wallet = new FakeWallet();
  consumables = new FakeConsumables();
  profiles = new FakeDatingProfiles();
});

describe('Spotlight', () => {
  let service: SpotlightService;
  const now = new Date('2026-09-18T12:00:00.000Z');

  beforeEach(() => {
    service = new SpotlightService(
      consumables as never,
      new FakeSwipeStore() as never,
      config as never,
      wallet,
      profiles,
    );
  });

  it('is refused 503 unconfigured, the credit handed back, until both numbers have a row', async () => {
    await expect(service.use(actor, now)).rejects.toMatchObject({
      reason: 'unavailable',
      details: { reason: 'unconfigured' },
    });
    config.set('dating.spotlight_minutes', 'global', 30);
    await expect(service.use(actor, now)).rejects.toMatchObject({ reason: 'unavailable' });
    expect(wallet.released.map((receipt) => receipt.idempotencyKey)).toEqual(
      wallet.spent.map((request) => request.idempotencyKey),
    );
    expect((await service.status(actor, now)).configured).toBe(false);
  });

  it('runs a credit from a boost pack on the pack’s own terms, with or without the region’s (TASK-092g)', async () => {
    wallet.boost = { minutes: 180, multiplier: 1.5 };
    const packed = await service.use(actor, now);
    expect(packed.multiplier).toBe(1.5);
    expect(new Date(packed.endsAt).getTime() - new Date(packed.startsAt).getTime()).toBe(
      180 * 60_000,
    );
    expect(wallet.released).toEqual([]);

    config.set('dating.spotlight_minutes', 'global', 30);
    config.set('dating.spotlight_multiplier', 'global', 2);
    const second = await service.use(actor, now);
    // The pack wins over the region, and queues behind the running window.
    expect(second.multiplier).toBe(1.5);
    expect(second.startsAt).toBe(packed.endsAt);

    wallet.boost = null;
    const regional = await service.use(actor, now);
    expect(regional.multiplier).toBe(2);
    // The window records a pack's multiplier so ranking applies it; a regional
    // window stores none and ranks at the viewer's region's.
    expect(consumables.multipliers).toEqual([1.5, 1.5, null]);
  });

  it('opens a window now, and queues a second behind the running one', async () => {
    config.set('dating.spotlight_minutes', 'region:DE', 30);
    config.set('dating.spotlight_multiplier', 'global', 2);
    const first = await service.use(actor, now);
    expect(first).toMatchObject({
      startsAt: '2026-09-18T12:00:00.000Z',
      endsAt: '2026-09-18T12:30:00.000Z',
      multiplier: 2,
      spent: { kind: 'spotlight', from: 'purchase' },
    });
    const second = await service.use(actor, new Date('2026-09-18T12:10:00.000Z'));
    expect(second).toMatchObject({
      startsAt: '2026-09-18T12:30:00.000Z',
      endsAt: '2026-09-18T13:00:00.000Z',
    });
    expect(await service.status(actor, new Date('2026-09-18T12:40:00.000Z'))).toEqual({
      active: true,
      startsAt: '2026-09-18T12:30:00.000Z',
      endsAt: '2026-09-18T13:00:00.000Z',
      configured: true,
    });
  });

  it('hands the credit back when the window cannot be written, and refuses a viewer out of Date Mode', async () => {
    config.set('dating.spotlight_minutes', 'global', 30);
    config.set('dating.spotlight_multiplier', 'global', 2);
    consumables.failSpotlightWrite = true;
    await expect(service.use(actor, now)).rejects.toThrow('postgres is down');
    expect(wallet.released).toHaveLength(1);
    profiles.viewer = null;
    await expect(service.use(actor, now)).rejects.toMatchObject({ reason: 'mode' });
  });
});

describe('Discover', () => {
  let hiddenNow: string[] = [];
  let service: DiscoverService;
  let swipes: FakeSwipeStore;
  let social: FakeSocialGraph;
  let flagsOn: boolean;
  const drawn: { weights: DatingWeights; seed: string; count: number }[] = [];

  beforeEach(() => {
    drawn.length = 0;
    flagsOn = true;
    hiddenNow = [];
    swipes = new FakeSwipeStore();
    social = new FakeSocialGraph();
    for (const id of [ALICE, BOB, CARA])
      profiles.candidates.set(id, candidateFacts({ userId: id }));
    config.set('locale.default_timezone', 'region:DE', 'Europe/Berlin');
    const engine = {
      recommend: async (
        _actor: unknown,
        request: { weights: DatingWeights; seed: string; count: number },
      ) => {
        drawn.push(request);
        return {
          items: [ALICE, BOB, CARA, 'ffffffff-0000-4000-8000-000000000009']
            .slice(0, request.count)
            .map((userId) => ({ userId, distanceKm: 2, relaxed: false })),
          reason: null,
        };
      },
      // P71: who Snooze/Incognito hide from this viewer, read on every page.
      hiddenFrom: async () => new Set(hiddenNow),
    };
    service = new DiscoverService(
      consumables as never,
      engine as never,
      swipes as never,
      config as never,
      { isOn: async () => flagsOn } as never,
      profiles,
      social,
    );
  });

  it('draws the day’s set once with the compatibility weights and keeps it all day', async () => {
    // 10:00 in Berlin on the 18th: the Discover day is the 18th.
    const morning = await service.page(actor, new Date('2026-09-18T08:00:00.000Z'));
    const evening = await service.page(actor, new Date('2026-09-18T20:00:00.000Z'));
    expect(DatingDiscoverPageSchema.parse(morning)).toMatchObject({
      day: '2026-09-18',
      refreshesAt: '2026-09-19T07:00:00.000Z',
      reason: null,
    });
    expect(evening.items).toEqual(morning.items);
    expect(drawn).toHaveLength(1);
    expect(drawn[0]).toMatchObject({
      seed: `discover:2026-09-18:${VIEWER}`,
      count: 4,
      weights: {
        priority: 0,
        likedYou: 0,
        proximity: 0,
        recency: 0,
        sharedInterests: 0,
        verified: 0,
      },
    });
    expect(consumables.sets.get(`${VIEWER}:2026-09-18`)?.country).toBe('DE');
  });

  it('keeps yesterday’s set until 09:00 local, then draws the next', async () => {
    await service.page(actor, new Date('2026-09-18T08:00:00.000Z'));
    const beforeNine = await service.page(actor, new Date('2026-09-19T06:59:00.000Z'));
    expect(beforeNine.day).toBe('2026-09-18');
    const afterNine = await service.page(actor, new Date('2026-09-19T07:00:00.000Z'));
    expect(afterNine.day).toBe('2026-09-19');
    expect(drawn).toHaveLength(2);
  });

  it('drops a person who snoozed after the day’s set was drawn, on every read (P71)', async () => {
    const at = new Date('2026-09-18T08:00:00.000Z');
    const before = await service.page(actor, at);
    expect(before.items.map((item) => item.userId)).toContain(BOB);
    hiddenNow = [BOB];
    const after = await service.page(actor, at);
    expect(after.items.map((item) => item.userId)).not.toContain(BOB);
    expect(drawn).toHaveLength(1);
  });

  it('keeps an acted-on person with open: false and drops a blocked or vanished one', async () => {
    await service.page(actor, new Date('2026-09-18T08:00:00.000Z'));
    swipes.seed({
      actorId: VIEWER,
      targetId: ALICE,
      action: 'pass',
      createdAt: new Date(),
      undoneAt: null,
    });
    social.blocked = [BOB];
    const page = await service.page(actor, new Date('2026-09-18T09:00:00.000Z'));
    expect(page.items).toEqual([
      { userId: ALICE, distanceKm: 2, open: false },
      { userId: CARA, distanceKm: 2, open: true },
    ]);
  });

  it('is off behind its flag', async () => {
    flagsOn = false;
    await expect(service.page(actor)).rejects.toMatchObject({ details: { reason: 'flag' } });
  });
});
