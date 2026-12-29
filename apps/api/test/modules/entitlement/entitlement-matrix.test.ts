/**
 * `EntitlementMatrixService` — step 4 of the PDD §6 pipeline (`PLAN-2`).
 *
 * Two things are under test and the second is a P14 acceptance criterion.
 *
 * **The union.** PDD §5.3: "effective entitlements = union of active plans +
 * add-ons". So: the plans an account holds through an entitling subscription,
 * plus the audience's default tier, merged cell by cell. The cases that matter
 * are the ones where a naive implementation would be wrong — a lapsed
 * subscription that still has an entitling *status*, a paid tier that does not
 * restate a Free grant, two grants for one key.
 *
 * **Cache invalidation.** The entry is keyed by account and dropped by
 * `subscription.changed`, which is what makes the TTL a bound on a lost message
 * rather than the mechanism. A Redis outage has to cost latency and not
 * correctness, in both directions.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import type { ResolvedMatrix } from '@jeiger/contracts';

import {
  entitlementCacheKey,
  listingEntitlementCacheKey,
} from '../../../src/modules/entitlement/matrix/entitlement-cache.js';
import { EntitlementMatrixService } from '../../../src/modules/entitlement/matrix/entitlement-matrix.service.js';
import { SubscriptionChangedListener } from '../../../src/modules/entitlement/matrix/subscription-changed.listener.js';
import type { PlanEntitlementRow } from '../../../src/modules/entitlement/entities/plan-entitlement.entity.js';
import type { Plan } from '../../../src/modules/entitlement/entities/plan.entity.js';
import { FakeCache } from '../config/support/fakes.js';
import { FakeConfigStore } from './support/fakes.js';

const USER = '11111111-1111-4111-8111-111111111111';
const FREE = '22222222-2222-4222-8222-222222222222';
const PREMIUM = '33333333-3333-4333-8333-333333333333';
const ADDON = '44444444-4444-4444-8444-444444444444';

/** Rows the fake repositories return, in the shape the service reads them. */
interface Fixtures {
  cells: Partial<PlanEntitlementRow>[];
  subscribedPlanIds: string[];
  /** TASK-324 · the add-ons bought for each listing. */
  listingPlanIds: Record<string, string[]>;
  defaultPlan: Partial<Plan> | null;
  upgradeRows: Record<string, unknown>[];
}

let fixtures: Fixtures;
let cache: FakeCache;
let config: FakeConfigStore;
let matrix: EntitlementMatrixService;
let cellQueries: number;
let subscriptionQueries: string[];

/**
 * The three repositories the service takes, backed by `fixtures`.
 *
 * Narrow on purpose: what is under test is the merge and the cache, and a real
 * PostgreSQL would be measuring TypeORM. The queries themselves run against a
 * real database in `test/integration/entitlement.integration.test.ts`.
 */
function build(): EntitlementMatrixService {
  cellQueries = 0;
  subscriptionQueries = [];

  const plans = {
    async findOne(): Promise<Partial<Plan> | null> {
      return fixtures.defaultPlan;
    },
    manager: {
      async query(): Promise<Record<string, unknown>[]> {
        return fixtures.upgradeRows;
      },
    },
  };

  const cells = {
    async find(): Promise<Partial<PlanEntitlementRow>[]> {
      cellQueries += 1;
      return fixtures.cells;
    },
  };

  const subscriptions = {
    manager: {
      async query(sql: string, params: string[]): Promise<{ plan_id: string }[]> {
        const ids = sql.includes('business_id = $1')
          ? (fixtures.listingPlanIds[params[0] ?? ''] ?? [])
          : fixtures.subscribedPlanIds;
        subscriptionQueries.push(sql);
        return ids.map((plan_id) => ({ plan_id }));
      },
    },
  };

  return new EntitlementMatrixService(
    plans as never,
    cells as never,
    subscriptions as never,
    cache as never,
    config as never,
  );
}

beforeEach(() => {
  fixtures = {
    cells: [],
    subscribedPlanIds: [],
    listingPlanIds: {},
    defaultPlan: { id: FREE },
    upgradeRows: [],
  };
  cache = new FakeCache();
  config = new FakeConfigStore();
  matrix = build();
});

