/**
 * Remaining edges across commerce's smaller pieces: the wallet sweep's worker
 * and scheduler (P68), the lifetime routes on `/me` (TASK-092b), the coupon
 * rules a repeating discount adds (TASK-092c), the seat recount's skips and
 * the listener's group resolution (TASK-092f), and the admin ledger lists'
 * optional filters (P77).
 *
 * Every collaborator is a small fake; each test names the rule the source
 * states for that edge.
 */

import { ConflictException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import type { CouponRow } from '../../../src/modules/commerce/entities/commerce-ops.entity.js';
import { CouponService } from '../../../src/modules/commerce/coupons/coupon.service.js';
import { AdminLedgerController } from '../../../src/modules/commerce/finance/admin-ledger.controller.js';
import { OrganizerSeatsListener } from '../../../src/modules/commerce/subscriptions/organizer-seats.listener.js';
import {
  MeSubscriptionsController,
  mapSubscriptionError,
} from '../../../src/modules/commerce/subscriptions/me-subscriptions.controller.js';
import { SubscriptionRejectedError } from '../../../src/modules/commerce/subscriptions/subscription.service.js';
import {
  WALLET_SWEEP_JOB,
  WALLET_SWEEP_SCHEDULER_ID,
  WalletSweepProcessor,
  WalletSweepScheduler,
} from '../../../src/modules/commerce/wallet/wallet.jobs.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import {
  ALICE,
  BOB,
  FakeAudit,
  FakeOrganizerGroups,
  FakePlanPricing,
  FakeQueue,
  FakeStripeGateway,
  PREMIUM_PLAN,
  fakeConfig,
  fakeDataSource,
  organizerSeatsOver,
} from './support/commerce-fakes.js';

/*
 * ---------------------------------------------------------------- the wallet sweep
 */

function processor(settled: number, batch = 2) {
  const queues = new FakeQueue();
  const wallet = { settleDue: vi.fn(async () => settled) };
  const worker = new WalletSweepProcessor(
    queues as never,
    wallet as never,
    fakeConfig({ 'wallet.expiry_sweep_batch_size': batch }),
  );
  return { worker, queues, wallet };
}
const job = (name: string) => ({ name, data: undefined, attemptsMade: 0, opts: { attempts: 5 } });

describe('WalletSweepProcessor', () => {
  it('settles one batch and stops when it was not full', async () => {
    const { worker, queues, wallet } = processor(1);

    expect(await worker.process(job(WALLET_SWEEP_JOB) as never)).toEqual({
      processed: 1,
      more: false,
    });
    expect(wallet.settleDue).toHaveBeenCalledWith(expect.any(Date), 2);
    expect(queues.jobs).toEqual([]);
  });

  it('enqueues the next batch, once a minute, when this one was full', async () => {
    const { worker, queues } = processor(2);

    expect(await worker.process(job(WALLET_SWEEP_JOB) as never)).toEqual({
      processed: 2,
      more: true,
    });
    expect(queues.jobs[0]).toMatchObject({
      name: WALLET_SWEEP_JOB,
      id: expect.stringMatching(/^wallet-sweep:\d+$/u),
    });
  });

  it('fails a job name it does not know', async () => {
    const { worker } = processor(0);
    await expect(worker.process(job('wallet-bogus') as never)).rejects.toThrow(
      /unknown job name: wallet-bogus/u,
    );
  });
});

describe('WalletSweepScheduler', () => {
  it('upserts the sweep on the configured pattern, in UTC', async () => {
    const upsert = vi.fn(async () => undefined);
    const scheduler = new WalletSweepScheduler(
      { queueFor: () => ({ upsertJobScheduler: upsert }) } as never,
      fakeConfig({ 'wallet.expiry_sweep_cron': '*/15 * * * *' }),
    );

    await scheduler.onApplicationBootstrap();

    expect(upsert).toHaveBeenCalledWith(
      WALLET_SWEEP_SCHEDULER_ID,
      { pattern: '*/15 * * * *', tz: 'UTC' },
      { name: WALLET_SWEEP_JOB },
    );
  });

  it('never fails the boot', async () => {
    for (const failure of [new Error('redis down'), 'redis string']) {
      const scheduler = new WalletSweepScheduler(
        {
          queueFor: () => ({
            upsertJobScheduler: async () => {
              throw failure;
            },
          }),
        } as never,
        fakeConfig({ 'wallet.expiry_sweep_cron': '0 * * * *' }),
      );
      // oxlint-disable-next-line no-await-in-loop -- independent schedulers
      await expect(scheduler.onApplicationBootstrap()).resolves.toBeUndefined();
    }
  });
});

