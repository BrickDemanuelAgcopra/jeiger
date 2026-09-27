/**
 * `SubscriptionStore` (P26; P78 store rows; TASK-092b lifetime rows; TASK-092c
 * price tests; TASK-092f seats) over the recording stand-in.
 *
 * The partial unique indexes and CHECKs run against PostgreSQL in the
 * integration suites. Here: the key each lookup asks by, the advisory lock
 * taken before a store or lifetime row is looked for, the fixed shape of a
 * store row and a perpetual row, and the mapping to the contract.
 */

import { describe, expect, it } from 'vitest';

import type { BillingSubscriptionRow } from '../../../../src/modules/commerce/entities/billing.entity.js';
import {
  LIVE_SUBSCRIPTION_STATUSES,
  SubscriptionStore,
  toBillingSubscription,
} from '../../../../src/modules/commerce/subscriptions/subscription.store.js';
import { recorder } from './store-fakes.js';

const USER = 'aaaaaaaa-7777-4777-8777-777777777701';
const PLAN = 'bbbbbbbb-7777-4777-8777-777777777702';
const AT = new Date('2026-09-20T10:00:00.000Z');

function subscriptions() {
  const { rec, db } = recorder();
  return { rec, store: new SubscriptionStore(db, db), db };
}

/** The `_value` of a TypeORM `FindOperator`, which is how `In([...])` carries its list. */
const valueOf = (operator: unknown): unknown => (operator as { value: unknown }).value;

describe('SubscriptionStore lookups', () => {
  it('asks by the key each lookup names', async () => {
    const { rec, store } = subscriptions();

    await store.findById('s1');
    await store.findOwned('s1', USER);
    await store.findByStripeId('sub_1');
    await store.findByStoreId('apple', '1000');
    await store.findByPurchase('t1');
    await store.listFor(USER);
    await store.findLive(USER, PLAN);

    expect(rec.ops('findOne').map((args) => args[0])).toEqual([
      { where: { id: 's1' } },
      { where: { id: 's1', userId: USER } },
      { where: { stripeSubscriptionId: 'sub_1' } },
      { where: { store: 'apple', storeOriginalId: '1000' } },
      { where: { purchaseTransactionId: 't1' } },
      expect.anything(),
    ]);
    const live = rec.ops('findOne')[5]?.[0] as { where: { status: unknown } };
    expect(valueOf(live.where.status)).toEqual([...LIVE_SUBSCRIPTION_STATUSES]);
    expect(rec.ops('find')[0]?.[0]).toEqual({
      where: { userId: USER },
      order: { createdAt: 'DESC' },
    });
  });

  it('reads the dunning queue, its count and the live set', async () => {
    const { rec, store } = subscriptions();
    rec.answer('count', 3);

    await store.dueForRetry(AT, 25);
    expect(await store.countDueForRetry()).toBe(3);
    await store.listLive();

    const [due, live] = rec.ops('find').map((args) => args[0]) as {
      where: Record<string, unknown>;
      take?: number;
    }[];
    expect(due?.take).toBe(25);
    expect(valueOf(due?.where['nextRetryAt'])).toBe(AT);
    expect(valueOf(live?.where['status'])).toEqual(['trialing', 'active', 'grace']);
  });

  it('lists an account’s live Stripe rows through the data source or a manager', async () => {
    const { rec, store, db } = subscriptions();

    await store.listLiveAtStripe(USER);
    await store.listLiveAtStripe(USER, db);

    expect(rec.ops('find')).toHaveLength(2);
    expect(rec.ops('find')[0]?.[0]).toMatchObject({
      where: { userId: USER, perpetual: false },
      order: { createdAt: 'ASC' },
    });
  });
});

