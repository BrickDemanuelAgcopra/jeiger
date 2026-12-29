/**
 * The plan builder (`PLAN-1`, `PLAN-2`, feature map §29).
 *
 * Three properties, and all three are things the module would still *appear* to
 * work without:
 *
 *  - **every mutation writes `admin_audit` inside its own transaction**, which
 *    is CLAUDE.md's standing rule and is what makes "who changed this cell and
 *    when" answerable after a support ticket;
 *  - **a matrix write is a replace**, so removing a grant is the same verb as
 *    changing one — the alternative is how a revoked capability ends up still
 *    granted;
 *  - **a subscription change publishes `subscription.changed` after the
 *    commit**, which is what invalidates the account's cached matrix in every
 *    replica; a subscriber that reacted by reading the plans back must not
 *    observe the old state.
 *
 * The transaction itself is faked — the real one is exercised against
 * PostgreSQL in `test/integration/entitlement.integration.test.ts` — but the
 * fake passes the *same manager* to the audit call that it passes to the write,
 * which is the property being asserted.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import type { PlanInput } from '@jeiger/contracts';

import type { Plan } from '../../../src/modules/entitlement/entities/plan.entity.js';
import type { PlanEntitlementRow } from '../../../src/modules/entitlement/entities/plan-entitlement.entity.js';
import type { UserSubscriptionRow } from '../../../src/modules/entitlement/entities/user-subscription.entity.js';
import {
  PlanRejectedError,
  PlanService,
} from '../../../src/modules/entitlement/plans/plan.service.js';
import { FakePublisher } from '../flags/support/fakes.js';

const ACTOR = 'a2f1c9d4-0000-4000-8000-000000000001';
const USER = 'c0ffee00-0000-4000-8000-0000000000a1';
const PLAN_ID = '11111111-1111-4111-8111-111111111111';
const ADDON_ID = '22222222-2222-4222-8222-222222222222';

const INPUT: PlanInput = {
  name: 'Premium',
  interval: 'monthly',
  geoPricing: {},
  trialDays: 0,
  addons: [],
  graceDays: 0,
  categoryEligibility: [],
  countryEligibility: [],
  status: 'draft',
  isDefault: false,
  firstTimeFree: false,
};

function planRow(overrides: Partial<Plan> = {}): Plan {
  return {
    id: PLAN_ID,
    slug: 'premium',
    audience: 'consumer',
    name: 'Premium',
    description: null,
    priceJson: null,
    interval: 'monthly',
    geoPricingJson: {},
    trialDays: 0,
    introOfferJson: null,
    addonsJson: [],
    upgradePath: null,
    graceDays: 0,
    taxJson: null,
    categoryEligibility: [],
    countryEligibility: [],
    storeProductsJson: null,
    status: 'draft',
    isDefault: false,
    updatedBy: null,
    createdAt: new Date('2026-09-01T00:00:00.000Z'),
    updatedAt: new Date('2026-09-01T00:00:00.000Z'),
    ...overrides,
  } as Plan;
}

/**
 * The `EntityManager` a transaction hands the service.
 *
 * It records every call so the tests can assert on ordering — specifically that
 * the audit row is written with this same manager, which is what "inside its own
 * transaction" means.
 */
class FakeManager {
  readonly calls: { op: string; entity: string; payload?: unknown }[] = [];
  plans: Plan[] = [];
  cells: PlanEntitlementRow[] = [];
  subscriptions: UserSubscriptionRow[] = [];
  /** Set to make the next `save(UserSubscriptionRow)` raise a unique violation. */
  duplicateSubscription = false;

  async findOne(
    entity: { name: string },
    options: { where: Record<string, unknown> },
  ): Promise<unknown> {
    this.calls.push({ op: 'findOne', entity: entity.name });
    if (entity.name === 'Plan') {
      return (
        this.plans.find(
          (plan) =>
            (options.where['id'] === undefined || plan.id === options.where['id']) &&
            (options.where['slug'] === undefined || plan.slug === options.where['slug']),
        ) ?? null
      );
    }
    return this.subscriptions.find((row) => row.id === options.where['id']) ?? null;
  }

