/**
 * The subscription lifecycle — `PLAN-3` (P26 · TASK-026).
 *
 * `PLAN-3` is one sentence with six clauses, and this file is one `describe`
 * per clause: "renewals, cancellation reasons, upgrades/downgrades, refunds,
 * failed-payment recovery, purchase history". Renewals and recovery arrive as
 * webhooks and are asserted in `webhooks.test.ts` and `dunning.test.ts`; what is
 * here is everything a *subscriber* can do, plus the two properties that hold
 * across all of it:
 *
 * - **every state change projects onto `user_subscriptions`**, because that is
 *   what drops the entitlement cache — the chain TASK-026's first acceptance
 *   criterion exercises;
 * - **a frozen account (`TS-2`) is refused before a round trip**, and the
 *   `RESTRICTIONS` port fails closed.
 */

import { describe, expect, it, vi } from 'vitest';
import { subscriptionEntitles } from '@jeiger/contracts';

import {
  SubscriptionRejectedError,
  SubscriptionService,
} from '../../../src/modules/commerce/subscriptions/subscription.service.js';
import type { BillingSubscriptionRow } from '../../../src/modules/commerce/entities/billing.entity.js';
import {
  ALICE,
  FakePlanPricing,
  FakeRestrictions,
  FakeStripeGateway,
  FakeSubscriptionWriter,
  PLUS_PLAN,
  PREMIUM_PLAN,
  fakeConfig,
  organizerSeatsOver,
} from './support/commerce-fakes.js';

/** An in-memory `SubscriptionStore`. */
class FakeSubscriptionStore {
  readonly rows = new Map<string, BillingSubscriptionRow>();
  private sequence = 0;

  async create(input: Record<string, unknown>): Promise<BillingSubscriptionRow> {
    this.sequence += 1;
    const row = {
      id: `sub-row-${this.sequence}`,
      // P78: a Stripe row, as the database defaults it.
      store: 'web',
      storeOriginalId: null,
      storeProductId: null,
      storeEnvironment: null,
      storeStateAt: null,
      autoRenew: true,
      dunningAttempt: 0,
      nextRetryAt: null,
      graceEndsAt: null,
      cancelAtPeriodEnd: false,
      cancelReason: null,
      cancelComment: null,
      cancelledAt: null,
      snoozedUntil: null,
      couponId: null,
      // TASK-092f · the database defaults.
      quantity: 1,
      freeGrant: null,
      perpetual: false,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...input,
    } as unknown as BillingSubscriptionRow;
    this.rows.set(row.id, row);
    return row;
  }

  async findById(id: string) {
    return this.rows.get(id) ?? null;
  }

  async findOwned(id: string, userId: string) {
    const row = this.rows.get(id);
    return row !== undefined && row.userId === userId ? row : null;
  }

  async findByStripeId(stripeSubscriptionId: string) {
    return (
      [...this.rows.values()].find((row) => row.stripeSubscriptionId === stripeSubscriptionId) ??
      null
    );
  }

  async findLive(userId: string, planId: string) {
    return (
      [...this.rows.values()].find(
        (row) =>
          row.userId === userId &&
          row.planId === planId &&
          ['trialing', 'active', 'grace', 'past_due'].includes(row.status),
      ) ?? null
    );
  }

  async listFor(userId: string) {
    return [...this.rows.values()].filter((row) => row.userId === userId);
  }

  async patch(id: string, patch: Partial<BillingSubscriptionRow>) {
    const row = this.rows.get(id);
    if (row !== undefined) this.rows.set(id, { ...row, ...patch });
  }
}