describe('SubscriptionStore writes', () => {
  it('creates a row with no dunning attempts, through the default manager or the caller’s', async () => {
    const { store, db } = subscriptions();
    const input = {
      userId: USER,
      planId: PLAN,
      status: 'active' as const,
      stripeSubscriptionId: 'sub_1',
      stripeCustomerId: 'cus_1',
      currentPeriodStart: AT,
      currentPeriodEnd: null,
      trialEndsAt: null,
      couponId: null,
      currency: 'USD' as const,
      region: 'US',
    };

    expect(await store.create(input)).toEqual({ ...input, dunningAttempt: 0 });
    expect(await store.create(input, db)).toMatchObject({ dunningAttempt: 0 });
  });

  it('patches only the given columns', async () => {
    const { rec, store, db } = subscriptions();

    await store.patch('s1', { status: 'grace' });
    await store.patch('s1', { quantity: 3 }, db);

    expect(rec.ops('update')).toEqual([
      [{ id: 's1' }, { status: 'grace' }],
      [{ id: 's1' }, { quantity: 3 }],
    ]);
  });

  it('writes a store row with no Stripe ids, cancelling at period end when it will not renew', async () => {
    const { store, db } = subscriptions();

    const row = await store.createStore(db, {
      userId: USER,
      planId: PLAN,
      status: 'active',
      store: 'google',
      storeOriginalId: 'tok',
      storeProductId: 'premium',
      storeEnvironment: 'production',
      storeStateAt: AT,
      autoRenew: false,
      currentPeriodStart: null,
      currentPeriodEnd: null,
      trialEndsAt: null,
      graceEndsAt: null,
      currency: 'GBP',
      region: null,
    });

    expect(row).toMatchObject({
      stripeSubscriptionId: null,
      stripeCustomerId: null,
      cancelAtPeriodEnd: true,
      couponId: null,
      dunningAttempt: 0,
    });
  });

  it('locks a store row by the store’s id before reading it', async () => {
    const { rec, store, db } = subscriptions();

    await store.lockStore(db, 'apple', '1000');

    expect(rec.paramsOf(/pg_advisory_xact_lock/u)).toEqual(['store-subscription:apple:1000']);
    expect(rec.ops('findOne')[0]?.[0]).toEqual({
      where: { store: 'apple', storeOriginalId: '1000' },
      lock: { mode: 'pessimistic_write' },
    });
  });

  it('erases an account’s rows and counts them, zero when the driver says nothing', async () => {
    const { rec, store, db } = subscriptions();
    rec.answer('delete', { affected: 2 }, {});

    expect(await store.eraseFor(USER)).toBe(2);
    expect(await store.eraseFor(USER, db)).toBe(0);
  });
});

describe('SubscriptionStore — lifetime rows', () => {
  it('locks by account and plan, and looks for a live row only when nothing was bought', async () => {
    const { rec, store, db } = subscriptions();
    rec.answer('findOne', null, { id: 'live' });

    expect(await store.lockPurchase(db, USER, PLAN, 't1')).toEqual({
      bought: null,
      live: { id: 'live' },
    });
    expect(rec.paramsOf(/pg_advisory_xact_lock/u)).toEqual([`lifetime-purchase:${USER}:${PLAN}`]);

    rec.answer('findOne', { id: 'bought' });
    expect(await store.lockPurchase(db, USER, PLAN, 't1')).toEqual({
      bought: { id: 'bought' },
      live: null,
    });
    expect(rec.ops('findOne')).toHaveLength(3);
  });

  it('writes a web perpetual row with the Stripe customer and no store', async () => {
    const { store, db } = subscriptions();

    const row = await store.createPerpetual(db, {
      userId: USER,
      planId: PLAN,
      purchaseTransactionId: 't1',
      purchasedAt: AT,
      currency: 'USD',
      region: 'US',
      stripeCustomerId: 'cus_1',
    });

    expect(row).toMatchObject({
      status: 'active',
      perpetual: true,
      currentPeriodStart: AT,
      currentPeriodEnd: null,
      autoRenew: false,
      stripeCustomerId: 'cus_1',
      priceRowId: null,
      priceTestId: null,
      priceVariant: null,
      store: 'web',
      storeOriginalId: null,
      storeProductId: null,
      storeEnvironment: null,
      storeStateAt: null,
    });
  });

  it('writes a store perpetual row with the store’s ids and no Stripe customer', async () => {
    const { store, db } = subscriptions();

    const row = await store.createPerpetual(db, {
      userId: USER,
      planId: PLAN,
      purchaseTransactionId: 't1',
      purchasedAt: AT,
      currency: 'GBP',
      region: null,
      stripeCustomerId: 'cus_ignored',
      priceRowId: 'row',
      priceTestId: 'test',
      priceVariant: 'b',
      store: {
        store: 'apple',
        originalId: '1000',
        productId: 'lifetime',
        environment: 'sandbox',
        stateAt: AT,
      },
    });

    expect(row).toMatchObject({
      stripeCustomerId: null,
      priceRowId: 'row',
      priceTestId: 'test',
      priceVariant: 'b',
      store: 'apple',
      storeOriginalId: '1000',
      storeProductId: 'lifetime',
      storeEnvironment: 'sandbox',
      storeStateAt: AT,
    });
  });
});

