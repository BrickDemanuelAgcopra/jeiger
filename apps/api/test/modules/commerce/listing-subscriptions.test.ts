/**
 * Plans bought for one listing (TASK-324 · `PLAN-4`, PRD §12 q867, q1513).
 *
 * An add-on is a subscription of its own, bought for a listing. What is under
 * test is the commerce half: which plans may be bought that way, that two
 * add-ons on one listing are two subscriptions and cancelling one leaves the
 * other, that the same add-on may be held on two listings but not twice on
 * one, and that the listing travels to the entitlement projection. The
 * database's half (the two unique indexes, the matrix's own SQL) is in
 * `entitlement.integration.test.ts` and `commerce.integration.test.ts`.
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

const SHOP = '55555555-5555-4555-8555-555555555555';
const OTHER_SHOP = '66666666-6666-4666-8666-666666666666';
const BRANDED = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ENHANCED = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const LIVE = new Set(['trialing', 'active', 'grace', 'past_due']);

class FakeStore {
  readonly rows = new Map<string, BillingSubscriptionRow>();
  private sequence = 0;

  async create(input: Record<string, unknown>): Promise<BillingSubscriptionRow> {
    this.sequence += 1;
    const row = {
      id: `sub-row-${this.sequence}`,
      store: 'web',
      storeOriginalId: null,
      autoRenew: true,
      dunningAttempt: 0,
      nextRetryAt: null,
      graceEndsAt: null,
      cancelAtPeriodEnd: false,
      cancelReason: null,
      cancelComment: null,
      cancelledAt: null,
      snoozedUntil: null,
      freeGrant: null,
      perpetual: false,
      createdAt: new Date(`2026-12-0${this.sequence}T00:00:00.000Z`),
      updatedAt: new Date('2026-12-09T00:00:00.000Z'),
      ...input,
    } as unknown as BillingSubscriptionRow;
    this.rows.set(row.id, row);
    return row;
  }
  private all() {
    return [...this.rows.values()];
  }
  async findById(id: string) {
    return this.rows.get(id) ?? null;
  }
  async findOwned(id: string, userId: string) {
    const row = this.rows.get(id);
    return row !== undefined && row.userId === userId ? row : null;
  }
  async findLive(userId: string, planId: string) {
    return (
      this.all().find(
        (row) =>
          row.userId === userId &&
          row.planId === planId &&
          row.businessId === null &&
          LIVE.has(row.status),
      ) ?? null
    );
  }
  async findLiveForListing(businessId: string, planId: string) {
    return (
      this.all().find(
        (row) => row.businessId === businessId && row.planId === planId && LIVE.has(row.status),
      ) ?? null
    );
  }
  async listLiveForListing(businessId: string) {
    return this.all()
      .filter((row) => row.businessId === businessId && LIVE.has(row.status))
      .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }
  async findForListing(id: string, businessId: string) {
    const row = this.rows.get(id);
    return row !== undefined && row.businessId === businessId ? row : null;
  }
  async patch(id: string, patch: Partial<BillingSubscriptionRow>) {
    const row = this.rows.get(id);
    if (row !== undefined) this.rows.set(id, { ...row, ...patch });
  }
}

function build(options: { addOns?: string[] | null } = {}) {
  const store = new FakeStore();
  const stripe = new FakeStripeGateway();
  const pricing = new FakePlanPricing()
    .set({ planId: PREMIUM_PLAN, name: 'Business Pro', audience: 'business', amount: 5_000 })
    .set({ planId: BRANDED, name: 'Branded profile', audience: 'business', amount: 900 })
    .set({ planId: ENHANCED, name: 'Enhanced profile', audience: 'business', amount: 1_900 })
    .set({ planId: PLUS_PLAN, name: 'Plus', audience: 'consumer', amount: 400 });
  const writer = new FakeSubscriptionWriter();
  const billing = {
    assertNotFrozen: vi.fn(async () => undefined),
    assertConfigured: vi.fn(() => undefined),
    ensureCustomer: vi.fn(async () => 'cus_1'),
    defaultMethodProviderId: vi.fn(async (): Promise<string | null> => 'pm_default'),
    providerIdFor: vi.fn(async (): Promise<string | null> => 'pm_chosen'),
  };
  const plans =
    options.addOns === null
      ? undefined
      : { listingAddOnPlanIds: vi.fn(async () => options.addOns ?? [BRANDED, ENHANCED]) };
  const service = new SubscriptionService(
    store as never,
    billing as never,
    { validate: vi.fn(), redeem: vi.fn() } as never,
    fakeConfig({ 'billing.snooze_max_days': 30, 'billing.proration_behavior': 'none' }),
    stripe,
    pricing,
    writer,
    organizerSeatsOver({
      store: store as never,
      config: fakeConfig(),
      stripe,
      pricing,
      groups: new FakeOrganizerGroups(),
    }),
    undefined,
    plans as never,
  );
  const add = (planId: string, businessId = SHOP, userId = ALICE) =>
    service.subscribe({ userId, businessId, input: { planId, surface: 'checkout' } as never });
  return { service, store, stripe, writer, add };
}

async function refusal(work: Promise<unknown>): Promise<SubscriptionRejectedError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof SubscriptionRejectedError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('adding a plan to one listing', () => {
  it('records the listing on the row, tells Stripe, and projects it for that listing', async () => {
    const { add, store, stripe, writer } = build();
    const created = await add(BRANDED);

    expect(store.rows.get(created.id)).toMatchObject({
      userId: ALICE,
      planId: BRANDED,
      businessId: SHOP,
    });
    expect(stripe.calls.find((call) => call.method === 'createSubscription')?.args).toMatchObject({
      metadata: { jeiger_business_id: SHOP, jeiger_plan_id: BRANDED },
    });
    expect(writer.projected.at(-1)).toMatchObject({ planId: BRANDED, businessId: SHOP });
  });

  it('holds two add-ons on one listing as two subscriptions, and cancelling one leaves the other', async () => {
    const { add, service, store } = build();
    const branded = await add(BRANDED);
    const enhanced = await add(ENHANCED);
    expect(branded.id).not.toBe(enhanced.id);

    const cancelled = await service.cancelForListing({
      businessId: SHOP,
      subscriptionId: branded.id,
      callerId: ALICE,
      input: { reason: 'not_using', immediate: true },
    });
    expect(cancelled).toMatchObject({ id: branded.id, status: 'cancelled' });
    expect(store.rows.get(enhanced.id)?.status).not.toBe('cancelled');

    const plans = await service.listingPlans(SHOP, ALICE);
    expect(plans.held.map((row) => row.planId)).toEqual([ENHANCED]);
    expect(plans.addOnPlanIds).toEqual([BRANDED, ENHANCED]);
  });

  it('refuses the same add-on twice on one listing, whoever pays, and allows it on another listing', async () => {
    const { add } = build();
    await add(BRANDED);
    expect((await refusal(add(BRANDED, SHOP, BOB))).reason).toBe('already_subscribed');
    await expect(add(BRANDED, OTHER_SHOP)).resolves.toMatchObject({ planId: BRANDED });
  });

  it('does not count an add-on as the account’s own plan, nor the other way round', async () => {
    const { add, service } = build({ addOns: [PREMIUM_PLAN] });
    // The account holds Business Pro itself…
    await service.subscribe({
      userId: ALICE,
      input: { planId: PREMIUM_PLAN, surface: 'checkout' } as never,
    });
    // …and may still add it to a listing, and the reverse.
    await expect(add(PREMIUM_PLAN)).resolves.toMatchObject({ planId: PREMIUM_PLAN });
    expect((await service.listingPlans(SHOP, ALICE)).held).toHaveLength(1);
  });

  it('refuses a base plan, a plan of another audience, and everything when add-ons cannot be read', async () => {
    const { add } = build();
    expect((await refusal(add(PREMIUM_PLAN))).reason).toBe('not_sellable');
    expect((await refusal(build({ addOns: [PLUS_PLAN] }).add(PLUS_PLAN))).reason).toBe(
      'not_sellable',
    );
    expect((await refusal(build({ addOns: null }).add(BRANDED))).reason).toBe('not_sellable');
  });

  it('never turns an add-on into another plan', async () => {
    const { add, service } = build();
    const branded = await add(BRANDED);
    const error = await refusal(
      service.changePlan({ userId: ALICE, subscriptionId: branded.id, planId: PREMIUM_PLAN }),
    );
    expect(error.reason).toBe('not_sellable');
  });
});

describe('a listing’s add-ons, read and cancelled by its billing members', () => {
  it('says which the caller pays for, and names no payer', async () => {
    const { add, service } = build();
    await add(BRANDED, SHOP, ALICE);
    const [mine] = (await service.listingPlans(SHOP, ALICE)).held;
    const [theirs] = (await service.listingPlans(SHOP, BOB)).held;
    expect(mine?.paidByCaller).toBe(true);
    expect(theirs?.paidByCaller).toBe(false);
    expect(Object.keys(theirs ?? {})).not.toContain('userId');
  });

  it('lets another member cancel it, and answers 404 for another listing’s', async () => {
    const { add, service, store } = build();
    const branded = await add(BRANDED, SHOP, ALICE);

    const elsewhere = await refusal(
      service.cancelForListing({
        businessId: OTHER_SHOP,
        subscriptionId: branded.id,
        callerId: BOB,
        input: { reason: 'not_using', immediate: true },
      }),
    );
    expect(elsewhere.reason).toBe('not_found');
    expect(store.rows.get(branded.id)?.status).not.toBe('cancelled');

    await service.cancelForListing({
      businessId: SHOP,
      subscriptionId: branded.id,
      callerId: BOB,
      input: { reason: 'too_expensive', immediate: true },
    });
    expect(store.rows.get(branded.id)).toMatchObject({
      status: 'cancelled',
      cancelReason: 'too_expensive',
    });
  });

  it('keeps an account subscription out of every listing’s list and beyond its cancel', async () => {
    const { service } = build();
    const own = await service.subscribe({
      userId: ALICE,
      input: { planId: PREMIUM_PLAN, surface: 'checkout' } as never,
    });
    expect((await service.listingPlans(SHOP, ALICE)).held).toEqual([]);
    expect(
      (
        await refusal(
          service.cancelForListing({
            businessId: SHOP,
            subscriptionId: own.id,
            callerId: ALICE,
            input: { reason: 'not_using', immediate: true },
          }),
        )
      ).reason,
    ).toBe('not_found');
  });
});