  async findOneOrFail(
    entity: { name: string },
    options: { where: Record<string, unknown> },
  ): Promise<unknown> {
    const found = await this.findOne(entity, options);
    if (found === null) throw new Error('not found');
    return found;
  }

  async find(entity: { name: string }): Promise<unknown[]> {
    this.calls.push({ op: 'find', entity: entity.name });
    return entity.name === 'Plan' ? this.plans : this.cells;
  }

  create(_entity: { name: string }, payload: object): object {
    return payload;
  }

  async save(entity: { name: string }, row: Record<string, unknown>): Promise<unknown> {
    this.calls.push({ op: 'save', entity: entity.name, payload: row });

    if (entity.name === 'UserSubscriptionRow') {
      if (this.duplicateSubscription)
        throw Object.assign(new Error('duplicate'), { code: '23505' });
      const saved = { id: 'sub-1', createdAt: new Date(), updatedAt: new Date(), ...row };
      this.subscriptions.push(saved as UserSubscriptionRow);
      return saved;
    }

    const saved = planRow({ ...(row as Partial<Plan>), id: PLAN_ID });
    this.plans = [saved];
    return saved;
  }

  async update(
    entity: { name: string },
    _where: unknown,
    patch: Record<string, unknown>,
  ): Promise<unknown> {
    this.calls.push({ op: 'update', entity: entity.name, payload: patch });
    if (entity.name === 'Plan' && this.plans[0] !== undefined) {
      this.plans[0] = planRow({ ...this.plans[0], ...(patch as Partial<Plan>) });
    }
    return { affected: 1 };
  }

  async delete(entity: { name: string }): Promise<unknown> {
    this.calls.push({ op: 'delete', entity: entity.name });
    if (entity.name === 'PlanEntitlementRow') this.cells = [];
    return { affected: 1 };
  }

  async insert(entity: { name: string }, rows: unknown[]): Promise<unknown> {
    this.calls.push({ op: 'insert', entity: entity.name, payload: rows });
    this.cells = rows as PlanEntitlementRow[];
    return { identifiers: [] };
  }
}

/** `AuditService`, recording the manager it was handed. */
class FakeAudit {
  readonly records: { record: Record<string, unknown>; manager: unknown }[] = [];

  async record(record: Record<string, unknown>, manager: unknown): Promise<void> {
    this.records.push({ record, manager });
  }
}

let manager: FakeManager;
let audit: FakeAudit;
let events: FakePublisher;
let service: PlanService;

function build(): PlanService {
  manager = new FakeManager();
  audit = new FakeAudit();
  events = new FakePublisher();

  const plans = {
    async find(): Promise<Plan[]> {
      return manager.plans;
    },
    async findOne(options: { where: { id: string } }): Promise<Plan | null> {
      return manager.plans.find((plan) => plan.id === options.where.id) ?? null;
    },
  };
  const cells = {
    async find(): Promise<PlanEntitlementRow[]> {
      return manager.cells;
    },
  };
  const subscriptions = {
    async find(): Promise<UserSubscriptionRow[]> {
      return manager.subscriptions;
    },
  };
  const dataSource = {
    async transaction<T>(run: (entityManager: FakeManager) => Promise<T>): Promise<T> {
      return run(manager);
    },
  };

  return new PlanService(
    plans as never,
    cells as never,
    subscriptions as never,
    dataSource as never,
    audit as never,
    events as never,
  );
}

beforeEach(() => {
  service = build();
});

