/**
 * Failed-payment recovery — `PLAN-3`, feature map §29 (P26 · TASK-026).
 *
 * Four properties, and each is a decision somebody could have made differently:
 *
 * 1. **the cadence is `billing.dunning_schedule_hours`** and the *count* is a
 *    separate key, so a deployment that leaves recovery to Stripe's own Smart
 *    Retries sets the count to zero and changes nothing else;
 * 2. **the grace window opens once**, on the first failure, and is not restarted
 *    by later attempts — otherwise three retries would entitle somebody for
 *    three times the grace the plan promises;
 * 3. **every attempt announces**, and the last one says so by sending an empty
 *    `retryOn` rather than by needing a second template;
 * 4. **a stale job is a no-op**, because a week can pass between scheduling and
 *    running and the subscriber may have paid, cancelled or snoozed.
 */

import { describe, expect, it, vi } from 'vitest';

import {
  DUNNING_JOB,
  DunningService,
} from '../../../src/modules/commerce/subscriptions/dunning.service.js';
import type { BillingSubscriptionRow } from '../../../src/modules/commerce/entities/billing.entity.js';
import {
  ALICE,
  FakeNotifications,
  FakePlanPricing,
  FakeQueue,
  FakeStripeGateway,
  PREMIUM_PLAN,
  fakeConfig,
} from './support/commerce-fakes.js';

const SUBSCRIPTION = 'sub-row-1';
const HOUR = 60 * 60 * 1_000;

class FakeStore {
  readonly rows = new Map<string, BillingSubscriptionRow>();

  seed(overrides: Partial<BillingSubscriptionRow> = {}): BillingSubscriptionRow {
    const row = {
      id: SUBSCRIPTION,
      userId: ALICE,
      planId: PREMIUM_PLAN,
      status: 'past_due',
      stripeSubscriptionId: 'sub_1',
      stripeCustomerId: 'cus_1',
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
      createdAt: new Date(),
      updatedAt: new Date(),
      ...overrides,
    } as unknown as BillingSubscriptionRow;
    this.rows.set(row.id, row);
    return row;
  }

  async findById(id: string) {
    return this.rows.get(id) ?? null;
  }

  async patch(id: string, patch: Partial<BillingSubscriptionRow>) {
    const row = this.rows.get(id);
    if (row !== undefined) this.rows.set(id, { ...row, ...patch });
  }
}

function build(config: Record<string, unknown> = {}) {
  const store = new FakeStore();
  const queues = new FakeQueue();
  const notifications = new FakeNotifications();
  const stripe = new FakeStripeGateway();
  const pricing = new FakePlanPricing().set({
    planId: PREMIUM_PLAN,
    name: 'Premium',
    graceDays: 7,
  });
  const subscriptions = { project: vi.fn(async () => undefined) };

  const service = new DunningService(
    store as never,
    subscriptions as never,
    fakeConfig(config),
    queues as never,
    notifications as never,
    stripe,
    pricing,
  );

  return { service, store, queues, notifications, stripe, pricing, subscriptions };
}

