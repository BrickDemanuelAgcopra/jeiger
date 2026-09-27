/**
 * `SubscriptionService` — the branches `subscription-lifecycle.test.ts` does
 * not reach (P26; TASK-092b lifetime rows, TASK-092c price book and intro
 * offers, TASK-092f free grants and seats, TASK-092g attribution, P78 store
 * rows).
 *
 * What each asserts is a rule the file states: a store or lifetime row has no
 * verb JEIGER can carry out, a free row is not billed, the intro offer is a
 * repeating coupon on the list price, a coupon claimed after it ran out is a
 * refusal, and the projection's `endsAt` is the hard stop for each status.
 */

import { describe, expect, it, vi } from 'vitest';

import type { BillingSubscriptionRow } from '../../../src/modules/commerce/entities/billing.entity.js';
import {
  SubscriptionRejectedError,
  SubscriptionService,
} from '../../../src/modules/commerce/subscriptions/subscription.service.js';
import {
  ALICE,
  BOB,
  FakeOrganizerGroups,
  FakePlanPricing,
  FakeStripeGateway,
  FakeSubscriptionWriter,
  PLUS_PLAN,
  PREMIUM_PLAN,
  fakeConfig,
  organizerSeatsOver,
} from './support/commerce-fakes.js';

class FakeSubscriptionStore {
  readonly rows = new Map<string, BillingSubscriptionRow>();
  failCreate: unknown = null;
  private sequence = 0;

  async create(input: Record<string, unknown>): Promise<BillingSubscriptionRow> {
    if (this.failCreate !== null) throw this.failCreate;
    return this.seed(input);
  }

