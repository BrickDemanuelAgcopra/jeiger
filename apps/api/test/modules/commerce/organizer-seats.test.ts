/**
 * TASK-092f · per-group Pro pricing and free-Starter eligibility, against the
 * fakes: the quantity a subscription is sold and changed at, the recount a
 * group change triggers (and its convergence when the count moves under it),
 * the free grant, and the listener and job that drive the recount.
 */

import type { Job } from 'bullmq';
import { BillingSubscriptionSchema, type DomainEventEnvelope } from '@jeiger/contracts';
import { describe, expect, it, vi } from 'vitest';

import type { BillingSubscriptionRow } from '../../../src/modules/commerce/entities/billing.entity.js';
import { DunningProcessor } from '../../../src/modules/commerce/subscriptions/dunning.processor.js';
import { ORGANIZER_SEAT_SWEEP_JOB } from '../../../src/modules/commerce/subscriptions/organizer-seats.jobs.js';
import { OrganizerSeatsListener } from '../../../src/modules/commerce/subscriptions/organizer-seats.listener.js';
import type { OrganizerSeatsService } from '../../../src/modules/commerce/subscriptions/organizer-seats.service.js';
import {
  SubscriptionRejectedError,
  SubscriptionService,
} from '../../../src/modules/commerce/subscriptions/subscription.service.js';
import {
  toBillingSubscription,
  type SubscriptionStore,
} from '../../../src/modules/commerce/subscriptions/subscription.store.js';
import {
  FakeOrganizerGroups,
  FakePlanPricing,
  FakeStripeGateway,
  FakeSubscriptionWriter,
  fakeConfig,
  organizerSeatsOver,
} from './support/commerce-fakes.js';

const ORGANIZER = '92f92f92-aaaa-4aaa-8aaa-000000000001';
const OTHER = '92f92f92-aaaa-4aaa-8aaa-000000000002';
const STARTER = '92f92f92-bbbb-4bbb-8bbb-000000000001';
const PRO = '92f92f92-bbbb-4bbb-8bbb-000000000002';
const STANDARD = '92f92f92-bbbb-4bbb-8bbb-000000000003';
const LIVE = new Set(['trialing', 'active', 'grace', 'past_due']);

/** An in-memory `SubscriptionStore` with the reads the recount and the free grant use. */
class FakeStore {
  readonly rows = new Map<string, BillingSubscriptionRow>();
  private sequence = 0;