function build(config: Record<string, unknown> = {}) {
  const store = new FakeSubscriptionStore();
  const restrictions = new FakeRestrictions();
  const stripe = new FakeStripeGateway();
  const pricing = new FakePlanPricing()
    .set({ planId: PREMIUM_PLAN, name: 'Premium', amount: 1_000, graceDays: 7 })
    .set({ planId: PLUS_PLAN, name: 'Plus', amount: 400 });
  const writer = new FakeSubscriptionWriter();

  const billing = {
    assertNotFrozen: vi.fn(async (userId: string) => {
      if (await restrictions.isRestricted(userId, 'payments_frozen')) {
        throw new SubscriptionRejectedError('payments_frozen', 'Payments are frozen.');
      }
    }),
    assertConfigured: vi.fn(() => {
      if (!stripe.isConfigured()) {
        throw new SubscriptionRejectedError('not_configured', 'No Stripe credentials.');
      }
    }),
    ensureCustomer: vi.fn(async (userId: string) =>
      stripe.ensureCustomer({ userId, existingCustomerId: null }),
    ),
    defaultMethodProviderId: vi.fn(async () => 'pm_default'),
    providerIdFor: vi.fn(async () => 'pm_chosen'),
  };

  const coupons = {
    validate: vi.fn(async () => ({ ok: false, reason: 'unknown' as const })),
    redeem: vi.fn(async () => ({ stripeCouponId: 'coupon_x' })),
  };

  const service = new SubscriptionService(
    store as never,
    billing as never,
    coupons as never,
    fakeConfig(config),
    stripe,
    pricing,
    writer,
    organizerSeatsOver({ store: store as never, config: fakeConfig(config), stripe, pricing }),
  );

  return { service, store, stripe, pricing, writer, restrictions, billing, coupons };
}

describe('subscribing', () => {
  it('creates the Stripe subscription and both rows', async () => {
    const { service, store, stripe, writer } = build();

    const created = await service.subscribe({
      userId: ALICE,
      input: { planId: PREMIUM_PLAN, surface: 'checkout' },
      region: 'US',
    });

    expect(created.status).toBe('active');
    expect(store.rows.size).toBe(1);
    expect(stripe.countOf('createSubscription')).toBe(1);
    // The second half of the two-row rule: the projection is what drops the
    // entitlement cache.
    expect(writer.last?.userId).toBe(ALICE);
    expect(writer.last?.planId).toBe(PREMIUM_PLAN);
    expect(subscriptionEntitles(writer.last?.status ?? 'expired')).toBe(true);
  });

  it('refuses a frozen account before reaching Stripe', async () => {
    // `TS-2`. Enforcement is the first and cheapest check.
    const { service, stripe, restrictions } = build();
    restrictions.freeze(ALICE);

    await expect(
      service.subscribe({ userId: ALICE, input: { planId: PREMIUM_PLAN, surface: 'checkout' } }),
    ).rejects.toMatchObject({ reason: 'payments_frozen' });
    expect(stripe.countOf('createSubscription')).toBe(0);
  });

  it('refuses a plan that is not sellable here', async () => {
    // `PLAN_PRICING` answers null for a draft, a retired plan, the audience
    // default, or one not sold in the caller's country.
    const { service, pricing } = build();
    pricing.set({ planId: PREMIUM_PLAN, countryEligibility: ['DE'] });

    await expect(
      service.subscribe({
        userId: ALICE,
        input: { planId: PREMIUM_PLAN, surface: 'checkout' },
        region: 'US',
      }),
    ).rejects.toMatchObject({ reason: 'not_sellable' });
  });

  it('refuses a second live subscription to the same plan', async () => {
    const { service } = build();
    await service.subscribe({
      userId: ALICE,
      input: { planId: PREMIUM_PLAN, surface: 'checkout' },
    });

    await expect(
      service.subscribe({ userId: ALICE, input: { planId: PREMIUM_PLAN, surface: 'checkout' } }),
    ).rejects.toMatchObject({ reason: 'already_subscribed' });
  });

  it('refuses a paid plan with no payment method, and allows a trial without one', async () => {
    const { service, billing, pricing } = build();
    billing.defaultMethodProviderId.mockResolvedValue(null as never);

    await expect(
      service.subscribe({ userId: ALICE, input: { planId: PREMIUM_PLAN, surface: 'checkout' } }),
    ).rejects.toMatchObject({ reason: 'no_payment_method' });

    pricing.set({ planId: PLUS_PLAN, name: 'Plus', amount: 400, trialDays: 14 });
    const trial = await service.subscribe({
      userId: ALICE,
      input: { planId: PLUS_PLAN, surface: 'checkout' },
    });
    expect(trial.status).toBe('trialing');
  });

  it('passes the idempotency key through to Stripe, so a double submit charges once', async () => {
    // Two guarantees, both needed: the platform's interceptor replays JEIGER's
    // own response, and Stripe's key protects a retry that reached Stripe after
    // JEIGER's attempt timed out. This asserts the second.
    const { service, stripe } = build();

    await service.subscribe({
      userId: ALICE,
      input: { planId: PREMIUM_PLAN, surface: 'checkout' },
      idempotencyKey: 'subscribe:abc',
    });

    const call = stripe.calls.find((entry) => entry.method === 'createSubscription');
    expect((call?.args as { idempotencyKey?: string } | undefined)?.idempotencyKey).toBe(
      'subscribe:abc',
    );
  });

  it('refuses a coupon that does not validate, naming the reason', async () => {
    const { service, coupons } = build();
    coupons.validate.mockResolvedValue({ ok: false, reason: 'expired' } as never);

    await expect(
      service.subscribe({
        userId: ALICE,
        input: { planId: PREMIUM_PLAN, couponCode: 'OLD', surface: 'checkout' },
      }),
    ).rejects.toMatchObject({ reason: 'coupon', detail: 'expired' });
  });
});

