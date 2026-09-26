/**
 * TASK-092b · the duration catalogue and lifetime plans (`MON-3`; feature map
 * §39 "Subscription bundles & lifetime plans").
 */

import { describe, expect, it } from 'vitest';

import {
  BillingSubscriptionSchema,
  CONFIG_KEYS,
  LIFETIME_REVOKE_ON,
  LifetimePurchaseRequestSchema,
  LifetimePurchaseResultSchema,
  LifetimeRefundPolicySchema,
  PLAN_DURATIONS,
  PLAN_INTERVALS,
  PlanInputSchema,
  TRANSACTION_STATUSES,
  lifetimePurchaseEntitles,
  lifetimeRefundClosesAt,
  monthlyAmountOf,
  planIntervalRenews,
  subscriptionStreamOf,
  type PlanInput,
  type TransactionStatus,
} from '../src/index.js';

const ID = '92b92b92-aaaa-4aaa-8aaa-92b92b92b901';

describe('the duration catalogue', () => {
  it('states each interval as the period a provider bills, and only lifetime as none', () => {
    expect(PLAN_DURATIONS).toEqual({
      weekly: { unit: 'week', count: 1 },
      monthly: { unit: 'month', count: 1 },
      quarterly: { unit: 'month', count: 3 },
      semiannual: { unit: 'month', count: 6 },
      annual: { unit: 'year', count: 1 },
      lifetime: null,
    });
    expect(PLAN_INTERVALS.filter((interval) => !planIntervalRenews(interval))).toEqual([
      'lifetime',
    ]);
  });

  it('turns one period into a monthly figure, and lifetime into none', () => {
    expect(monthlyAmountOf(1_200, 'monthly')).toBe(1_200);
    expect(monthlyAmountOf(3_600, 'quarterly')).toBe(1_200);
    expect(monthlyAmountOf(7_200, 'semiannual')).toBe(1_200);
    expect(monthlyAmountOf(14_400, 'annual')).toBe(1_200);
    // A month is 52/12 weeks, not four.
    expect(monthlyAmountOf(300, 'weekly')).toBe(1_300);
    expect(monthlyAmountOf(99_900, 'lifetime')).toBeNull();
  });

  it('prices every recurring interval so that a year of periods is twelve months', () => {
    const periodsPerYear = { week: 52, month: 12, year: 1 } as const;
    for (const interval of PLAN_INTERVALS) {
      const duration = PLAN_DURATIONS[interval];
      if (duration === null) continue;
      const perPeriod = 12_000 * duration.count;
      const perYear = (perPeriod * periodsPerYear[duration.unit]) / duration.count;
      expect(Math.abs((monthlyAmountOf(perPeriod, interval) ?? 0) * 12 - perYear)).toBeLessThan(12);
    }
  });
});

describe('the plan builder on a lifetime plan', () => {
  const lifetime: PlanInput = PlanInputSchema.parse({
    name: 'Premium for life',
    price: { amount: 14_900, currency: 'GBP' },
    interval: 'lifetime',
    status: 'active',
  });

  it('takes a plain lifetime plan and the new bundles', () => {
    expect(lifetime.trialDays).toBe(0);
    for (const interval of ['quarterly', 'semiannual'] as const) {
      expect(PlanInputSchema.safeParse({ ...lifetime, interval, trialDays: 7 }).success).toBe(true);
    }
  });

  it.each([
    ['trialDays', { trialDays: 7 }],
    ['introOffer', { introOffer: { price: { amount: 9_900, currency: 'GBP' }, periods: 1 } }],
    ['graceDays', { graceDays: 3 }],
  ])('refuses %s, which only means something between two payments', (field, extra) => {
    const result = PlanInputSchema.safeParse({ ...lifetime, ...extra });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join('.'))).toEqual([field]);
  });
});