describe('opening a recovery sequence', () => {
  it('schedules the first retry at the configured offset', async () => {
    const { service, store, queues } = build({ 'billing.dunning_schedule_hours': [24, 72, 168] });
    store.seed();

    await service.onPaymentFailed({
      subscriptionId: SUBSCRIPTION,
      invoiceId: 'in_1',
      amount: 1_000,
    });

    expect(queues.jobs).toHaveLength(1);
    expect(queues.jobs[0]?.queue).toBe('billing');
    expect(queues.jobs[0]?.name).toBe(DUNNING_JOB);
    // A day, give or take the milliseconds this test took.
    expect(queues.jobs[0]?.delay).toBeGreaterThan(23 * HOUR);
    expect(queues.jobs[0]?.delay).toBeLessThanOrEqual(24 * HOUR);

    expect((await store.findById(SUBSCRIPTION))?.dunningAttempt).toBe(1);
  });

  it('opens the grace window once and does not restart it', async () => {
    // Property 2: the window is "how long after your payment failed do you keep
    // the plan", not "how long after the most recent retry".
    const { service, store } = build();
    store.seed();

    await service.onPaymentFailed({
      subscriptionId: SUBSCRIPTION,
      invoiceId: 'in_1',
      amount: 1_000,
    });
    const first = (await store.findById(SUBSCRIPTION))?.graceEndsAt;

    await service.onPaymentFailed({
      subscriptionId: SUBSCRIPTION,
      invoiceId: 'in_1',
      amount: 1_000,
    });
    const second = (await store.findById(SUBSCRIPTION))?.graceEndsAt;

    expect(second?.getTime()).toBe(first?.getTime());
  });

  it('opens no window for a plan with no grace days', async () => {
    const { service, store, pricing } = build();
    pricing.set({ planId: PREMIUM_PLAN, graceDays: 0 });
    store.seed();

    await service.onPaymentFailed({
      subscriptionId: SUBSCRIPTION,
      invoiceId: 'in_1',
      amount: 1_000,
    });
    expect((await store.findById(SUBSCRIPTION))?.graceEndsAt).toBeNull();
  });

  it('repeats the last offset when the schedule is shorter than the attempt count', async () => {
    // The two keys cannot combine into an attempt with no time to happen at.
    const { service, store, queues } = build({
      'billing.dunning_schedule_hours': [24],
      'billing.dunning_max_attempts': 3,
    });
    store.seed({ dunningAttempt: 2 });

    await service.onPaymentFailed({
      subscriptionId: SUBSCRIPTION,
      invoiceId: 'in_1',
      amount: 1_000,
    });

    expect(queues.jobs[0]?.delay).toBeGreaterThan(23 * HOUR);
  });

  it('stops after `billing.dunning_max_attempts` and does not cancel the subscription', async () => {
    // JEIGER does not cancel: Stripe's own dunning settings own that, and
    // cancelling here would race them. The subscription lapses when the grace
    // window closes.
    const { service, store, queues, notifications } = build({ 'billing.dunning_max_attempts': 2 });
    store.seed({ dunningAttempt: 2 });

    await service.onPaymentFailed({
      subscriptionId: SUBSCRIPTION,
      invoiceId: 'in_1',
      amount: 1_000,
    });

    expect(queues.jobs).toHaveLength(0);
    expect((await store.findById(SUBSCRIPTION))?.nextRetryAt).toBeNull();
    expect((await store.findById(SUBSCRIPTION))?.status).toBe('past_due');
    // Property 3: the final attempt still announces, with an empty `retryOn`.
    expect(notifications.sent.at(-1)?.templateKey).toBe('account.billing_failure');
    expect(notifications.sent.at(-1)?.variables['retryOn']).toBe('');
  });

  it('schedules nothing at all when recovery is left to the provider', async () => {
    // `billing.dunning_max_attempts: 0` — a supported configuration, not an
    // accident.
    const { service, store, queues } = build({ 'billing.dunning_max_attempts': 0 });
    store.seed();

    await service.onPaymentFailed({
      subscriptionId: SUBSCRIPTION,
      invoiceId: 'in_1',
      amount: 1_000,
    });
    expect(queues.jobs).toHaveLength(0);
  });

  it('enqueues once for a redelivered webhook', async () => {
    // The job id is `dunning:<sub>:<invoice>:<attempt>`, so a webhook delivered
    // twice schedules one retry.
    const { service, store, queues } = build();
    store.seed();

    await service.onPaymentFailed({
      subscriptionId: SUBSCRIPTION,
      invoiceId: 'in_1',
      amount: 1_000,
    });
    // Same attempt number, because the store was not advanced in between.
    store.seed({ dunningAttempt: 0 });
    await service.onPaymentFailed({
      subscriptionId: SUBSCRIPTION,
      invoiceId: 'in_1',
      amount: 1_000,
    });

    expect(queues.jobs).toHaveLength(1);
  });

  it('announces with the amount and the retry date', async () => {
    const { service, store, notifications } = build();
    store.seed();

    await service.onPaymentFailed({
      subscriptionId: SUBSCRIPTION,
      invoiceId: 'in_1',
      amount: 1_999,
    });

    const sent = notifications.sent.at(-1);
    expect(sent?.templateKey).toBe('account.billing_failure');
    expect(sent?.variables['planName']).toBe('Premium');
    expect(String(sent?.variables['amount'])).toContain('19.99');
    expect(sent?.variables['retryOn']).not.toBe('');
  });
});

describe('running a retry', () => {
  it('asks Stripe to attempt the open invoice again', async () => {
    const { service, store, stripe } = build();
    store.seed({ dunningAttempt: 1, nextRetryAt: new Date() });

    await service.retry({ subscriptionId: SUBSCRIPTION, invoiceId: 'in_1', attempt: 1 });
    expect(stripe.countOf('payInvoice')).toBe(1);
  });

  it('is a no-op when the subscriber paid, cancelled or snoozed in between', async () => {
    // Property 4. A week can pass between scheduling and running.
    const { service, store, stripe } = build();
    store.seed({ dunningAttempt: 0, nextRetryAt: null });

    await service.retry({ subscriptionId: SUBSCRIPTION, invoiceId: 'in_1', attempt: 1 });
    expect(stripe.countOf('payInvoice')).toBe(0);
  });

  it('is a no-op when a later attempt has superseded this one', async () => {
    const { service, store, stripe } = build();
    store.seed({ dunningAttempt: 3, nextRetryAt: new Date() });

    await service.retry({ subscriptionId: SUBSCRIPTION, invoiceId: 'in_1', attempt: 1 });
    expect(stripe.countOf('payInvoice')).toBe(0);
  });

  it('does not throw when the card declines', async () => {
    // A declined card is the expected outcome of a retry, not a job failure.
    // Retrying the *job* would attempt the same card again in a second, outside
    // the schedule an operator configured.
    const { service, store, stripe } = build();
    store.seed({ dunningAttempt: 1, nextRetryAt: new Date() });
    stripe.declineNext();

    await expect(
      service.retry({ subscriptionId: SUBSCRIPTION, invoiceId: 'in_1', attempt: 1 }),
    ).resolves.toBeUndefined();
  });
});

describe('closing a recovery sequence', () => {
  it('clears the counter, the retry and the grace window', async () => {
    // So the *next* failure starts at attempt one rather than continuing a
    // sequence from six months ago.
    const { service, store } = build();
    store.seed({ dunningAttempt: 2, nextRetryAt: new Date(), graceEndsAt: new Date() });

    await service.onPaymentSucceeded(SUBSCRIPTION);

    const row = await store.findById(SUBSCRIPTION);
    expect(row?.dunningAttempt).toBe(0);
    expect(row?.nextRetryAt).toBeNull();
    expect(row?.graceEndsAt).toBeNull();
  });
});