describe('changing plan', () => {
  it('moves the subscription and re-projects', async () => {
    // One verb for upgrade and downgrade.
    const { service, writer } = build();
    const created = await service.subscribe({
      userId: ALICE,
      input: { planId: PLUS_PLAN, surface: 'checkout' },
    });

    const changed = await service.changePlan({
      userId: ALICE,
      subscriptionId: created.id,
      planId: PREMIUM_PLAN,
    });

    expect(changed.planId).toBe(PREMIUM_PLAN);
    expect(writer.last?.planId).toBe(PREMIUM_PLAN);
  });

  it('uses the configured proration behaviour, not one the request chose', async () => {
    // A client that could pass its own proration behaviour could grant itself a
    // free upgrade.
    const { service, stripe } = build({ 'billing.proration_behavior': 'none' });
    const created = await service.subscribe({
      userId: ALICE,
      input: { planId: PLUS_PLAN, surface: 'checkout' },
    });

    await service.changePlan({ userId: ALICE, subscriptionId: created.id, planId: PREMIUM_PLAN });

    const call = stripe.calls.find((entry) => entry.method === 'changeSubscription');
    expect((call?.args as { prorationBehavior?: string } | undefined)?.prorationBehavior).toBe(
      'none',
    );
  });

  it('refuses a move to the plan already on the subscription', async () => {
    const { service } = build();
    const created = await service.subscribe({
      userId: ALICE,
      input: { planId: PREMIUM_PLAN, surface: 'checkout' },
    });

    await expect(
      service.changePlan({ userId: ALICE, subscriptionId: created.id, planId: PREMIUM_PLAN }),
    ).rejects.toMatchObject({ reason: 'same_plan' });
  });

  it('answers 404 for somebody else’s subscription rather than 403', async () => {
    // Telling a caller that an id exists but is not theirs is an enumeration
    // oracle — the rule `CaseService` applies to a case on another desk.
    const { service } = build();
    const created = await service.subscribe({
      userId: ALICE,
      input: { planId: PREMIUM_PLAN, surface: 'checkout' },
    });

    await expect(
      service.changePlan({
        userId: '00000000-2626-4626-8626-999999999999',
        subscriptionId: created.id,
        planId: PLUS_PLAN,
      }),
    ).rejects.toMatchObject({ reason: 'not_found' });
  });
});