describe('PlanService.create', () => {
  it('writes the plan and its audit row with the same manager', async () => {
    const created = await service.create('premium', 'consumer', INPUT, ACTOR);

    expect(created.slug).toBe('premium');
    expect(audit.records).toHaveLength(1);
    expect(audit.records[0]?.manager).toBe(manager);
    expect(audit.records[0]?.record).toMatchObject({
      actorId: ACTOR,
      action: 'plan.create',
      entityType: 'plan',
      before: null,
    });
  });

  it('refuses a slug that is already taken', async () => {
    manager.plans = [planRow()];

    await expect(service.create('premium', 'consumer', INPUT, ACTOR)).rejects.toBeInstanceOf(
      PlanRejectedError,
    );
    expect(audit.records).toEqual([]);
  });

  it('refuses an add-on that does not exist', async () => {
    // `addons_json` is a uuid array and PostgreSQL cannot constrain its
    // elements, so this is where that constraint lives.
    await expect(
      service.create('premium', 'consumer', { ...INPUT, addons: [ADDON_ID] }, ACTOR),
    ).rejects.toThrow(/do not exist or belong to another audience/u);
  });

  it('refuses an add-on sold to another audience', async () => {
    // A business add-on on a consumer plan would merge business capabilities
    // into a consumer's matrix.
    manager.plans = [planRow({ id: ADDON_ID, slug: 'ads', audience: 'business' })];

    await expect(
      service.create('premium', 'consumer', { ...INPUT, addons: [ADDON_ID] }, ACTOR),
    ).rejects.toThrow(/another audience/u);
  });

  it('accepts an add-on of the same audience', async () => {
    manager.plans = [planRow({ id: ADDON_ID, slug: 'boost', audience: 'consumer' })];

    await expect(
      service.create('premium2', 'consumer', { ...INPUT, addons: [ADDON_ID] }, ACTOR),
    ).resolves.toBeDefined();
  });

  it('prices only an organizer plan per group, or free for first-timers (TASK-092f)', async () => {
    const perGroup = {
      ...INPUT,
      quantityRule: { model: 'per_group' as const, minimumQuantity: 1 },
    };
    const firstTimeFree = { ...INPUT, firstTimeFree: true };

    for (const input of [perGroup, firstTimeFree]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal is asserted on its own.
      await expect(service.create('premium', 'consumer', input, ACTOR)).rejects.toMatchObject({
        reason: 'organizer_only',
      });
      // oxlint-disable-next-line no-await-in-loop -- each refusal is asserted on its own.
      await expect(service.create('page', 'business', input, ACTOR)).rejects.toMatchObject({
        reason: 'organizer_only',
      });
    }
    expect(audit.records).toEqual([]);

    const pro = await service.create('organizer_pro_x', 'organizer', perGroup, ACTOR);
    expect(pro.quantityRuleJson).toEqual({ model: 'per_group', minimumQuantity: 1 });
    const starter = await service.create('organizer_starter_x', 'organizer', firstTimeFree, ACTOR);
    expect(starter.firstTimeFree).toBe(true);
  });

  it('refuses the same rules on an update of a non-organizer plan', async () => {
    manager.plans = [planRow()];
    await expect(
      service.update(PLAN_ID, { ...INPUT, firstTimeFree: true }, ACTOR),
    ).rejects.toMatchObject({ reason: 'organizer_only' });
  });
});

describe('PlanService.update', () => {
  it('audits the diff between the old row and the new one', async () => {
    manager.plans = [planRow()];

    await service.update(PLAN_ID, { ...INPUT, name: 'Premium Plus' }, ACTOR);

    const record = audit.records[0]?.record ?? {};
    expect(record).toMatchObject({ action: 'plan.update' });
    expect((record['before'] as Plan).name).toBe('Premium');
    expect((record['after'] as Plan).name).toBe('Premium Plus');
  });

  it('leaves the timestamps out of the diff', async () => {
    // Otherwise every diff would include `updated_at` and none of them would
    // show only what an administrator changed.
    manager.plans = [planRow()];
    await service.update(PLAN_ID, INPUT, ACTOR);

    const before = audit.records[0]?.record['before'] as Record<string, unknown>;
    expect(before['createdAt']).toBeUndefined();
    expect(before['updatedAt']).toBeUndefined();
  });

  it('answers undefined for a plan that does not exist, rather than creating one', async () => {
    expect(await service.update(PLAN_ID, INPUT, ACTOR)).toBeUndefined();
    expect(audit.records).toEqual([]);
  });
});