/*
 * ---------------------------------------------------------------- lifetime routes on /me
 */

function lifetimeRoutes(failure: unknown = null) {
  const lifetime = {
    purchase: vi.fn(async (_args: unknown) => {
      if (failure !== null) throw failure;
      return { transactionId: 't' };
    }),
    refund: vi.fn(async (_args: unknown) => {
      if (failure !== null) throw failure;
      return { id: 'sub_1', status: 'cancelled' };
    }),
  };
  return {
    controller: new MeSubscriptionsController({} as never, lifetime as never),
    lifetime,
  };
}

describe('/me lifetime routes', () => {
  const principal = { id: ALICE } as Principal;

  it('buys with every optional field it was given, and with none', async () => {
    const { controller: routes, lifetime } = lifetimeRoutes();

    await routes.buyLifetime(
      principal,
      { geo: { country: 'GB' }, headers: { 'idempotency-key': 'k' } },
      {
        planId: PREMIUM_PLAN,
        paymentMethodId: 'm1',
        surface: 'ad_prompt',
        adPromptId: 'p1',
      } as never,
    );
    await routes.buyLifetime(principal, {}, { planId: PREMIUM_PLAN } as never);

    expect(lifetime.purchase.mock.calls.map((call) => call[0])).toEqual([
      {
        userId: ALICE,
        request: {
          planId: PREMIUM_PLAN,
          paymentMethodId: 'm1',
          surface: 'ad_prompt',
          adPromptId: 'p1',
        },
        region: 'GB',
        idempotencyKey: 'lifetime:k',
      },
      { userId: ALICE, request: { planId: PREMIUM_PLAN, surface: 'checkout' } },
    ]);
  });

  it('refunds with the namespaced key, or none', async () => {
    const { controller: routes, lifetime } = lifetimeRoutes();

    await routes.refundLifetime(principal, { headers: { 'idempotency-key': 'r' } }, {
      id: 'sub_1',
    } as never);
    await routes.refundLifetime(principal, {}, { id: 'sub_1' } as never);

    expect(lifetime.refund.mock.calls.map((call) => call[0])).toEqual([
      { userId: ALICE, subscriptionId: 'sub_1', idempotencyKey: 'lifetime-refund:r' },
      { userId: ALICE, subscriptionId: 'sub_1' },
    ]);
  });

  it('maps a refusal on both routes', async () => {
    const closed = lifetimeRoutes(new SubscriptionRejectedError('window_closed', 'too late'));
    await expect(
      closed.controller.refundLifetime(principal, {}, { id: 'sub_1' } as never),
    ).rejects.toBeInstanceOf(ConflictException);

    const missing = lifetimeRoutes(new SubscriptionRejectedError('not_found', 'gone'));
    await expect(
      missing.controller.buyLifetime(principal, {}, { planId: PREMIUM_PLAN } as never),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('adds a detail to a conflict only when there is one', () => {
    const plain = mapSubscriptionError(
      new SubscriptionRejectedError('not_refundable', 'no'),
    ) as ConflictException;
    expect(plain.getResponse()).toEqual({ message: 'no', reason: 'not_refundable' });

    const detailed = mapSubscriptionError(
      new SubscriptionRejectedError('one_off_plan', 'once', 'lifetime'),
    ) as ConflictException;
    expect(detailed.getResponse()).toMatchObject({ detail: 'lifetime' });
  });
});

/*
 * ---------------------------------------------------------------- coupons
 */

function coupons(seed: Partial<CouponRow>[] = []) {
  const rows = seed.map(
    (overrides, index) =>
      ({
        id: `coupon-${index + 1}`,
        code: 'WELCOME',
        name: 'Welcome',
        kind: 'pct',
        value: 2_000,
        currency: null,
        duration: 'once',
        durationInPeriods: null,
        maxRedemptions: null,
        redeemedCount: 0,
        expiresAt: null,
        planIds: [],
        countries: [],
        active: true,
        stripeCouponId: null,
        updatedBy: null,
        createdAt: new Date('2026-09-01T00:00:00.000Z'),
        updatedAt: new Date('2026-09-01T00:00:00.000Z'),
        ...overrides,
      }) as CouponRow,
  );
  const cached: string[] = [];
  const store = {
    findByCode: async (code: string) => rows.find((row) => row.code === code) ?? null,
    hasRedeemed: async () => false,
    claim: async () => true,
    list: async () => rows,
    setStripeCouponId: async (_id: string, id: string) => {
      cached.push(id);
    },
  };
  const stripe = new FakeStripeGateway();
  const service = new CouponService(
    store as never,
    fakeDataSource(),
    new FakeAudit() as never,
    stripe,
  );
  return { service, stripe, cached, rows };
}

describe('coupons: repeating discounts and the Stripe mirror', () => {
  it('accepts an unexpired code, and a repeating one when no interval is named', async () => {
    const { service } = coupons([
      { code: 'LATER', expiresAt: new Date(Date.now() + 86_400_000) },
      { code: 'REPEAT', duration: 'repeating', durationInPeriods: 3 },
    ]);

    expect(
      (await service.validate({ code: 'LATER', userId: ALICE, planId: PREMIUM_PLAN })).ok,
    ).toBe(true);
    expect(
      (await service.validate({ code: 'REPEAT', userId: ALICE, planId: PREMIUM_PLAN })).ok,
    ).toBe(true);
    expect(
      await service.validate({
        code: 'REPEAT',
        userId: ALICE,
        planId: PREMIUM_PLAN,
        interval: 'weekly',
      }),
    ).toEqual({ ok: false, reason: 'wrong_interval' });
  });

  it('mirrors a repeating coupon per length in months, and nothing for an interval Stripe cannot count', async () => {
    const { service, stripe, rows } = coupons([
      { code: 'REPEAT', duration: 'repeating', durationInPeriods: null },
    ]);
    const check = await service.validate({ code: 'REPEAT', userId: ALICE, planId: PREMIUM_PLAN });
    if (!check.ok) throw new Error('expected a valid coupon');

    const monthly = await service.redeem({
      coupon: check.coupon,
      userId: ALICE,
      billingSubscriptionId: null,
      interval: 'monthly',
    });
    const weekly = await service.redeem({
      coupon: check.coupon,
      userId: BOB,
      billingSubscriptionId: null,
      interval: 'weekly',
    });

    expect(monthly).toEqual({ stripeCouponId: `jeiger_coupon_${rows[0]?.id}_1m` });
    expect(weekly).toEqual({ stripeCouponId: null });
    expect(stripe.countOf('ensureCoupon')).toBe(1);
  });

  it('reuses the cached mirror of a once coupon, and mirrors nothing without a provider', async () => {
    const { service, stripe, cached } = coupons([
      { code: 'CACHED', stripeCouponId: 'jeiger_coupon_cached' },
    ]);
    const check = await service.validate({ code: 'CACHED', userId: ALICE, planId: PREMIUM_PLAN });
    if (!check.ok) throw new Error('expected a valid coupon');
    const redeem = () =>
      service.redeem({
        coupon: check.coupon,
        userId: ALICE,
        billingSubscriptionId: null,
        interval: 'monthly',
      });

    expect(await redeem()).toEqual({ stripeCouponId: 'jeiger_coupon_cached' });
    expect(stripe.countOf('ensureCoupon')).toBe(0);
    expect(cached).toEqual([]);

    stripe.configured = false;
    expect(await redeem()).toEqual({ stripeCouponId: null });
  });

  it('lists every coupon in the wire shape', async () => {
    const { service } = coupons([{ code: 'A', expiresAt: new Date('2027-01-01T00:00:00.000Z') }]);

    expect(await service.list()).toEqual([
      expect.objectContaining({ code: 'A', expiresAt: '2027-01-01T00:00:00.000Z' }),
    ]);
  });
});

/*
 * ---------------------------------------------------------------- seats
 */

function seatsOver(rows: Record<string, unknown>[], options: { audience?: null } = {}) {
  const stripe = new FakeStripeGateway();
  const pricing = new FakePlanPricing().set({
    planId: PREMIUM_PLAN,
    audience: 'organizer',
    quantityRule: null,
  });
  const groups = new FakeOrganizerGroups();
  const patches: Record<string, unknown>[] = [];
  const store = {
    listFor: async (userId: string) => rows.filter((row) => row['userId'] === userId),
    listLiveAtStripe: async (userId: string) => rows.filter((row) => row['userId'] === userId),
    accountsLiveAtStripe: async (after: string | null, limit: number) =>
      [...new Set(rows.map((row) => row['userId'] as string))]
        .toSorted()
        .filter((user) => after === null || user > after)
        .slice(0, limit),
    patch: async (_id: string, patch: Record<string, unknown>) => {
      patches.push(patch);
    },
  };
  const seats = organizerSeatsOver({
    store: store as never,
    config: fakeConfig({ 'billing.proration_behavior': 'none' }),
    stripe,
    pricing,
    groups,
    ...(options.audience === null ? { audienceOf: async () => null } : {}),
  });
  return { seats, stripe, patches, groups };
}

describe('OrganizerSeatsService', () => {
  it('counts a held plan whose audience it cannot read as an organizer plan', async () => {
    const { seats } = seatsOver([{ userId: ALICE, planId: PREMIUM_PLAN }], { audience: null });

    expect(await seats.isFirstTimeOrganizer(ALICE)).toBe(false);
    expect(await seats.isFirstTimeOrganizer(BOB)).toBe(true);
  });

  it('skips a row whose plan is unknown or that Stripe does not hold, and one billed per account', async () => {
    const { seats, stripe } = seatsOver([
      {
        id: 'r1',
        userId: ALICE,
        planId: 'unknown-plan',
        stripeSubscriptionId: 'sub_1',
        quantity: 1,
      },
      { id: 'r2', userId: ALICE, planId: PREMIUM_PLAN, stripeSubscriptionId: null, quantity: 1 },
      { id: 'r3', userId: ALICE, planId: PREMIUM_PLAN, stripeSubscriptionId: 'sub_3', quantity: 1 },
    ]);

    expect(await seats.recount(ALICE)).toEqual({ userId: ALICE, changed: 0, groups: null });
    expect(stripe.countOf('setSubscriptionQuantity')).toBe(0);
  });

  it('brings a per-account row back to one without reading the group count', async () => {
    const { seats, stripe, patches, groups } = seatsOver([
      { id: 'r1', userId: ALICE, planId: PREMIUM_PLAN, stripeSubscriptionId: 'sub_1', quantity: 3 },
    ]);
    await stripe.createSubscription({ customerId: 'cus', priceId: 'p' });
    stripe.subscriptions.set('sub_1', { ...[...stripe.subscriptions.values()][0]!, id: 'sub_1' });

    const outcome = await seats.recount(ALICE);

    expect(outcome).toEqual({ userId: ALICE, changed: 1, groups: null });
    expect(patches).toEqual([{ quantity: 1 }]);
    expect(groups.reads).toEqual([]);
  });

  it('keeps sweeping past an account whose recount threw a non-error', async () => {
    const { seats, stripe } = seatsOver([
      { id: 'r1', userId: ALICE, planId: PREMIUM_PLAN, stripeSubscriptionId: 'sub_1', quantity: 3 },
    ]);
    stripe.setSubscriptionQuantity = async () => {
      throw 'stripe string';
    };

    expect(await seats.sweep(1)).toEqual({ accounts: 1, failed: 1 });
  });
});

function listener(organizer: string | null) {
  const recount = vi.fn(async () => undefined);
  const groups = { primaryOrganizerOf: vi.fn(async () => organizer) };
  return {
    handler: new OrganizerSeatsListener({ recount } as never, groups as never),
    recount,
    groups,
  };
}
const envelope = (payload: unknown, subject?: { type: string; id: string }) =>
  ({
    id: 'e1',
    name: 'group.updated',
    payload,
    ...(subject === undefined ? {} : { subject }),
  }) as never;

describe('OrganizerSeatsListener', () => {
  it('ignores an envelope with no payload or a change that moves no count', async () => {
    const { handler, groups } = listener(ALICE);

    await handler.onGroupUpdated(envelope(undefined));
    await handler.onGroupUpdated(envelope({ change: 'description' }));

    expect(groups.primaryOrganizerOf).not.toHaveBeenCalled();
  });

  it('takes the group from the subject when the payload names none', async () => {
    const { handler, groups, recount } = listener(ALICE);

    await handler.onGroupUpdated(envelope({ change: 'status' }, { type: 'group', id: 'g1' }));

    expect(groups.primaryOrganizerOf).toHaveBeenCalledWith('g1');
    expect(recount).toHaveBeenCalledWith(ALICE);
  });

  it('ignores an envelope that names no group at all', async () => {
    const { handler, groups } = listener(ALICE);

    await handler.onGroupUpdated(envelope({ change: 'status' }, { type: 'event', id: 'x' }));
    await handler.onGroupUpdated(envelope({ change: 'status' }));

    expect(groups.primaryOrganizerOf).not.toHaveBeenCalled();
  });
});

/*
 * ---------------------------------------------------------------- admin ledger lists
 */

describe('AdminLedgerController filters', () => {
  const at = new Date('2026-09-01T00:00:00.000Z');

  it('filters transactions by status only when asked, with the default page', async () => {
    const findAndCount = vi.fn(async (_options: unknown) => [[], 0]);
    const controller = new AdminLedgerController({ findAndCount } as never, {} as never);

    await controller.list({ type: 'refund' } as never);
    await controller.list({ type: 'refund', status: 'failed', limit: 5, offset: 10 } as never);

    expect(findAndCount.mock.calls.map((call) => call[0])).toEqual([
      { where: { type: 'refund' }, order: { createdAt: 'DESC' }, take: 50, skip: 0 },
      {
        where: { type: 'refund', status: 'failed' },
        order: { createdAt: 'DESC' },
        take: 5,
        skip: 10,
      },
    ]);
  });

  it('lists disputes with no charge lookup when none names a charge, and nulls for a missing one', async () => {
    const find = vi.fn(async () => []);
    const dispute = (transactionId: string | null) => ({
      id: `d-${transactionId ?? 'orphan'}`,
      transactionId,
      stripeDisputeId: 'dp',
      amount: '400',
      currency: 'GBP',
      reason: 'fraudulent',
      status: 'lost',
      evidenceDueAt: null,
      createdAt: at,
      updatedAt: at,
    });
    const orphans = new AdminLedgerController(
      { find } as never,
      { findAndCount: async () => [[dispute(null)], 1] } as never,
    );
    const orphanList = await orphans.listDisputes({ status: 'lost', limit: 1, offset: 0 } as never);
    expect(find).not.toHaveBeenCalled();
    expect(orphanList.items[0]).toMatchObject({
      amount: 400,
      transactionType: null,
      eventId: null,
      giftId: null,
    });

    const missing = new AdminLedgerController(
      { find } as never,
      { findAndCount: async () => [[dispute('gone')], 1] } as never,
    );
    expect((await missing.listDisputes({} as never)).items[0]).toMatchObject({
      transactionId: 'gone',
      transactionType: null,
    });
  });
});