describe('SubscriptionStore aggregates', () => {
  it('reads a price test’s results per variant', async () => {
    const { rec, store } = subscriptions();
    rec.on(/GROUP BY price_variant/u, [{ variant: 'a', subscriptions: 4, active: 3 }]);

    expect(await store.priceTestResults('test-1')).toEqual([
      { variant: 'a', subscriptions: 4, active: 3 },
    ]);
    expect(rec.paramsOf(/GROUP BY price_variant/u)).toEqual(['test-1']);
  });

  it('pages the accounts live at Stripe by keyset', async () => {
    const { rec, store } = subscriptions();
    rec.on(/SELECT DISTINCT user_id/u, [{ user_id: USER }]);

    expect(await store.accountsLiveAtStripe(null, 100)).toEqual([USER]);
    expect(rec.paramsOf(/SELECT DISTINCT user_id/u)).toEqual([
      [...LIVE_SUBSCRIPTION_STATUSES],
      null,
      100,
    ]);
  });
});

describe('toBillingSubscription', () => {
  const base = {
    id: 's1',
    userId: USER,
    planId: PLAN,
    status: 'active',
    stripeSubscriptionId: null,
    stripeCustomerId: null,
    currentPeriodStart: null,
    currentPeriodEnd: null,
    trialEndsAt: null,
    graceEndsAt: null,
    cancelAtPeriodEnd: false,
    cancelReason: null,
    cancelComment: null,
    cancelledAt: null,
    snoozedUntil: null,
    couponId: null,
    dunningAttempt: 0,
    nextRetryAt: null,
    currency: 'USD',
    store: 'web',
    storeProductId: null,
    autoRenew: true,
    perpetual: false,
    purchaseTransactionId: null,
    quantity: 1,
    freeGrant: null,
    createdAt: AT,
    updatedAt: AT,
  };

  it('writes every missing instant as null', () => {
    expect(toBillingSubscription(base as unknown as BillingSubscriptionRow)).toMatchObject({
      currentPeriodStart: null,
      currentPeriodEnd: null,
      trialEndsAt: null,
      graceEndsAt: null,
      cancelledAt: null,
      snoozedUntil: null,
      nextRetryAt: null,
      createdAt: AT.toISOString(),
    });
  });

  it('writes every present instant as ISO', () => {
    const iso = AT.toISOString();
    expect(
      toBillingSubscription({
        ...base,
        currentPeriodStart: AT,
        currentPeriodEnd: AT,
        trialEndsAt: AT,
        graceEndsAt: AT,
        cancelledAt: AT,
        snoozedUntil: AT,
        nextRetryAt: AT,
      } as unknown as BillingSubscriptionRow),
    ).toMatchObject({
      currentPeriodStart: iso,
      currentPeriodEnd: iso,
      trialEndsAt: iso,
      graceEndsAt: iso,
      cancelledAt: iso,
      snoozedUntil: iso,
      nextRetryAt: iso,
    });
  });
});
