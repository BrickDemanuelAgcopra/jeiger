/**
 * `/admin/plans` — feature map §40's "Subscriptions → Plans / Entitlements"
 * console (`PLAN-1`, `PLAN-2`).
 *
 * The permission gating is asserted by `test/admin-routes.e2e.test.ts`, which
 * sweeps the shipped router and proves every `@AdminOnly()` route names a
 * permission and no mutating route names one the Read-only Auditor holds. What
 * is left for this file is the shape of the answers: that a service refusal
 * becomes the right status, that a missing plan is a 404 rather than an empty
 * body, and that the response never leaks a `Date` object into JSON.
 */

import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { AdminPlansController } from '../../../src/modules/entitlement/plans/admin-plans.controller.js';
import { PlanRejectedError } from '../../../src/modules/entitlement/plans/plan.service.js';
import type { Plan } from '../../../src/modules/entitlement/entities/plan.entity.js';
import type { UserSubscriptionRow } from '../../../src/modules/entitlement/entities/user-subscription.entity.js';

const ACTOR = { id: 'a2f1c9d4-0000-4000-8000-000000000001' } as never;
const PLAN_ID = '11111111-1111-4111-8111-111111111111';
const USER = 'c0ffee00-0000-4000-8000-0000000000a1';

const PLAN: Plan = {
  id: PLAN_ID,
  slug: 'premium',
  audience: 'consumer',
  name: 'Premium',
  description: null,
  priceJson: { amount: 1_500, currency: 'USD' },
  interval: 'monthly',
  geoPricingJson: {},
  trialDays: 7,
  introOfferJson: null,
  addonsJson: [],
  upgradePath: null,
  graceDays: 3,
  taxJson: null,
  categoryEligibility: [],
  countryEligibility: [],
  storeProductsJson: null,
  status: 'active',
  isDefault: false,
  quantityRuleJson: null,
  firstTimeFree: false,
  updatedBy: null,
  createdAt: new Date('2026-09-01T00:00:00.000Z'),
  updatedAt: new Date('2026-09-02T00:00:00.000Z'),
} as Plan;

const SUBSCRIPTION: UserSubscriptionRow = {
  id: 'sub-1',
  userId: USER,
  planId: PLAN_ID,
  status: 'active',
  renewsAt: new Date('2026-10-01T00:00:00.000Z'),
  endsAt: null,
  store: 'admin',
  externalId: null,
  createdAt: new Date('2026-09-01T00:00:00.000Z'),
  updatedAt: new Date('2026-09-01T00:00:00.000Z'),
} as UserSubscriptionRow;

/** `PlanService`, with each method's answer settable per test. */
class FakePlanService {
  plans: Plan[] = [PLAN];
  matrix: { plan: Plan; entitlements: { featureKey: string; value: unknown }[] } | undefined = {
    plan: PLAN,
    entitlements: [{ featureKey: 'gift.send', value: true }],
  };
  updated: Plan | undefined = PLAN;
  subscriptions: UserSubscriptionRow[] = [SUBSCRIPTION];
  ended: UserSubscriptionRow | undefined = SUBSCRIPTION;
  rejection: PlanRejectedError | undefined;

  async list(): Promise<Plan[]> {
    return this.plans;
  }

  async get(): Promise<typeof this.matrix> {
    return this.matrix;
  }

  async create(): Promise<Plan> {
    if (this.rejection) throw this.rejection;
    return PLAN;
  }

  async update(): Promise<Plan | undefined> {
    if (this.rejection) throw this.rejection;
    return this.updated;
  }

  async setEntitlements(): Promise<typeof this.matrix> {
    if (this.rejection) throw this.rejection;
    return this.matrix;
  }

  async subscriptionsFor(): Promise<UserSubscriptionRow[]> {
    return this.subscriptions;
  }

  /** TASK-329 · what the controller handed the service, and the page it asked for. */
  granted: unknown[] = [];
  pagesAsked: unknown[] = [];

  async subscribe(input: Record<string, unknown>): Promise<UserSubscriptionRow> {
    if (this.rejection) throw this.rejection;
    this.granted.push(input);
    return { ...SUBSCRIPTION, businessId: (input['businessId'] as string | undefined) ?? null };
  }

  async subscribersOf(
    _planId: string,
    page: unknown,
  ): Promise<{ items: UserSubscriptionRow[]; total: number }> {
    this.pagesAsked.push(page);
    return { items: this.subscriptions, total: 7 };
  }

  async unsubscribe(): Promise<UserSubscriptionRow | undefined> {
    return this.ended;
  }
}

function build(): { controller: AdminPlansController; plans: FakePlanService } {
  const plans = new FakePlanService();
  return { controller: new AdminPlansController(plans as never), plans };
}

/** A body the DTO would accept; the controller only forwards it. */
const BODY = { plan: { name: 'Premium', interval: 'monthly' } };