  async create(input: Record<string, unknown>): Promise<BillingSubscriptionRow> {
    if (
      input['freeGrant'] != null &&
      [...this.rows.values()].some(
        (row) => row.userId === input['userId'] && row.freeGrant === input['freeGrant'],
      )
    ) {
      // `billing_subscriptions_free_grant_once`.
      throw Object.assign(new Error('duplicate key'), { code: '23505' });
    }
    this.sequence += 1;
    const row = {
      id: `92f92f92-cccc-4ccc-8ccc-${String(this.sequence).padStart(12, '0')}`,
      store: 'web',
      storeOriginalId: null,
      storeProductId: null,
      storeEnvironment: null,
      storeStateAt: null,
      autoRenew: true,
      perpetual: false,
      purchaseTransactionId: null,
      dunningAttempt: 0,
      nextRetryAt: null,
      graceEndsAt: null,
      cancelAtPeriodEnd: false,
      cancelReason: null,
      cancelComment: null,
      cancelledAt: null,
      snoozedUntil: null,
      couponId: null,
      quantity: 1,
      freeGrant: null,
      priceRowId: null,
      priceTestId: null,
      priceVariant: null,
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

  async findLive(userId: string, planId: string) {
    return (
      [...this.rows.values()].find(
        (row) => row.userId === userId && row.planId === planId && LIVE.has(row.status),
      ) ?? null
    );
  }

  async listFor(userId: string) {
    return [...this.rows.values()].filter((row) => row.userId === userId);
  }

  async listLiveAtStripe(userId: string) {
    return [...this.rows.values()].filter(
      (row) =>
        row.userId === userId &&
        LIVE.has(row.status) &&
        row.stripeSubscriptionId !== null &&
        !row.perpetual,
    );
  }

  async accountsLiveAtStripe(after: string | null, limit: number) {
    const users = [
      ...new Set(
        [...this.rows.values()]
          .filter((row) => LIVE.has(row.status) && row.stripeSubscriptionId !== null)
          .map((row) => row.userId),
      ),
    ].toSorted();
    return users.filter((user) => after === null || user > after).slice(0, limit);
  }

  async patch(id: string, patch: Partial<BillingSubscriptionRow>) {
    const row = this.rows.get(id);
    if (row !== undefined) this.rows.set(id, { ...row, ...patch });
  }
}

function build() {
  const store = new FakeStore();
  const stripe = new FakeStripeGateway();
  const pricing = new FakePlanPricing()
    .set({
      planId: STARTER,
      name: 'Starter',
      audience: 'organizer',
      amount: 900,
      listAmount: 900,
      firstTimeFree: true,
    })
    .set({
      planId: PRO,
      name: 'Pro',
      audience: 'organizer',
      amount: 1_500,
      listAmount: 1_500,
      quantityRule: { model: 'per_group', minimumQuantity: 1 },
    })
    .set({ planId: STANDARD, name: 'Standard', audience: 'organizer', amount: 1_200 });
  const groups = new FakeOrganizerGroups();
  const config = fakeConfig();
  const writer = new FakeSubscriptionWriter();
  const seats = organizerSeatsOver({
    store: store as unknown as SubscriptionStore,
    config,
    stripe,
    pricing,
    groups,
  });
  const billing = {
    assertNotFrozen: vi.fn(async () => undefined),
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
  const service = new SubscriptionService(
    store as never,
    billing as never,
    { validate: vi.fn() } as never,
    config,
    stripe,
    pricing,
    writer,
    seats,
  );
  return { store, stripe, pricing, groups, seats, service, writer, billing };
}

const callsOf = (stripe: FakeStripeGateway, method: string) =>
  stripe.calls.filter((call) => call.method === method);

describe('a per-group plan is sold and changed at the group count', () => {
  it('subscribes at the groups the organizer runs', async () => {
    const { service, stripe, groups } = build();
    groups.counts.set(ORGANIZER, 3);

    const sold = await service.subscribe({
      userId: ORGANIZER,
      input: { planId: PRO, surface: 'checkout' },
    });

    expect(callsOf(stripe, 'createSubscription')[0]?.args).toMatchObject({ quantity: 3 });
    expect(stripe.quantities.get(sold.stripeSubscriptionId ?? '')).toBe(3);
    expect(sold.quantity).toBe(3);
    expect(BillingSubscriptionSchema.parse(sold)).toEqual(sold);
  });

  it('bills the minimum when the organizer runs no live group yet', async () => {
    const { service, stripe } = build();
    const sold = await service.subscribe({
      userId: ORGANIZER,
      input: { planId: PRO, surface: 'checkout' },
    });
    expect(sold.quantity).toBe(1);
    // A quantity of one is Stripe's default and is not sent.
    expect(callsOf(stripe, 'createSubscription')[0]?.args).not.toHaveProperty('quantity');
  });

  it('always sends the quantity on a plan change, because Stripe resets it to 1', async () => {
    const { service, stripe, groups } = build();
    groups.counts.set(ORGANIZER, 4);
    const standard = await service.subscribe({
      userId: ORGANIZER,
      input: { planId: STANDARD, surface: 'checkout' },
    });

    const pro = await service.changePlan({
      userId: ORGANIZER,
      subscriptionId: standard.id,
      planId: PRO,
    });
    expect(callsOf(stripe, 'changeSubscription')[0]?.args).toMatchObject({ quantity: 4 });
    expect(pro.quantity).toBe(4);

    const back = await service.changePlan({
      userId: ORGANIZER,
      subscriptionId: standard.id,
      planId: STANDARD,
    });
    expect(callsOf(stripe, 'changeSubscription')[1]?.args).toMatchObject({ quantity: 1 });
    expect(back.quantity).toBe(1);
  });
});

describe('OrganizerSeatsService.recount', () => {
  it('moves the Stripe quantity and the row to the new count, and does nothing when it matches', async () => {
    const { service, stripe, groups, seats, store } = build();
    groups.counts.set(ORGANIZER, 2);
    const sold = await service.subscribe({
      userId: ORGANIZER,
      input: { planId: PRO, surface: 'checkout' },
    });

    groups.counts.set(ORGANIZER, 5);
    expect(await seats.recount(ORGANIZER)).toEqual({ userId: ORGANIZER, changed: 1, groups: 5 });
    expect(callsOf(stripe, 'setSubscriptionQuantity')[0]?.args).toEqual({
      subscriptionId: sold.stripeSubscriptionId,
      quantity: 5,
      prorationBehavior: 'create_prorations',
    });
    expect((await store.findById(sold.id))?.quantity).toBe(5);

    expect(await seats.recount(ORGANIZER)).toMatchObject({ changed: 0 });
    expect(callsOf(stripe, 'setSubscriptionQuantity')).toHaveLength(1);
  });

  it('goes down as well as up, never below the minimum', async () => {
    const { service, groups, seats, store } = build();
    groups.counts.set(ORGANIZER, 3);
    const sold = await service.subscribe({
      userId: ORGANIZER,
      input: { planId: PRO, surface: 'checkout' },
    });

    groups.counts.set(ORGANIZER, 0);
    await seats.recount(ORGANIZER);
    expect((await store.findById(sold.id))?.quantity).toBe(1);
  });

  it('converges when the count moves while it is writing', async () => {
    const { service, stripe, groups, seats, store } = build();
    groups.counts.set(ORGANIZER, 1);
    const sold = await service.subscribe({
      userId: ORGANIZER,
      input: { planId: PRO, surface: 'checkout' },
    });

    // A group is approved at the moment the first write reaches Stripe.
    groups.counts.set(ORGANIZER, 2);
    const original = stripe.setSubscriptionQuantity.bind(stripe);
    let first = true;
    vi.spyOn(stripe, 'setSubscriptionQuantity').mockImplementation(async (args) => {
      const answer = await original(args);
      if (first) {
        first = false;
        groups.counts.set(ORGANIZER, 3);
      }
      return answer;
    });

    const outcome = await seats.recount(ORGANIZER);

    expect(outcome).toMatchObject({ changed: 2, groups: 3 });
    expect(stripe.quantities.get(sold.stripeSubscriptionId ?? '')).toBe(3);
    expect((await store.findById(sold.id))?.quantity).toBe(3);
  });

  it('leaves the row alone and throws when Stripe refuses', async () => {
    const { service, stripe, groups, seats, store } = build();
    const sold = await service.subscribe({
      userId: ORGANIZER,
      input: { planId: PRO, surface: 'checkout' },
    });
    groups.counts.set(ORGANIZER, 4);
    stripe.failNextQuantity = true;

    await expect(seats.recount(ORGANIZER)).rejects.toMatchObject({ name: 'StripeCallError' });
    expect((await store.findById(sold.id))?.quantity).toBe(1);
  });

  it('throws without touching Stripe when the count cannot be read — never bills zero', async () => {
    const { service, stripe, groups, seats, store } = build();
    groups.counts.set(ORGANIZER, 4);
    const sold = await service.subscribe({
      userId: ORGANIZER,
      input: { planId: PRO, surface: 'checkout' },
    });
    groups.failing = true;

    await expect(seats.recount(ORGANIZER)).rejects.toThrow('groups unavailable');
    expect(callsOf(stripe, 'setSubscriptionQuantity')).toHaveLength(0);
    expect((await store.findById(sold.id))?.quantity).toBe(4);
  });

  it('keeps billing per group on a plan that has since been taken off sale', async () => {
    const { service, groups, seats, store, pricing } = build();
    const sold = await service.subscribe({
      userId: ORGANIZER,
      input: { planId: PRO, surface: 'checkout' },
    });
    vi.spyOn(pricing, 'priceFor').mockResolvedValue(null); // retired: not sellable
    groups.counts.set(ORGANIZER, 6);

    await seats.recount(ORGANIZER);
    expect((await store.findById(sold.id))?.quantity).toBe(6);
  });

  it('does nothing without a payment provider', async () => {
    const { service, stripe, groups, seats } = build();
    await service.subscribe({ userId: ORGANIZER, input: { planId: PRO, surface: 'checkout' } });
    groups.counts.set(ORGANIZER, 4);
    stripe.configured = false;
    expect(await seats.recount(ORGANIZER)).toEqual({ userId: ORGANIZER, changed: 0, groups: null });
  });

  it('sweeps every account a page at a time and carries on past a failure', async () => {
    const { service, groups, seats, stripe } = build();
    groups.counts.set(ORGANIZER, 2);
    await service.subscribe({ userId: ORGANIZER, input: { planId: PRO, surface: 'checkout' } });
    await service.subscribe({ userId: OTHER, input: { planId: PRO, surface: 'checkout' } });
    groups.counts.set(ORGANIZER, 3);
    groups.counts.set(OTHER, 2);
    stripe.failNextQuantity = true; // the first account's write fails

    expect(await seats.sweep(1)).toEqual({ accounts: 2, failed: 1 });
    expect(await seats.sweep(1)).toEqual({ accounts: 2, failed: 0 });
    expect(await seats.recount(ORGANIZER)).toMatchObject({ changed: 0 });
    expect(await seats.recount(OTHER)).toMatchObject({ changed: 0 });
  });
});

describe('free Starter for a first-time organizer (q813, q814)', () => {
  it('grants it with no payment provider, no card and no Stripe call', async () => {
    const { service, stripe, writer, billing } = build();
    stripe.configured = false;

    const granted = await service.subscribe({
      userId: ORGANIZER,
      input: { planId: STARTER, surface: 'checkout' },
    });

    expect(granted).toMatchObject({
      status: 'active',
      freeGrant: 'first_time_organizer',
      stripeSubscriptionId: null,
      currentPeriodEnd: null,
      quantity: 1,
    });
    expect(BillingSubscriptionSchema.parse(granted)).toEqual(granted);
    expect(stripe.calls).toEqual([]);
    expect(billing.assertConfigured).not.toHaveBeenCalled();
    expect(writer.projected.at(-1)).toMatchObject({
      planId: STARTER,
      status: 'active',
      renewsAt: null,
    });
  });

  it('charges an organizer who has held an organizer plan before', async () => {
    const { service, stripe } = build();
    const first = await service.subscribe({
      userId: ORGANIZER,
      input: { planId: STANDARD, surface: 'checkout' },
    });
    await service.cancel({
      userId: ORGANIZER,
      subscriptionId: first.id,
      input: { reason: 'too_expensive', immediate: true },
    });

    const starter = await service.subscribe({
      userId: ORGANIZER,
      input: { planId: STARTER, surface: 'checkout' },
    });

    expect(starter.freeGrant).toBeNull();
    expect(starter.stripeSubscriptionId).not.toBeNull();
    expect(callsOf(stripe, 'createSubscription')).toHaveLength(2);
  });

  it('takes the grant once: a second attempt after cancelling pays', async () => {
    const { service } = build();
    const free = await service.subscribe({
      userId: ORGANIZER,
      input: { planId: STARTER, surface: 'checkout' },
    });
    const cancelled = await service.cancel({
      userId: ORGANIZER,
      subscriptionId: free.id,
      input: { reason: 'too_expensive', immediate: false },
    });
    // A free row has no period to run to the end of: cancelling ends it now.
    expect(cancelled.status).toBe('cancelled');

    const again = await service.subscribe({
      userId: ORGANIZER,
      input: { planId: STARTER, surface: 'checkout' },
    });
    expect(again.freeGrant).toBeNull();
  });

  it('refuses a racing second grant as a 409, not a database error', async () => {
    const { service, store } = build();
    vi.spyOn(store, 'listFor').mockResolvedValue([]); // both tabs saw a first-timer
    await service.subscribe({ userId: ORGANIZER, input: { planId: STARTER, surface: 'checkout' } });
    await store.patch([...store.rows.keys()][0] ?? '', { status: 'cancelled' });

    await expect(
      service.subscribe({ userId: ORGANIZER, input: { planId: STARTER, surface: 'checkout' } }),
    ).rejects.toMatchObject({ reason: 'already_subscribed' });
  });

  it('cannot be paused, resumed or re-priced', async () => {
    const { service } = build();
    const free = await service.subscribe({
      userId: ORGANIZER,
      input: { planId: STARTER, surface: 'checkout' },
    });
    const refusal = { reason: 'not_renewing' };
    await expect(
      service.snooze({ userId: ORGANIZER, subscriptionId: free.id, days: 7 }),
    ).rejects.toMatchObject(refusal);
    await expect(
      service.resume({ userId: ORGANIZER, subscriptionId: free.id }),
    ).rejects.toMatchObject(refusal);
    await expect(
      service.changePlan({ userId: ORGANIZER, subscriptionId: free.id, planId: PRO }),
    ).rejects.toMatchObject(refusal);
  });

  it('is never re-quantified by a recount', async () => {
    const { service, stripe, groups, seats } = build();
    await service.subscribe({ userId: ORGANIZER, input: { planId: STARTER, surface: 'checkout' } });
    groups.counts.set(ORGANIZER, 9);
    expect(await seats.recount(ORGANIZER)).toMatchObject({ changed: 0 });
    expect(stripe.calls).toEqual([]);
  });
});

/** A `group.updated` envelope as `GroupEvents` publishes it. */
function envelope(payload: Record<string, unknown>): DomainEventEnvelope {
  return {
    id: 'evt-1',
    name: 'group.updated',
    subject: { type: 'group', id: 'group-1' },
    payload,
  } as unknown as DomainEventEnvelope;
}

describe('what drives a recount', () => {
  function listener() {
    const recount = vi.fn(async () => ({ userId: ORGANIZER, changed: 0, groups: 0 }));
    const groups = new FakeOrganizerGroups();
    groups.organizers.set('group-1', ORGANIZER);
    const subject = new OrganizerSeatsListener(
      { recount } as unknown as OrganizerSeatsService,
      groups,
    );
    return { subject, recount };
  }

  it.each(['group', 'status', 'organizers'])(
    'recounts the organizer on a %s change',
    async (change) => {
      const { subject, recount } = listener();
      await subject.onGroupUpdated(envelope({ groupId: 'group-1', change }));
      expect(recount).toHaveBeenCalledWith(ORGANIZER);
    },
  );

  it.each(['membership', 'topics', 'privacy', 'branding'])(
    'ignores a %s change',
    async (change) => {
      const { subject, recount } = listener();
      await subject.onGroupUpdated(envelope({ groupId: 'group-1', change }));
      expect(recount).not.toHaveBeenCalled();
    },
  );

  it('ignores a group nobody runs, and rethrows a failed recount for redelivery', async () => {
    const { subject, recount } = listener();
    await subject.onGroupUpdated(envelope({ groupId: 'gone', change: 'status' }));
    expect(recount).not.toHaveBeenCalled();

    recount.mockRejectedValueOnce(new Error('stripe down'));
    await expect(
      subject.onGroupUpdated(envelope({ groupId: 'group-1', change: 'status' })),
    ).rejects.toThrow('stripe down');
  });

  it('runs the sweep on the billing queue and fails a job name it does not know', async () => {
    const sweep = vi.fn(async () => ({ accounts: 0, failed: 0 }));
    const processor = new DunningProcessor(
      {} as never,
      { retry: vi.fn() } as never,
      { sweep } as unknown as OrganizerSeatsService,
    );
    const handle = (name: string) =>
      processor['handle']({ name, data: undefined } as unknown as Job<never>);

    await handle(ORGANIZER_SEAT_SWEEP_JOB);
    expect(sweep).toHaveBeenCalledOnce();
    await expect(handle('mystery')).rejects.toThrow('unknown job name');
  });
});

describe('the row as the wire states it', () => {
  it('carries the quantity and the free grant', async () => {
    const { store } = build();
    const row = await store.create({
      userId: ORGANIZER,
      planId: PRO,
      status: 'active',
      stripeSubscriptionId: 'sub_x',
      stripeCustomerId: 'cus_x',
      currentPeriodStart: null,
      currentPeriodEnd: null,
      trialEndsAt: null,
      currency: 'USD',
      region: null,
      quantity: 7,
    });
    expect(toBillingSubscription(row)).toMatchObject({ quantity: 7, freeGrant: null });
  });
});