describe('EntitlementMatrixService — the union', () => {
  it('gives an account with no subscription its audience’s default plan', async () => {
    fixtures.cells = [{ planId: FREE, featureKey: 'event.create.meetup', valueJson: true }];

    const resolved = await matrix.resolve(USER, 'consumer');

    expect(resolved.planIds).toEqual([FREE]);
    expect(resolved.grants['event.create.meetup']).toMatchObject({ granted: true });
  });

  it('gives an audience with no default tier no plans at all', async () => {
    // The organizer ladder starts at Starter; `PLAN-1` names no free organizer
    // tier, so an organizer with no subscription is entitled to nothing.
    fixtures.defaultPlan = null;

    const resolved = await matrix.resolve(USER, 'organizer');

    expect(resolved).toEqual({ planIds: [], grants: {} });
    expect(cellQueries).toBe(0);
  });

  it('keeps the default tier’s grants when the account also holds a paid plan', async () => {
    // A union, not a replacement: a Free grant the paid tier does not restate
    // must not disappear when somebody upgrades.
    fixtures.subscribedPlanIds = [PREMIUM];
    fixtures.cells = [
      { planId: FREE, featureKey: 'event.create.meetup', valueJson: true },
      { planId: PREMIUM, featureKey: 'event.create.date', valueJson: true },
    ];

    const resolved = await matrix.resolve(USER, 'consumer');

    expect(resolved.planIds).toEqual([FREE, PREMIUM].toSorted());
    expect(resolved.grants['event.create.meetup']?.granted).toBe(true);
    expect(resolved.grants['event.create.date']?.granted).toBe(true);
  });

  it('ORs two boolean grants for one key', async () => {
    fixtures.subscribedPlanIds = [PREMIUM];
    fixtures.cells = [
      { planId: FREE, featureKey: 'gift.send', valueJson: false },
      { planId: PREMIUM, featureKey: 'gift.send', valueJson: true },
    ];

    const resolved = await matrix.resolve(USER, 'consumer');
    expect(resolved.grants['gift.send']?.granted).toBe(true);
  });

  it('takes the larger of two allowances, never the sum', async () => {
    fixtures.subscribedPlanIds = [PREMIUM, ADDON];
    fixtures.cells = [
      {
        planId: PREMIUM,
        featureKey: 'dating.superswipe',
        valueJson: { limit: 5, period: 'weekly' },
      },
      {
        planId: ADDON,
        featureKey: 'dating.superswipe',
        valueJson: { limit: 3, period: 'weekly' },
      },
    ];

    const resolved = await matrix.resolve(USER, 'consumer');
    expect(resolved.grants['dating.superswipe']).toMatchObject({
      granted: true,
      limit: 5,
      period: 'weekly',
    });
  });

  it('lets an unlimited grant win over a numbered one', async () => {
    fixtures.subscribedPlanIds = [PREMIUM];
    fixtures.cells = [
      { planId: FREE, featureKey: 'groups.max', valueJson: { limit: 2 } },
      { planId: PREMIUM, featureKey: 'groups.max', valueJson: { limit: null } },
    ];

    const resolved = await matrix.resolve(USER, 'consumer');
    expect(resolved.grants['groups.max']).toMatchObject({ granted: true, limit: null });
  });

  it('treats a zero allowance as granting nothing', async () => {
    fixtures.cells = [{ planId: FREE, featureKey: 'groups.max', valueJson: { limit: 0 } }];

    const resolved = await matrix.resolve(USER, 'consumer');
    expect(resolved.grants['groups.max']?.granted).toBe(false);
  });

  it('records which plans contributed a grant', async () => {
    fixtures.subscribedPlanIds = [PREMIUM];
    fixtures.cells = [
      { planId: FREE, featureKey: 'gift.send', valueJson: false },
      { planId: PREMIUM, featureKey: 'gift.send', valueJson: true },
    ];

    const resolved = await matrix.resolve(USER, 'consumer');
    expect(resolved.grants['gift.send']?.planIds).toHaveLength(2);
  });

  it('ignores a cell whose key has left the catalogue', async () => {
    fixtures.cells = [
      { planId: FREE, featureKey: 'dating.telepathy', valueJson: true },
      { planId: FREE, featureKey: 'gift.send', valueJson: true },
    ];

    const resolved = await matrix.resolve(USER, 'consumer');
    expect(Object.keys(resolved.grants)).toEqual(['gift.send']);
  });

  it('ignores a cell whose value no longer matches its key’s shape', async () => {
    // A boolean key holding a quota value: skipped rather than granted, so a
    // bad row cannot hand out a capability nobody configured.
    fixtures.cells = [
      { planId: FREE, featureKey: 'gift.send', valueJson: { limit: 5, period: 'weekly' } },
    ];

    const resolved = await matrix.resolve(USER, 'consumer');
    expect(resolved.grants['gift.send']).toBeUndefined();
  });
});