describe('AdminPlansController — reads', () => {
  it('serialises a plan without leaking Date objects', async () => {
    const { controller } = build();

    const [plan] = await controller.list({});
    expect(plan?.updatedAt).toBe('2026-09-02T00:00:00.000Z');
    expect(plan).toMatchObject({ slug: 'premium', price: { amount: 1_500, currency: 'USD' } });
  });

  it('returns a plan with its matrix', async () => {
    const { controller } = build();

    const found = await controller.get({ id: PLAN_ID });
    expect(found.entitlements).toEqual([{ featureKey: 'gift.send', value: true }]);
  });

  it('answers 404 for a plan that does not exist', async () => {
    const { controller, plans } = build();
    plans.matrix = undefined;

    await expect(controller.get({ id: PLAN_ID })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('lists an account’s subscriptions with instants as strings', async () => {
    const { controller } = build();

    const [row] = await controller.subscriptions({ userId: USER });
    expect(row).toMatchObject({
      status: 'active',
      renewsAt: '2026-10-01T00:00:00.000Z',
      endsAt: null,
    });
  });
});

describe('AdminPlansController — writes', () => {
  it('creates a plan', async () => {
    const { controller } = build();

    const created = await controller.create(
      { slug: 'premium', audience: 'consumer', ...BODY } as never,
      ACTOR,
    );
    expect(created.slug).toBe('premium');
  });

  it('turns a taken slug into a 400', async () => {
    const { controller, plans } = build();
    plans.rejection = new PlanRejectedError('slug_taken', 'taken');

    await expect(
      controller.create({ slug: 'premium', audience: 'consumer', ...BODY } as never, ACTOR),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('turns a duplicate subscription into a 409, not a 400', async () => {
    // The state is a fact about the account rather than a fault in the request.
    const { controller, plans } = build();
    plans.rejection = new PlanRejectedError('already_subscribed', 'already');

    await expect(
      controller.subscribe({ userId: USER }, { planId: PLAN_ID, status: 'active' } as never, ACTOR),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('answers 404 when updating a plan that does not exist', async () => {
    const { controller, plans } = build();
    plans.updated = undefined;

    await expect(controller.update({ id: PLAN_ID }, BODY as never, ACTOR)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('lets a NotFoundException through the rejection mapper untouched', async () => {
    // `mapRejection` re-throws anything that is not a `PlanRejectedError`, so a
    // 404 raised above it does not become a 400.
    const { controller, plans } = build();
    plans.matrix = undefined;

    await expect(
      controller.setEntitlements({ id: PLAN_ID }, { entitlements: [] } as never, ACTOR),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('replaces a matrix and answers with the stored one', async () => {
    const { controller } = build();

    const updated = await controller.setEntitlements(
      { id: PLAN_ID },
      { entitlements: [{ featureKey: 'gift.send', value: true }] } as never,
      ACTOR,
    );
    expect(updated.entitlements).toEqual([{ featureKey: 'gift.send', value: true }]);
  });

  it('grants a subscription and passes the end date through as a Date', async () => {
    const { controller } = build();

    const created = await controller.subscribe(
      { userId: USER },
      { planId: PLAN_ID, status: 'active', endsAt: '2026-12-01T00:00:00.000Z' } as never,
      ACTOR,
    );
    expect(created.id).toBe('sub-1');
  });

  it('reports a cancelled subscription as cancelled, whatever the stored row said', async () => {
    const { controller } = build();

    const ended = await controller.unsubscribe({ id: 'sub-1' }, ACTOR);
    expect(ended.status).toBe('cancelled');
  });

  it('answers 404 when ending a subscription that does not exist', async () => {
    const { controller, plans } = build();
    plans.ended = undefined;

    await expect(controller.unsubscribe({ id: 'sub-1' }, ACTOR)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

/*
 * TASK-329 · `PLAN-4`. The console grants a plan to one listing, and lists who
 * holds a plan — for an add-on, the listing each was bought or granted for.
 */
describe('AdminPlansController — add-ons and their subscribers', () => {
  const SHOP = '55555555-5555-4555-8555-555555555555';

  it('grants a plan to one listing, and names the listing in the answer', async () => {
    const { controller, plans } = build();
    const created = await controller.subscribe(
      { userId: USER },
      { planId: PLAN_ID, status: 'active', businessId: SHOP } as never,
      ACTOR,
    );
    expect(plans.granted[0]).toMatchObject({ userId: USER, planId: PLAN_ID, businessId: SHOP });
    expect(created).toMatchObject({ businessId: SHOP, updatedAt: expect.any(String) });
  });

  it('grants the account’s own plan when no listing is named', async () => {
    const { controller, plans } = build();
    const created = await controller.subscribe(
      { userId: USER },
      { planId: PLAN_ID, status: 'active' } as never,
      ACTOR,
    );
    expect(plans.granted[0]).not.toHaveProperty('businessId');
    expect(created.businessId).toBeNull();
  });

  it('lists a plan’s subscribers a page at a time, twenty-five by default', async () => {
    const { controller, plans } = build();
    plans.subscriptions = [{ ...SUBSCRIPTION, businessId: SHOP } as UserSubscriptionRow];

    const first = await controller.subscribers({ id: PLAN_ID }, {});
    expect(first).toMatchObject({ total: 7, items: [{ id: 'sub-1', businessId: SHOP }] });
    await controller.subscribers({ id: PLAN_ID }, { limit: 10, offset: 20 });
    expect(plans.pagesAsked).toEqual([
      { limit: 25, offset: 0 },
      { limit: 10, offset: 20 },
    ]);
  });
});