describe('whether a lifetime purchase still entitles', () => {
  const expected: Record<TransactionStatus, Record<'full_refund' | 'any_refund', boolean>> = {
    pending: { full_refund: false, any_refund: false },
    requires_action: { full_refund: false, any_refund: false },
    succeeded: { full_refund: true, any_refund: true },
    failed: { full_refund: false, any_refund: false },
    cancelled: { full_refund: false, any_refund: false },
    partially_refunded: { full_refund: true, any_refund: false },
    refunded: { full_refund: false, any_refund: false },
    // Undecided: a won dispute reinstates the charge (q472).
    disputed: { full_refund: true, any_refund: true },
    reversed: { full_refund: false, any_refund: false },
  };

  it('answers every ledger status under every policy', () => {
    expect(Object.keys(expected).toSorted()).toEqual([...TRANSACTION_STATUSES].toSorted());
    for (const status of TRANSACTION_STATUSES) {
      for (const revokeOn of LIFETIME_REVOKE_ON) {
        expect(lifetimePurchaseEntitles(status, { revokeOn }), `${status}/${revokeOn}`).toBe(
          expected[status][revokeOn],
        );
      }
    }
  });

  it('never keeps a plan whose money is fully back, whatever the policy says', () => {
    for (const revokeOn of LIFETIME_REVOKE_ON) {
      expect(lifetimePurchaseEntitles('refunded', { revokeOn })).toBe(false);
      expect(lifetimePurchaseEntitles('reversed', { revokeOn })).toBe(false);
    }
  });
});

describe('the refund policy', () => {
  it('closes the self-service window after windowDays, or at once when it is 0', () => {
    const bought = new Date('2026-09-26T10:00:00Z');
    expect(lifetimeRefundClosesAt(bought, { windowDays: 14 })?.toISOString()).toBe(
      '2026-10-10T10:00:00.000Z',
    );
    expect(lifetimeRefundClosesAt(bought, { windowDays: 0 })).toBeNull();
  });

  it('is a region-scoped config row whose default parses and keeps a plan after a partial refund', () => {
    const key = CONFIG_KEYS.find((entry) => entry.key === 'billing.lifetime_refund_policy');
    expect(key?.scope).toBe('region');
    expect(LifetimeRefundPolicySchema.parse(key?.default)).toEqual({
      windowDays: 14,
      revokeOn: 'full_refund',
    });
    expect(LifetimeRefundPolicySchema.safeParse({ windowDays: 14 }).success).toBe(false);
  });
});

describe('the checkout contract', () => {
  it('takes no coupon', () => {
    expect(
      LifetimePurchaseRequestSchema.safeParse({ planId: ID, couponCode: 'SUMMER' }).success,
    ).toBe(false);
    expect(LifetimePurchaseRequestSchema.parse({ planId: ID }).surface).toBe('checkout');
  });

  it('answers the plan and, once paid, the perpetual row', () => {
    const now = '2026-09-26T10:00:00.000Z';
    const row = {
      id: ID,
      userId: ID,
      planId: ID,
      status: 'active',
      stripeSubscriptionId: null,
      stripeCustomerId: 'cus_1',
      currentPeriodStart: now,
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
      currency: 'GBP',
      store: 'web',
      storeProductId: null,
      autoRenew: false,
      perpetual: true,
      purchaseTransactionId: ID,
      // TASK-092f · a lifetime row is one unit and paid for.
      quantity: 1,
      freeGrant: null,
      createdAt: now,
      updatedAt: now,
    };
    expect(BillingSubscriptionSchema.parse(row).perpetual).toBe(true);
    expect(
      LifetimePurchaseResultSchema.parse({
        transactionId: ID,
        status: 'succeeded',
        clientSecret: null,
        plan: { planId: ID, name: 'Premium for life', amount: 14_900, currency: 'GBP' },
        subscription: row,
      }).subscription?.currentPeriodEnd,
    ).toBeNull();
  });
});

describe('the stream a plan charge belongs to', () => {
  it('follows the plan’s audience, and records none for an audience it cannot place', () => {
    expect(subscriptionStreamOf('consumer')).toBe('subscription_consumer');
    expect(subscriptionStreamOf('business')).toBe('subscription_business');
    expect(subscriptionStreamOf('organizer')).toBe('subscription_organizer');
    expect(subscriptionStreamOf(null)).toBeNull();
    expect(subscriptionStreamOf('nobody')).toBeNull();
  });
});