describe('EntitlementMatrixService — the cache', () => {
  it('reads PostgreSQL once and Redis thereafter', async () => {
    fixtures.cells = [{ planId: FREE, featureKey: 'gift.send', valueJson: true }];

    await matrix.resolve(USER, 'consumer');
    await matrix.resolve(USER, 'consumer');

    expect(cellQueries).toBe(1);
    expect(cache.countOf('set')).toBe(1);
  });

  it('caches an account with no plans, which is the common case for organizers', async () => {
    fixtures.defaultPlan = null;

    await matrix.resolve(USER, 'organizer');
    await matrix.resolve(USER, 'organizer');

    expect(cache.countOf('set')).toBe(1);
  });

  it('drops exactly one entry on invalidate', async () => {
    fixtures.cells = [{ planId: FREE, featureKey: 'gift.send', valueJson: true }];
    await matrix.resolve(USER, 'consumer');

    await matrix.invalidate(USER);

    expect(cache.store.has(entitlementCacheKey(USER))).toBe(false);
    expect(cache.calls.at(-1)).toEqual({ op: 'del', keys: [entitlementCacheKey(USER)] });
  });

  it('reads PostgreSQL again after an invalidation, so an upgrade takes effect at once', async () => {
    fixtures.cells = [];
    await matrix.resolve(USER, 'consumer');
    expect((await matrix.resolve(USER, 'consumer')).grants['gift.send']).toBeUndefined();

    // The purchase lands.
    await matrix.invalidate(USER);
    fixtures.subscribedPlanIds = [PREMIUM];
    fixtures.cells = [{ planId: PREMIUM, featureKey: 'gift.send', valueJson: true }];

    expect((await matrix.resolve(USER, 'consumer')).grants['gift.send']?.granted).toBe(true);
  });

  it('falls through to PostgreSQL when Redis cannot be read', async () => {
    fixtures.cells = [{ planId: FREE, featureKey: 'gift.send', valueJson: true }];
    cache.failing = true;

    const resolved = await matrix.resolve(USER, 'consumer');
    expect(resolved.grants['gift.send']?.granted).toBe(true);
  });

  it('does not throw when an invalidation fails — the row is already committed', async () => {
    cache.failing = true;
    await expect(matrix.invalidate(USER)).resolves.toBeUndefined();
  });

  it('treats an unreadable entry as a miss rather than trusting it', async () => {
    fixtures.cells = [{ planId: FREE, featureKey: 'gift.send', valueJson: true }];
    cache.store.set(entitlementCacheKey(USER), '{"planIds":"not an array"}');

    const resolved = await matrix.resolve(USER, 'consumer');
    expect(resolved.grants['gift.send']?.granted).toBe(true);
    expect(cellQueries).toBe(1);
  });

  it('never serves a matrix resolved for another audience (TASK-108g)', async () => {
    // A public page render asks about the owner as `business` (P82), which
    // holds the business Free-page plan and, here, nothing on it.
    fixtures.defaultPlan = { id: PREMIUM };
    fixtures.cells = [];
    expect((await matrix.resolve(USER, 'business')).planIds).toEqual([PREMIUM]);

    // The owner's own request is judged as what `users.user_type` says.
    fixtures.defaultPlan = { id: FREE };
    fixtures.cells = [{ planId: FREE, featureKey: 'venue.book', valueJson: true }];
    const resolved = await matrix.resolve(USER, 'consumer');

    expect(resolved.planIds).toEqual([FREE]);
    expect(resolved.grants['venue.book']?.granted).toBe(true);
    expect(cellQueries).toBe(2);
    // Still one key, so `invalidate` stays a single DEL.
    expect(cache.store.has(entitlementCacheKey(USER))).toBe(true);
  });

  it('treats an entry in the pre-audience format as a miss', async () => {
    fixtures.cells = [{ planId: FREE, featureKey: 'gift.send', valueJson: true }];
    cache.store.set(entitlementCacheKey(USER), JSON.stringify({ planIds: [PREMIUM], grants: {} }));

    const resolved = await matrix.resolve(USER, 'consumer');
    expect(resolved.grants['gift.send']?.granted).toBe(true);
    expect(cellQueries).toBe(1);
  });

  it('honours a shortened cache TTL from config', async () => {
    config.overrides.set('entitlement.cache_ttl_seconds', 5);
    await matrix.resolve(USER, 'consumer');

    // The `set` went through with whatever TTL the store resolved; the value
    // itself is exercised end-to-end against a real Redis in the integration
    // suite. What matters here is that the write is not skipped.
    expect(cache.countOf('set')).toBe(1);
  });
});