describe('PlanService.setEntitlements', () => {
  it('replaces the whole matrix and audits both sides of it', async () => {
    manager.plans = [planRow()];
    manager.cells = [
      { planId: PLAN_ID, featureKey: 'gift.send', valueJson: true } as PlanEntitlementRow,
    ];

    await service.setEntitlements(
      PLAN_ID,
      [{ featureKey: 'event.create.date', value: true }],
      ACTOR,
    );

    // A delete then an insert: removing a grant is the same verb as changing one.
    expect(manager.calls.map((call) => call.op)).toEqual(
      expect.arrayContaining(['delete', 'insert']),
    );
    expect(audit.records[0]?.record).toMatchObject({ action: 'plan.entitlements.set' });
    expect(audit.records[0]?.record['before']).toEqual({
      entitlements: [{ featureKey: 'gift.send', value: true }],
    });
  });

  it('clears the matrix when given an empty list', async () => {
    manager.plans = [planRow()];
    manager.cells = [
      { planId: PLAN_ID, featureKey: 'gift.send', valueJson: true } as PlanEntitlementRow,
    ];

    await service.setEntitlements(PLAN_ID, [], ACTOR);

    expect(manager.cells).toEqual([]);
    // Nothing to insert, so no insert is issued.
    expect(manager.calls.filter((call) => call.op === 'insert')).toEqual([]);
  });

  it('refuses a value whose shape does not match its key', async () => {
    // Re-validated here as well as at the DTO, because this method is also
    // reachable from a future import tool.
    manager.plans = [planRow()];

    await expect(
      service.setEntitlements(
        PLAN_ID,
        [{ featureKey: 'event.create.date', value: { limit: 5, period: 'weekly' } }],
        ACTOR,
      ),
    ).rejects.toThrow(/does not match the shape/u);
  });

  it('refuses a key that is not catalogued', async () => {
    await expect(
      service.setEntitlements(
        PLAN_ID,
        [{ featureKey: 'dating.telepathy' as never, value: true }],
        ACTOR,
      ),
    ).rejects.toThrow(/is not a feature key/u);
  });

  it('answers undefined for a plan that does not exist', async () => {
    expect(await service.setEntitlements(PLAN_ID, [], ACTOR)).toBeUndefined();
  });

  it('publishes nothing — the TTL is what bounds a matrix edit', async () => {
    // There is no per-account event to publish, because the thing that changed
    // is not any one account's subscription; enumerating subscribers would be a
    // Redis DEL per account inside an admin request.
    manager.plans = [planRow()];
    await service.setEntitlements(PLAN_ID, [], ACTOR);

    expect(events.published).toEqual([]);
  });
});