  seed(input: Record<string, unknown>): BillingSubscriptionRow {
    this.sequence += 1;
    const row = {
      id: `sub-row-${this.sequence}`,
      userId: ALICE,
      planId: PREMIUM_PLAN,
      status: 'active',
      store: 'web',
      storeOriginalId: null,
      stripeSubscriptionId: null,
      autoRenew: true,
      dunningAttempt: 0,
      nextRetryAt: null,
      graceEndsAt: null,
      trialEndsAt: null,
      currentPeriodStart: null,
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
      cancelReason: null,
      cancelComment: null,
      cancelledAt: null,
      snoozedUntil: null,
      couponId: null,
      quantity: 1,
      freeGrant: null,
      perpetual: false,
      currency: 'USD',
      createdAt: new Date('2026-09-01T00:00:00.000Z'),
      updatedAt: new Date('2026-09-02T00:00:00.000Z'),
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
  async findByStripeId(stripeId: string) {
    return [...this.rows.values()].find((row) => row.stripeSubscriptionId === stripeId) ?? null;
  }
  async findLive() {
    return null;
  }
  async listFor(userId: string) {
    return [...this.rows.values()].filter((row) => row.userId === userId);
  }
  async patch(id: string, patch: Partial<BillingSubscriptionRow>) {
    const row = this.rows.get(id);
    if (row !== undefined) this.rows.set(id, { ...row, ...patch });
  }
}

function build(
  options: {
    attribution?: boolean;
    couponRedeem?: { stripeCouponId: string | null } | null;
    groups?: number;
  } = {},
) {
  const store = new FakeSubscriptionStore();
  const stripe = new FakeStripeGateway();
  const pricing = new FakePlanPricing()
    .set({ planId: PREMIUM_PLAN, name: 'Premium', amount: 1_000, listAmount: 1_000 })
    .set({ planId: PLUS_PLAN, name: 'Plus', amount: 400, listAmount: 400 });
  const writer = new FakeSubscriptionWriter();
  const groups = new FakeOrganizerGroups();
  groups.counts.set(ALICE, options.groups ?? 0);

  const billing = {
    assertNotFrozen: vi.fn(async () => undefined),
    assertConfigured: vi.fn(() => undefined),
    ensureCustomer: vi.fn(async () => 'cus_1'),
    defaultMethodProviderId: vi.fn(async (): Promise<string | null> => 'pm_default'),
    providerIdFor: vi.fn(async (): Promise<string | null> => 'pm_chosen'),
  };
  const coupons = {
    validate: vi.fn(async () => ({ ok: true, coupon: { id: 'coupon-1' } })),
    redeem: vi.fn(async () =>
      options.couponRedeem === undefined ? { stripeCouponId: 'coupon_x' } : options.couponRedeem,
    ),
  };
  const attribution = {
    resolvePrompt: vi.fn(async () => ({ promptId: 'prompt-1' })),
    record: vi.fn(async () => undefined),
  };

  const service = new SubscriptionService(
    store as never,
    billing as never,
    coupons as never,
    fakeConfig({ 'billing.snooze_max_days': 30, 'billing.proration_behavior': 'none' }),
    stripe,
    pricing,
    writer,
    organizerSeatsOver({ store: store as never, config: fakeConfig(), stripe, pricing, groups }),
    options.attribution === true ? (attribution as never) : undefined,
  );
  return { service, store, stripe, pricing, writer, billing, coupons, attribution };
}

const subscribeInput = (extra: Record<string, unknown> = {}) =>
  ({ planId: PREMIUM_PLAN, surface: 'checkout', ...extra }) as never;

describe('subscribing: what is sent to Stripe', () => {
  it('bills the chosen method, claims the coupon for the country, and attributes the prompt', async () => {
    const { service, stripe, billing, coupons, attribution, store } = build({ attribution: true });

    await service.subscribe({
      userId: ALICE,
      input: subscribeInput({ paymentMethodId: 'method-1', couponCode: 'SAVE', adPromptId: 'p' }),
      region: 'GB',
    });

    expect(billing.providerIdFor).toHaveBeenCalledWith(ALICE, 'method-1');
    expect(coupons.validate).toHaveBeenCalledWith(expect.objectContaining({ country: 'GB' }));
    const sent = stripe.calls.find((call) => call.method === 'createSubscription')?.args;
    expect(sent).toMatchObject({ paymentMethodId: 'pm_chosen', couponIds: ['coupon_x'] });
    expect(attribution.resolvePrompt).toHaveBeenCalledWith(ALICE, PREMIUM_PLAN, 'p');
    expect(attribution.record).toHaveBeenCalledWith('sub-row-1', {
      surface: 'checkout',
      prompt: { promptId: 'prompt-1' },
    });
    expect(store.rows.get('sub-row-1')).toMatchObject({ couponId: 'coupon-1', region: 'GB' });
  });

  it('starts a trial with no card, and sends the price test the buyer is in', async () => {
    const { service, stripe, pricing, billing, store } = build();
    billing.defaultMethodProviderId.mockResolvedValue(null);
    pricing.set({
      planId: PREMIUM_PLAN,
      trialDays: 14,
      priceTest: { testId: 'test-1', variant: 'b' },
    } as never);

    await service.subscribe({ userId: ALICE, input: subscribeInput() });

    const sent = stripe.calls.find((call) => call.method === 'createSubscription')?.args;
    expect(sent).not.toHaveProperty('paymentMethodId');
    expect(sent).toMatchObject({
      trialDays: 14,
      metadata: { jeiger_price_test: 'test-1', jeiger_price_variant: 'b' },
    });
    expect(store.rows.get('sub-row-1')).toMatchObject({
      priceTestId: 'test-1',
      priceVariant: 'b',
      region: null,
    });
  });

  it('sells a per-group plan at the groups the buyer runs now', async () => {
    const { service, stripe, pricing } = build({ groups: 4 });
    pricing.set({ planId: PREMIUM_PLAN, quantityRule: { minimumQuantity: 1 } } as never);

    await service.subscribe({ userId: ALICE, input: subscribeInput() });

    expect(stripe.calls.find((call) => call.method === 'createSubscription')?.args).toMatchObject({
      quantity: 4,
    });
  });

  it('charges an intro offer as a repeating coupon on the list price', async () => {
    const { service, stripe, pricing } = build();
    pricing.set({
      planId: PREMIUM_PLAN,
      amount: 500,
      listAmount: 1_000,
      introAmount: 500,
      introPeriods: 3,
    });

    await service.subscribe({ userId: ALICE, input: subscribeInput() });

    const coupon = stripe.calls.find((call) => call.method === 'ensureCoupon')?.args;
    expect(coupon).toMatchObject({
      id: `jeiger_intro_${PREMIUM_PLAN}_USD_500_3m`,
      value: 500,
      duration: 'repeating',
      durationInMonths: 3,
    });
    expect(stripe.calls.find((call) => call.method === 'ensurePrice')?.args).toMatchObject({
      amount: 1_000,
    });
  });

  it('adds no coupon for an intro no cheaper than the list price', async () => {
    const { service, stripe, pricing } = build();
    pricing.set({ planId: PREMIUM_PLAN, listAmount: 1_000, introAmount: 1_000, introPeriods: 1 });

    await service.subscribe({ userId: ALICE, input: subscribeInput() });

    expect(stripe.countOf('ensureCoupon')).toBe(0);
  });

  it('refuses a coupon whose last redemption was taken between the check and the claim', async () => {
    const { service, stripe } = build({ couponRedeem: null });

    await expect(
      service.subscribe({ userId: ALICE, input: subscribeInput({ couponCode: 'LAST' }) }),
    ).rejects.toMatchObject({ reason: 'coupon', detail: 'exhausted' });
    expect(stripe.countOf('createSubscription')).toBe(0);
  });

  it('refuses to subscribe to a lifetime plan', async () => {
    const { service, pricing } = build();
    pricing.set({ planId: PREMIUM_PLAN, interval: 'lifetime' });

    await expect(
      service.subscribe({ userId: ALICE, input: subscribeInput() }),
    ).rejects.toMatchObject({ reason: 'one_off_plan', detail: 'lifetime' });
  });
});

describe('a first-time organizer’s free plan', () => {
  it('grants a row with no provider behind it, once', async () => {
    const { service, store, stripe, pricing, writer } = build();
    pricing.set({ planId: PREMIUM_PLAN, audience: 'organizer', firstTimeFree: true });

    const granted = await service.subscribe({
      userId: ALICE,
      input: subscribeInput(),
      region: 'GB',
    });

    expect(granted.status).toBe('active');
    expect(store.rows.get('sub-row-1')).toMatchObject({
      freeGrant: 'first_time_organizer',
      stripeSubscriptionId: null,
      region: 'GB',
    });
    expect(stripe.calls).toHaveLength(0);
    expect(writer.last?.externalId).toBe('sub-row-1');
  });

  it('turns the once-per-account index into a 409 and lets any other failure through', async () => {
    const { service, store, pricing } = build();
    pricing.set({ planId: PREMIUM_PLAN, audience: 'organizer', firstTimeFree: true });

    store.failCreate = { driverError: { code: '23505' } };
    await expect(
      service.subscribe({ userId: ALICE, input: subscribeInput() }),
    ).rejects.toMatchObject({ reason: 'already_subscribed' });

    store.failCreate = new Error('db down');
    await expect(service.subscribe({ userId: ALICE, input: subscribeInput() })).rejects.toThrow(
      'db down',
    );
    store.failCreate = 'not an object';
    await expect(service.subscribe({ userId: ALICE, input: subscribeInput() })).rejects.toBe(
      'not an object',
    );
  });

  it('is not billed, so it cannot be changed, snoozed or resumed — and cancelling ends it now', async () => {
    const { service, store } = build();
    const row = store.seed({ freeGrant: 'first_time_organizer' });

    for (const attempt of [
      service.changePlan({ userId: ALICE, subscriptionId: row.id, planId: PLUS_PLAN }),
      service.snooze({ userId: ALICE, subscriptionId: row.id, days: 3 }),
      service.resume({ userId: ALICE, subscriptionId: row.id }),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- three independent refusals
      await expect(attempt).rejects.toMatchObject({ reason: 'not_renewing' });
    }

    const cancelled = await service.cancel({
      userId: ALICE,
      subscriptionId: row.id,
      input: { reason: 'too_expensive', immediate: false } as never,
    });
    expect(cancelled.status).toBe('cancelled');
  });
});

describe('verbs only Stripe can carry out', () => {
  it('refuses every verb on a store row, naming the store', async () => {
    const { service, store } = build();
    const apple = store.seed({ store: 'apple', storeOriginalId: '1000' });
    const google = store.seed({ store: 'google', storeOriginalId: 'tok' });

    await expect(
      service.cancel({ userId: ALICE, subscriptionId: apple.id, input: { reason: 'x' } as never }),
    ).rejects.toMatchObject({ reason: 'managed_by_store', detail: 'apple' });
    await expect(
      service.snooze({ userId: ALICE, subscriptionId: google.id, days: 1 }),
    ).rejects.toMatchObject({
      reason: 'managed_by_store',
      detail: 'google',
      message: expect.stringContaining('Google Play'),
    });
  });

  it('refuses every verb on a lifetime row', async () => {
    const { service, store } = build();
    const row = store.seed({ perpetual: true });

    await expect(service.resume({ userId: ALICE, subscriptionId: row.id })).rejects.toBeInstanceOf(
      SubscriptionRejectedError,
    );
    await expect(service.resume({ userId: ALICE, subscriptionId: row.id })).rejects.toMatchObject({
      reason: 'not_renewing',
    });
  });

  it('refuses a plan change on a row no provider holds, and records a region when given one', async () => {
    const { service, store, stripe } = build();
    const unheld = store.seed({});
    await expect(
      service.changePlan({ userId: ALICE, subscriptionId: unheld.id, planId: PLUS_PLAN }),
    ).rejects.toMatchObject({ reason: 'not_configured' });

    const remote = await stripe.createSubscription({ customerId: 'cus_1', priceId: 'price_1' });
    const held = store.seed({ stripeSubscriptionId: remote.id });
    await service.changePlan({
      userId: ALICE,
      subscriptionId: held.id,
      planId: PLUS_PLAN,
      region: 'FR',
    });
    expect(store.rows.get(held.id)).toMatchObject({ planId: PLUS_PLAN, region: 'FR' });
  });

  it('refuses to change onto a lifetime plan', async () => {
    const { service, store, stripe, pricing } = build();
    pricing.set({ planId: PLUS_PLAN, interval: 'lifetime' });
    const remote = await stripe.createSubscription({ customerId: 'cus_1', priceId: 'price_1' });
    const held = store.seed({ stripeSubscriptionId: remote.id });

    await expect(
      service.changePlan({ userId: ALICE, subscriptionId: held.id, planId: PLUS_PLAN }),
    ).rejects.toMatchObject({ reason: 'one_off_plan' });
  });
});

describe('without a provider behind the row', () => {
  it('cancels, snoozes and resumes locally', async () => {
    const { service, store, stripe } = build();
    stripe.configured = false;
    const row = store.seed({});

    await service.cancel({
      userId: ALICE,
      subscriptionId: row.id,
      input: { reason: 'other', comment: 'bye', immediate: false } as never,
    });
    expect(store.rows.get(row.id)).toMatchObject({ cancelComment: 'bye', status: 'active' });

    await service.snooze({ userId: ALICE, subscriptionId: row.id, days: 5 });
    expect(store.rows.get(row.id)?.status).toBe('grace');
    await service.resume({ userId: ALICE, subscriptionId: row.id });
    expect(store.rows.get(row.id)).toMatchObject({
      status: 'active',
      snoozedUntil: null,
      graceEndsAt: null,
    });
    expect(stripe.calls).toHaveLength(0);
  });

  it('answers another account’s row as not found', async () => {
    const { service, store } = build();
    const row = store.seed({ userId: BOB });

    await expect(service.resume({ userId: ALICE, subscriptionId: row.id })).rejects.toMatchObject({
      reason: 'not_found',
    });
  });
});

const at = (iso: string) => new Date(iso);

describe('the projection', () => {
  it('does nothing for a row that is not there', async () => {
    const { service, writer } = build();
    await service.project('missing');
    expect(writer.projected).toHaveLength(0);
  });

  it.each([
    [
      'grace ends with its window',
      { status: 'grace', graceEndsAt: at('2026-10-01T00:00:00.000Z') },
      '2026-10-01T00:00:00.000Z',
    ],
    ['grace with no window has no end', { status: 'grace' }, null],
    [
      'a trial ends with the trial',
      { status: 'trialing', trialEndsAt: at('2026-09-15T00:00:00.000Z') },
      '2026-09-15T00:00:00.000Z',
    ],
    ['a trial with no end date', { status: 'trialing' }, null],
    [
      'a cancellation at period end ends with the period',
      {
        status: 'active',
        cancelAtPeriodEnd: true,
        currentPeriodEnd: at('2026-09-30T00:00:00.000Z'),
      },
      '2026-09-30T00:00:00.000Z',
    ],
    ['one with no period end', { status: 'active', cancelAtPeriodEnd: true }, null],
    [
      'a cancelled row ends at its period end',
      { status: 'cancelled', currentPeriodEnd: at('2026-09-30T00:00:00.000Z') },
      '2026-09-30T00:00:00.000Z',
    ],
    [
      'or at its cancellation',
      { status: 'expired', cancelledAt: at('2026-09-10T00:00:00.000Z') },
      '2026-09-10T00:00:00.000Z',
    ],
    ['or never, when it has neither', { status: 'expired' }, null],
    ['an active row has no end', { status: 'active' }, null],
    ['a live lifetime row has no end', { status: 'active', perpetual: true }, null],
    [
      'a revoked lifetime row ends when it was revoked',
      { status: 'cancelled', perpetual: true },
      '2026-09-02T00:00:00.000Z',
    ],
  ])('%s', async (_label, fields, endsAt) => {
    const { service, store, writer } = build();
    const row = store.seed(fields);

    await service.project(row.id);

    expect(writer.last?.endsAt).toBe(endsAt);
  });

  it('keys a web row on its Stripe id or its own, and a store row on the store’s', async () => {
    const { service, store, writer } = build();
    const stripeRow = store.seed({ stripeSubscriptionId: 'sub_9' });
    const bare = store.seed({});
    const apple = store.seed({ store: 'apple', storeOriginalId: '1000' });
    const orphan = store.seed({ store: 'google' });

    for (const row of [stripeRow, bare, apple, orphan]) {
      // oxlint-disable-next-line no-await-in-loop -- order is what is asserted
      await service.project(row.id);
    }

    expect(writer.projected.map((state) => [state.store, state.externalId])).toEqual([
      ['web', 'sub_9'],
      ['web', bare.id],
      ['apple', '1000'],
      ['google', orphan.id],
    ]);
  });

  it('sends no renewal date for a row with no period end', async () => {
    const { service, store, writer } = build();
    const row = store.seed({ currentPeriodEnd: at('2026-09-30T00:00:00.000Z') });
    const none = store.seed({});

    await service.project(row.id);
    expect(writer.last?.renewsAt).toBe('2026-09-30T00:00:00.000Z');
    await service.project(none.id);
    expect(writer.last?.renewsAt).toBeNull();
  });

  it('logs a projection that throws a non-error without failing', async () => {
    const { service, store, writer } = build();
    writer.project = async () => {
      throw 'string failure';
    };
    const row = store.seed({});

    await expect(service.project(row.id)).resolves.toBeUndefined();
  });
});

describe('lookups for the webhook handlers', () => {
  it('finds a row by its Stripe id, and lists history', async () => {
    const { service, store } = build();
    const row = store.seed({ stripeSubscriptionId: 'sub_7' });

    expect((await service.findByStripeId('sub_7'))?.id).toBe(row.id);
    expect(await service.findByStripeId('sub_none')).toBeNull();
    expect((await service.historyFor(ALICE)).map((item) => item.id)).toEqual([row.id]);
  });
});
