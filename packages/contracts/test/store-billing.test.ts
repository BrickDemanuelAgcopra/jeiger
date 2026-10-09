/**
 * Store billing (`PAY-1` mobile; P78 · TASK-078; ADR-086).
 *
 * The two state translations are the whole of "grace/billing-retry states":
 * every Apple status and every Play state is tabled here, and a property holds
 * that nothing the stores call billing retry, on hold or paused ever entitles.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  APPLE_SUBSCRIPTION_STATUS,
  appleMilliunitsToMinor,
  appleSubscriptionStatus,
  currencyExponent,
  GOOGLE_SUBSCRIPTION_STATES,
  googleMoneyToMinor,
  googleSubscriptionStatus,
  isStoreStateCurrent,
  StoreCatalogSchema,
  storeManageUrl,
  storesStillBilling,
  LIVE_SUBSCRIPTION_STATUSES,
  storePriceParity,
  StorePurchaseRequestSchema,
  StoreRestoreRequestSchema,
  subscriptionEntitles,
} from '../src/index.js';

const NOW = new Date('2026-09-19T12:00:00Z');
const LATER = new Date('2026-09-26T12:00:00Z');
const EARLIER = new Date('2026-09-12T12:00:00Z');

const apple = (overrides: Partial<Parameters<typeof appleSubscriptionStatus>[0]> = {}) =>
  appleSubscriptionStatus({
    expiresAt: LATER,
    gracePeriodExpiresAt: null,
    revokedAt: null,
    inBillingRetry: false,
    freeTrial: false,
    now: NOW,
    ...overrides,
  });

describe('appleSubscriptionStatus', () => {
  it.each([
    [APPLE_SUBSCRIPTION_STATUS.active, 'active'],
    [APPLE_SUBSCRIPTION_STATUS.expired, 'expired'],
    [APPLE_SUBSCRIPTION_STATUS.billingRetry, 'past_due'],
    [APPLE_SUBSCRIPTION_STATUS.revoked, 'cancelled'],
  ] as const)("Apple's status %i is %s", (status, expected) => {
    expect(apple({ status }).status).toBe(expected);
  });

  it('the billing grace period entitles until its own end, and not after', () => {
    expect(apple({ status: 4, gracePeriodExpiresAt: LATER })).toEqual({
      status: 'grace',
      graceEndsAt: LATER,
    });
    expect(apple({ status: 4, gracePeriodExpiresAt: EARLIER }).status).toBe('past_due');
  });

  it('a free-trial period is trialing', () => {
    expect(apple({ status: 1, freeTrial: true }).status).toBe('trialing');
  });

  it('without a status, the state is derived in Apple’s documented order', () => {
    expect(apple({ revokedAt: EARLIER }).status).toBe('cancelled');
    expect(apple().status).toBe('active');
    expect(apple({ expiresAt: EARLIER, gracePeriodExpiresAt: LATER }).status).toBe('grace');
    expect(apple({ expiresAt: EARLIER, inBillingRetry: true }).status).toBe('past_due');
    expect(apple({ expiresAt: EARLIER }).status).toBe('expired');
  });

  it('billing retry never entitles, whatever else is true', () => {
    fc.assert(
      fc.property(fc.boolean(), fc.boolean(), (freeTrial, inBillingRetry) => {
        const answer = apple({ status: 3, freeTrial, inBillingRetry });
        return !subscriptionEntitles(answer.status);
      }),
    );
  });
});

describe('googleSubscriptionStatus', () => {
  const google = (state: string, expiresAt: Date | null = LATER, freeTrial = false) =>
    googleSubscriptionStatus({ state, expiresAt, freeTrial, now: NOW });

  it.each([
    ['SUBSCRIPTION_STATE_ACTIVE', 'active', false],
    ['SUBSCRIPTION_STATE_IN_GRACE_PERIOD', 'grace', false],
    ['SUBSCRIPTION_STATE_ON_HOLD', 'past_due', false],
    ['SUBSCRIPTION_STATE_PAUSED', 'past_due', false],
    ['SUBSCRIPTION_STATE_CANCELED', 'active', true],
    ['SUBSCRIPTION_STATE_EXPIRED', 'expired', false],
  ] as const)('%s is %s', (state, status, cancelAtPeriodEnd) => {
    expect(google(state)).toMatchObject({ status, cancelAtPeriodEnd });
  });

  it('a pending purchase grants and records nothing', () => {
    expect(google('SUBSCRIPTION_STATE_PENDING')).toBeNull();
    expect(google('SUBSCRIPTION_STATE_PENDING_PURCHASE_CANCELED')).toBeNull();
    expect(google('SUBSCRIPTION_STATE_UNSPECIFIED')).toBeNull();
  });

  it('a cancelled subscription past its paid period ends; grace past its window lapses', () => {
    expect(google('SUBSCRIPTION_STATE_CANCELED', EARLIER)?.status).toBe('cancelled');
    expect(google('SUBSCRIPTION_STATE_IN_GRACE_PERIOD', EARLIER)?.status).toBe('past_due');
    expect(google('SUBSCRIPTION_STATE_IN_GRACE_PERIOD')?.graceEndsAt).toEqual(LATER);
  });

  it('only ACTIVE, grace and a still-paid CANCELED entitle', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...GOOGLE_SUBSCRIPTION_STATES),
        fc.date({ min: EARLIER, max: new Date('2026-12-31T00:00:00Z'), noInvalidDate: true }),
        fc.boolean(),
        (state, expiresAt, freeTrial) => {
          const answer = googleSubscriptionStatus({ state, expiresAt, freeTrial, now: NOW });
          if (answer === null || !subscriptionEntitles(answer.status)) return true;
          return (
            state === 'SUBSCRIPTION_STATE_ACTIVE' ||
            ((state === 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD' ||
              state === 'SUBSCRIPTION_STATE_CANCELED') &&
              expiresAt.getTime() > NOW.getTime())
          );
        },
      ),
    );
  });
});

describe('isStoreStateCurrent', () => {
  it('applies the first, a later and the same snapshot; refuses an older one', () => {
    expect(isStoreStateCurrent(null, NOW)).toBe(true);
    expect(isStoreStateCurrent(NOW, LATER)).toBe(true);
    expect(isStoreStateCurrent(NOW, NOW)).toBe(true);
    expect(isStoreStateCurrent(NOW, EARLIER)).toBe(false);
  });
});

describe('money', () => {
  it('knows the exponents the stores sell in', () => {
    expect(currencyExponent('USD')).toBe(2);
    expect(currencyExponent('JPY')).toBe(0);
    expect(currencyExponent('KWD')).toBe(3);
  });

  it("converts Apple's milliunits to minor units", () => {
    expect(appleMilliunitsToMinor(9_990, 'USD')).toEqual({ amount: 999, currency: 'USD' });
    expect(appleMilliunitsToMinor(480_000, 'JPY')).toEqual({ amount: 480, currency: 'JPY' });
    expect(appleMilliunitsToMinor(1_250, 'KWD')).toEqual({ amount: 1_250, currency: 'KWD' });
    expect(appleMilliunitsToMinor(undefined, 'USD')).toBeNull();
    expect(appleMilliunitsToMinor(9_990, 'usd')).toBeNull();
    expect(appleMilliunitsToMinor(-1, 'USD')).toBeNull();
  });

  it("converts Play's Money, and round-trips every two-decimal amount", () => {
    expect(googleMoneyToMinor({ units: '4', nanos: 990_000_000, currencyCode: 'GBP' })).toEqual({
      amount: 499,
      currency: 'GBP',
    });
    expect(googleMoneyToMinor(null)).toBeNull();
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 10_000_000 }), (minor) => {
        const money = {
          units: String(Math.floor(minor / 100)),
          nanos: (minor % 100) * 10_000_000,
          currencyCode: 'EUR',
        };
        return googleMoneyToMinor(money)?.amount === minor;
      }),
    );
  });

  it('parity is unknown whenever a side is missing, and never a guessed match', () => {
    const price = { amount: 999, currency: 'USD' };
    expect(storePriceParity(price, { ...price })).toBe('match');
    expect(storePriceParity(price, { amount: 1_099, currency: 'USD' })).toBe('mismatch');
    expect(storePriceParity(price, { amount: 999, currency: 'EUR' })).toBe('mismatch');
    expect(storePriceParity(null, price)).toBe('unknown');
    expect(storePriceParity(price, null)).toBe('unknown');
  });
});

describe('wire', () => {
  it('a purchase carries what the store gave and nothing else', () => {
    expect(
      StorePurchaseRequestSchema.safeParse({ store: 'apple', signedTransaction: 'a.b.c' }).success,
    ).toBe(true);
    expect(
      StorePurchaseRequestSchema.safeParse({
        store: 'apple',
        signedTransaction: 'a.b.c',
        planId: 'x',
      }).success,
    ).toBe(false);
    expect(
      StorePurchaseRequestSchema.safeParse({ store: 'apple', signedTransaction: 'not a jws' })
        .success,
    ).toBe(false);
    expect(
      StorePurchaseRequestSchema.safeParse({
        store: 'google',
        productId: 'jeiger.plus.monthly',
        purchaseToken: 'tok',
        price: 1,
      }).success,
    ).toBe(false);
  });

  it('a restore is bounded', () => {
    expect(
      StoreRestoreRequestSchema.safeParse({
        store: 'apple',
        signedTransactions: Array.from({ length: 101 }, () => 'a.b.c'),
      }).success,
    ).toBe(false);
    expect(StoreRestoreRequestSchema.safeParse({ store: 'google', purchases: [] }).success).toBe(
      true,
    );
  });

  it('the catalogue carries no price', () => {
    const catalogue = {
      store: 'apple',
      plans: [
        {
          planId: '00000000-0000-4000-8000-000000000001',
          name: 'Plus',
          audience: 'consumer',
          interval: 'monthly',
          productId: 'jeiger.plus.monthly',
        },
      ],
      packs: [],
    };
    expect(StoreCatalogSchema.safeParse(catalogue).success).toBe(true);
    expect(
      StoreCatalogSchema.safeParse({
        ...catalogue,
        plans: [{ ...catalogue.plans[0], amount: 999 }],
      }).success,
    ).toBe(false);
  });

  it('manage links point at the store', () => {
    expect(storeManageUrl('apple')).toBe('https://apps.apple.com/account/subscriptions');
    expect(storeManageUrl('google', { productId: 'p.m', packageName: 'com.jeiger' })).toBe(
      'https://play.google.com/store/account/subscriptions?sku=p.m&package=com.jeiger',
    );
  });
});

describe('storesStillBilling (PRD §12 q498)', () => {
  it('names each store with a subscription that has not ended, once, in catalogue order', () => {
    expect(
      storesStillBilling([
        { status: 'active', store: 'google' },
        { status: 'past_due', store: 'apple' },
        { status: 'grace', store: 'google' },
      ]),
    ).toEqual(['apple', 'google']);
  });

  it('never names an ended subscription, a web one or a console grant', () => {
    expect(
      storesStillBilling([
        { status: 'cancelled', store: 'apple' },
        { status: 'expired', store: 'google' },
        { status: 'active', store: 'web' },
        { status: 'active', store: 'admin' },
      ]),
    ).toEqual([]);
  });

  it('counts every live status', () => {
    for (const status of LIVE_SUBSCRIPTION_STATUSES) {
      expect(storesStillBilling([{ status, store: 'apple' }])).toEqual(['apple']);
    }
  });
});