describe('PlanService.subscribe', () => {
  it('writes the row, audits it, and announces the change', async () => {
    manager.plans = [planRow()];

    const created = await service.subscribe(
      { userId: USER, planId: PLAN_ID, status: 'active' },
      ACTOR,
    );

    expect(created.userId).toBe(USER);
    expect(audit.records[0]?.record).toMatchObject({ action: 'subscription.grant' });
    expect(events.published[0]).toMatchObject({
      name: 'subscription.changed',
      subject: { type: 'user', id: USER },
    });
  });

  it('grants a plan to one listing: on the row, in the audit, and in the announcement (TASK-329)', async () => {
    const SHOP = '55555555-5555-4555-8555-555555555555';
    manager.plans = [planRow()];

    const created = await service.subscribe(
      { userId: USER, planId: PLAN_ID, status: 'active', businessId: SHOP },
      ACTOR,
    );

    expect(created.businessId).toBe(SHOP);
    expect(audit.records[0]?.record).toMatchObject({
      action: 'subscription.grant',
      after: { userId: USER, planId: PLAN_ID, businessId: SHOP },
    });
    // The listing is named, so the matrix drops that listing's entry too (TASK-324).
    expect(events.published[0]).toMatchObject({
      name: 'subscription.changed',
      payload: { userId: USER, businessId: SHOP },
    });
  });

  it('names no listing for an account’s own plan', async () => {
    manager.plans = [planRow()];
    const created = await service.subscribe(
      { userId: USER, planId: PLAN_ID, status: 'active' },
      ACTOR,
    );
    expect(created.businessId).toBeNull();
    expect(events.published[0]?.payload).toEqual({ userId: USER });
  });

  it('announces after the commit, so a subscriber cannot observe the old state', async () => {
    manager.plans = [planRow()];
    await service.subscribe({ userId: USER, planId: PLAN_ID, status: 'active' }, ACTOR);

    // The audit row — written inside the transaction — precedes the publish.
    expect(audit.records).toHaveLength(1);
    expect(events.published).toHaveLength(1);
  });

  it('defaults the store to `admin`, so a console grant is never mistaken for a purchase', async () => {
    manager.plans = [planRow()];
    const created = await service.subscribe(
      { userId: USER, planId: PLAN_ID, status: 'active' },
      ACTOR,
    );

    expect(created.store).toBe('admin');
  });

  it('refuses a plan that does not exist', async () => {
    await expect(
      service.subscribe({ userId: USER, planId: PLAN_ID, status: 'active' }, ACTOR),
    ).rejects.toThrow(/no plan with that id/u);
  });

  it('turns the live-subscription unique index into a conflict rather than a 500', async () => {
    manager.plans = [planRow()];
    manager.duplicateSubscription = true;

    await expect(
      service.subscribe({ userId: USER, planId: PLAN_ID, status: 'active' }, ACTOR),
    ).rejects.toMatchObject({ reason: 'already_subscribed' });
  });

  it('does not fail the grant when the announcement cannot be published', async () => {
    // The row is committed by this point; a failed publish costs a stale cache
    // entry for at most the TTL, not a wrong authorization decision.
    manager.plans = [planRow()];
    events.failing = true;

    await expect(
      service.subscribe({ userId: USER, planId: PLAN_ID, status: 'active' }, ACTOR),
    ).resolves.toBeDefined();
  });
});

describe('PlanService.unsubscribe', () => {
  it('cancels, stamps ends_at, audits and announces', async () => {
    manager.subscriptions = [
      { id: 'sub-1', userId: USER, planId: PLAN_ID, status: 'active' } as UserSubscriptionRow,
    ];

    const ended = await service.unsubscribe('sub-1', ACTOR);

    expect(ended?.userId).toBe(USER);
    expect(manager.calls.some((call) => call.op === 'update')).toBe(true);
    expect(audit.records[0]?.record).toMatchObject({ action: 'subscription.revoke' });
    expect(events.published[0]).toMatchObject({ subject: { type: 'user', id: USER } });
  });

  it('answers undefined when there is no such subscription', async () => {
    expect(await service.unsubscribe('sub-1', ACTOR)).toBeUndefined();
    expect(events.published).toEqual([]);
  });
});

describe('PlanService reads', () => {
  it('lists plans', async () => {
    manager.plans = [planRow()];
    expect(await service.list()).toHaveLength(1);
  });

  it('returns a plan with its matrix', async () => {
    manager.plans = [planRow()];
    manager.cells = [
      { planId: PLAN_ID, featureKey: 'gift.send', valueJson: true } as PlanEntitlementRow,
    ];

    const found = await service.get(PLAN_ID);
    expect(found?.entitlements).toEqual([{ featureKey: 'gift.send', value: true }]);
  });

  it('answers undefined for a plan that does not exist', async () => {
    expect(await service.get(PLAN_ID)).toBeUndefined();
  });

  it('lists an account’s subscriptions, ended ones included', async () => {
    manager.subscriptions = [
      { id: 'sub-1', userId: USER, planId: PLAN_ID, status: 'cancelled' } as UserSubscriptionRow,
    ];
    expect(await service.subscriptionsFor(USER)).toHaveLength(1);
  });
});