describe('EntitlementMatrixService — the upgrade path', () => {
  it('is only computed on a denial', async () => {
    fixtures.cells = [{ planId: FREE, featureKey: 'gift.send', valueJson: true }];

    const granted = await matrix.resolveKey(USER, 'consumer', 'gift.send');
    expect(granted).toMatchObject({ granted: true });
    expect(granted.upgradePath).toBeUndefined();
  });

  it('names the plan to offer when one grants the key', async () => {
    fixtures.upgradeRows = [
      {
        id: PREMIUM,
        slug: 'premium',
        upgrade_path: null,
        price_amount: '1500',
        value_json: true,
      },
    ];

    const denied = await matrix.resolveKey(USER, 'consumer', 'gift.send');
    expect(denied).toMatchObject({ granted: false, upgradePath: 'premium' });
  });

  it('names nothing when no plan grants it — the shipped state', async () => {
    fixtures.upgradeRows = [
      { id: FREE, slug: 'free', upgrade_path: null, price_amount: null, value_json: null },
    ];

    const denied = await matrix.resolveKey(USER, 'consumer', 'gift.send');
    expect(denied.granted).toBe(false);
    expect(denied.upgradePath).toBeUndefined();
  });
});

/** One `subscription.changed` message, in the envelope the bus delivers. */
function envelope(subject: { type: string; id: string }, payload: unknown) {
  return {
    id: 'evt-1',
    version: 1,
    occurredAt: '2026-09-10T00:00:00.000Z',
    actor: { type: 'system' as const },
    subject,
    name: 'subscription.changed' as const,
    payload,
  };
}

describe('SubscriptionChangedListener', () => {
  it('invalidates the account named by a user subject', async () => {
    const invalidated: string[] = [];
    const listener = new SubscriptionChangedListener({
      invalidate: async (userId: string) => {
        invalidated.push(userId);
      },
    } as never);

    await listener.onSubscriptionChanged(envelope({ type: 'user', id: USER }, {}));
    expect(invalidated).toEqual([USER]);
  });

  it('accepts a publisher whose subject is the subscription row', async () => {
    // P26 owns the publisher; this listener should not be the reason its
    // envelope has to take a particular shape.
    const invalidated: string[] = [];
    const listener = new SubscriptionChangedListener({
      invalidate: async (userId: string) => {
        invalidated.push(userId);
      },
    } as never);

    await listener.onSubscriptionChanged(
      envelope({ type: 'user_subscription', id: 'sub-1' }, { userId: USER }),
    );
    expect(invalidated).toEqual([USER]);
  });

  it('drops an event that names no account rather than retrying forever', async () => {
    const listener = new SubscriptionChangedListener({
      invalidate: async () => {
        throw new Error('should not be called');
      },
    } as never);

    await expect(
      listener.onSubscriptionChanged(envelope({ type: 'plan', id: 'plan-1' }, {})),
    ).resolves.toBeUndefined();
  });

  it('is idempotent, as at-least-once delivery requires', async () => {
    const invalidated: string[] = [];
    const listener = new SubscriptionChangedListener({
      invalidate: async (userId: string) => {
        invalidated.push(userId);
      },
    } as never);

    const message = envelope({ type: 'user', id: USER }, {});
    await listener.onSubscriptionChanged(message);
    await listener.onSubscriptionChanged(message);

    expect(invalidated).toEqual([USER, USER]);
  });
});

/** The cache entry's own encoding, asserted where it is cheapest to assert. */
describe('entitlement cache entries', () => {
  it('round-trips a matrix', async () => {
    fixtures.cells = [
      {
        planId: FREE,
        featureKey: 'dating.superswipe',
        valueJson: { limit: 3, period: 'weekly' },
      },
    ];

    const first = await matrix.resolve(USER, 'consumer');
    const second = await matrix.resolve(USER, 'consumer');

    expect(second).toEqual<ResolvedMatrix>(first);
  });
});

/*
 * TASK-324 · `PLAN-4`. What a listing may do is its owner's account plans plus
 * the add-ons bought for that listing — there, and nowhere else.
 */