describe('cancelling', () => {
  it('records the reason and ends at the period end by default', async () => {
    const { service, store } = build();
    const created = await service.subscribe({
      userId: ALICE,
      input: { planId: PREMIUM_PLAN, surface: 'checkout' },
    });

    const cancelled = await service.cancel({
      userId: ALICE,
      subscriptionId: created.id,
      input: { reason: 'too_expensive', immediate: false },
    });

    expect(cancelled.cancelReason).toBe('too_expensive');
    expect(cancelled.cancelAtPeriodEnd).toBe(true);
    // Still entitled until the period they paid for ends.
    expect(subscriptionEntitles(cancelled.status)).toBe(true);
    expect((await store.findById(created.id))?.cancelledAt).not.toBeNull();
  });

  it('ends it now when asked, and stops entitling', async () => {
    const { service, writer } = build();
    const created = await service.subscribe({
      userId: ALICE,
      input: { planId: PREMIUM_PLAN, surface: 'checkout' },
    });

    const cancelled = await service.cancel({
      userId: ALICE,
      subscriptionId: created.id,
      input: { reason: 'not_using', immediate: true },
    });

    expect(cancelled.status).toBe('cancelled');
    expect(subscriptionEntitles(writer.last?.status ?? 'active')).toBe(false);
  });

  it('abandons the dunning schedule', async () => {
    // The most common complaint about a billing system that treats the two
    // states independently: a cancelled subscription that keeps being dunned.
    const { service, store } = build();
    const created = await service.subscribe({
      userId: ALICE,
      input: { planId: PREMIUM_PLAN, surface: 'checkout' },
    });
    await store.patch(created.id, { dunningAttempt: 2, nextRetryAt: new Date() });

    await service.cancel({
      userId: ALICE,
      subscriptionId: created.id,
      input: { reason: 'switched_service', immediate: false },
    });

    const row = await store.findById(created.id);
    expect(row?.nextRetryAt).toBeNull();
    expect(row?.dunningAttempt).toBe(0);
  });
});

describe('snoozing', () => {
  it('keeps the subscription entitled — "snooze keeps subscription"', async () => {
    const { service, writer } = build();
    const created = await service.subscribe({
      userId: ALICE,
      input: { planId: PREMIUM_PLAN, surface: 'checkout' },
    });

    const snoozed = await service.snooze({
      userId: ALICE,
      subscriptionId: created.id,
      days: 30,
    });

    expect(snoozed.status).toBe('grace');
    expect(snoozed.snoozedUntil).not.toBeNull();
    expect(subscriptionEntitles(writer.last?.status ?? 'expired')).toBe(true);
  });

  it('refuses longer than `billing.snooze_max_days`', async () => {
    // An unbounded pause is a free plan with extra steps.
    const { service } = build({ 'billing.snooze_max_days': 14 });
    const created = await service.subscribe({
      userId: ALICE,
      input: { planId: PREMIUM_PLAN, surface: 'checkout' },
    });

    await expect(
      service.snooze({ userId: ALICE, subscriptionId: created.id, days: 90 }),
    ).rejects.toMatchObject({ reason: 'snooze_too_long' });
  });

  it('resumes, clearing the window', async () => {
    const { service, store } = build();
    const created = await service.subscribe({
      userId: ALICE,
      input: { planId: PREMIUM_PLAN, surface: 'checkout' },
    });
    await service.snooze({ userId: ALICE, subscriptionId: created.id, days: 30 });

    const resumed = await service.resume({ userId: ALICE, subscriptionId: created.id });

    expect(resumed.status).toBe('active');
    expect((await store.findById(created.id))?.snoozedUntil).toBeNull();
  });
});

describe('purchase history', () => {
  it('includes cancelled and expired rows', async () => {
    // What somebody used to pay for is part of their history.
    const { service } = build();
    const created = await service.subscribe({
      userId: ALICE,
      input: { planId: PREMIUM_PLAN, surface: 'checkout' },
    });
    await service.cancel({
      userId: ALICE,
      subscriptionId: created.id,
      input: { reason: 'not_using', immediate: true },
    });

    const history = await service.historyFor(ALICE);
    expect(history).toHaveLength(1);
    expect(history[0]?.status).toBe('cancelled');
  });
});

describe('projection failures', () => {
  it('does not fail a request whose money has already moved', async () => {
    // The commerce row is committed and correct; the next webhook re-projects,
    // and the entitlement cache is wrong for at most its TTL.
    const { service, writer } = build();
    vi.spyOn(writer, 'project').mockRejectedValue(new Error('redis is down'));

    await expect(
      service.subscribe({ userId: ALICE, input: { planId: PREMIUM_PLAN, surface: 'checkout' } }),
    ).resolves.toMatchObject({ planId: PREMIUM_PLAN });
  });
});