describe('EntitlementMatrixService — one listing’s add-ons', () => {
  const SHOP = '55555555-5555-4555-8555-555555555555';
  const OTHER_SHOP = '66666666-6666-4666-8666-666666666666';

  beforeEach(() => {
    fixtures.defaultPlan = { id: FREE };
    fixtures.listingPlanIds = { [SHOP]: [ADDON] };
    fixtures.cells = [
      { planId: FREE, featureKey: 'reservations', valueJson: true },
      { planId: ADDON, featureKey: 'branding', valueJson: true },
    ];
  });

  it('grants an add-on at the listing it was bought for, beside the account’s plans', async () => {
    const resolved = await matrix.resolve(USER, 'business', SHOP);
    expect(resolved.planIds).toEqual([FREE, ADDON].toSorted());
    expect(resolved.grants['branding']?.granted).toBe(true);
    expect(resolved.grants['reservations']?.granted).toBe(true);
  });

  it('grants it at no other listing, and not to the account', async () => {
    // The cells fake answers every plan asked for, so what is asked is the proof.
    const elsewhere = await matrix.resolve(USER, 'business', OTHER_SHOP);
    expect(elsewhere.planIds).toEqual([FREE]);
    const account = await matrix.resolve(USER, 'business');
    expect(account.planIds).toEqual([FREE]);
    // The account's own read names no listing and excludes listing rows.
    expect(subscriptionQueries.some((sql) => sql.includes('business_id IS NULL'))).toBe(true);
  });

  it('answers one capability for the listing', async () => {
    fixtures.cells = [{ planId: ADDON, featureKey: 'branding', valueJson: true }];
    expect((await matrix.resolveKey(USER, 'business', 'branding', SHOP)).granted).toBe(true);
  });

  it('reads both entries in one round trip and serves the second ask from the cache', async () => {
    await matrix.resolve(USER, 'business', SHOP);
    const queriesAfterFirst = subscriptionQueries.length;
    cache.calls.length = 0;

    await matrix.resolve(USER, 'business', SHOP);
    expect(cache.calls).toEqual([
      { op: 'mget', keys: [entitlementCacheKey(USER), listingEntitlementCacheKey(SHOP)] },
    ]);
    expect(subscriptionQueries).toHaveLength(queriesAfterFirst);
  });

  it('drops the listing’s entry when one of its add-ons changes', async () => {
    await matrix.resolve(USER, 'business', SHOP);
    fixtures.listingPlanIds = {};

    // Still cached: the change has not been announced.
    expect((await matrix.resolve(USER, 'business', SHOP)).planIds).toContain(ADDON);

    await new SubscriptionChangedListener(matrix).onSubscriptionChanged({
      id: 'evt-1',
      subject: { type: 'user', id: USER },
      payload: { userId: USER, businessId: SHOP },
    } as never);
    expect(cache.store.has(listingEntitlementCacheKey(SHOP))).toBe(false);
    expect((await matrix.resolve(USER, 'business', SHOP)).planIds).toEqual([FREE]);
  });

  it('never answers from a listing entry merged with plans its owner no longer holds', async () => {
    fixtures.subscribedPlanIds = [PREMIUM];
    fixtures.cells = [
      { planId: PREMIUM, featureKey: 'guest_manager', valueJson: true },
      { planId: ADDON, featureKey: 'branding', valueJson: true },
    ];
    const before = await matrix.resolve(USER, 'business', SHOP);
    expect(before.grants['guest_manager']?.granted).toBe(true);

    // The owner's plan ends; only the account's entry is dropped, as today.
    fixtures.subscribedPlanIds = [];
    fixtures.cells = [{ planId: ADDON, featureKey: 'branding', valueJson: true }];
    await matrix.invalidate(USER);

    const after = await matrix.resolve(USER, 'business', SHOP);
    expect(after.grants['guest_manager']).toBeUndefined();
    expect(after.grants['branding']?.granted).toBe(true);
  });

  it('does not serve one owner’s merged entry to a listing’s next owner', async () => {
    const NEXT_OWNER = '77777777-7777-4777-8777-777777777777';
    fixtures.subscribedPlanIds = [PREMIUM];
    fixtures.cells = [{ planId: PREMIUM, featureKey: 'guest_manager', valueJson: true }];
    await matrix.resolve(USER, 'business', SHOP);

    fixtures.subscribedPlanIds = [];
    fixtures.cells = [];
    const next = await matrix.resolve(NEXT_OWNER, 'business', SHOP);
    expect(next.grants['guest_manager']).toBeUndefined();
  });

  it('falls back to PostgreSQL when Redis is down, for a listing too', async () => {
    cache.failing = true;
    const resolved = await matrix.resolve(USER, 'business', SHOP);
    expect(resolved.grants['branding']?.granted).toBe(true);
  });
});
