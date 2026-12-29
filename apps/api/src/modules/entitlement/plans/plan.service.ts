/**
 * `PlanService` — feature map §29's "one plan builder for all modes"
 * (`PLAN-1`, `PLAN-2`).
 *
 * Everything an administrator does to a plan happens here, and three rules hold
 * across all of it.
 *
 * **Every mutation writes `admin_audit` inside its own transaction.**
 * CLAUDE.md's rule, and it matters more here than almost anywhere: a cell of
 * the entitlement matrix decides who may reach a capability, and "who changed
 * this and when" is the first question after a support ticket about a
 * capability that stopped working. The audit row and the change commit or roll
 * back together.
 *
 * **A plan is never deleted.** `status = 'retired'` removes it from the price
 * list and leaves existing subscribers entitled. Deleting the row would revoke
 * a capability somebody paid for and orphan the `entitlements` rows that
 * explain what they were paying for — and the database refuses it anyway, since
 * `user_subscriptions` references it `ON DELETE RESTRICT`.
 *
 * **A matrix write replaces the whole matrix.** An administrator editing a plan
 * is looking at every cell at once, and a patch API makes "remove this grant" a
 * different verb from "change it" — which is how a revoked capability ends up
 * still granted. The `before` in the audit row is the full previous matrix, so
 * a diff is readable without reconstructing it from a sequence of patches.
 *
 * **A subscription change publishes `subscription.changed`.** That is what
 * invalidates the account's entitlement cache, here and in every other replica.
 * It is published *after* the commit, so a subscriber that reacts by reading
 * the plans back cannot observe the old state.
 */

import {
  entitlementValueSchemaFor,
  isFeatureKey,
  type EntitlementValue,
  type FeatureAudience,
  type FeatureKey,
  type PlanInput,
  type SubscriptionStatus,
  type SubscriptionStore,
} from '@jeiger/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository, type EntityManager } from 'typeorm';

import { EventBusPublisher } from '../../../infra/event-bus/event-bus.publisher.js';
import { AuditService } from '../../config/audit.service.js';
import { PlanEntitlementRow } from '../entities/plan-entitlement.entity.js';
import { Plan } from '../entities/plan.entity.js';
import { UserSubscriptionRow } from '../entities/user-subscription.entity.js';
import {
  PLAN_AUDIT_ACTIONS,
  PLAN_AUDIT_ENTITY_TYPE,
  SUBSCRIPTION_AUDIT_ENTITY_TYPE,
} from '../entitlement.constants.js';

/** A plan and its matrix, as the builder renders one. */
export interface PlanWithMatrix {
  readonly plan: Plan;
  readonly entitlements: readonly { featureKey: string; value: EntitlementValue }[];
}

/** What the admin console sends to grant somebody a plan. */
export interface SubscriptionInput {
  readonly userId: string;
  readonly planId: string;
  readonly status: SubscriptionStatus;
  readonly endsAt?: Date | null;
  readonly store?: SubscriptionStore;
  /** TASK-329 · the one listing the grant is for; absent is the account's own plan. */
  readonly businessId?: string | null;
}

/** A refusal the controller turns into a 400 or a 409. */
export class PlanRejectedError extends Error {
  constructor(
    readonly reason:
      | 'unknown_plan'
      | 'slug_taken'
      | 'bad_addon'
      | 'bad_cell'
      | 'already_subscribed'
      | 'interval_locked'
      /** TASK-092f · per-group pricing or a first-time-free grant on a non-organizer plan. */
      | 'organizer_only',
    message: string,
  ) {
    super(message);
    this.name = 'PlanRejectedError';
  }
}

@Injectable()
export class PlanService {
  private readonly logger = new Logger(PlanService.name);

  constructor(
    @InjectRepository(Plan) private readonly plans: Repository<Plan>,
    @InjectRepository(PlanEntitlementRow) private readonly cells: Repository<PlanEntitlementRow>,
    @InjectRepository(UserSubscriptionRow)
    private readonly subscriptions: Repository<UserSubscriptionRow>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly audit: AuditService,
    private readonly events: EventBusPublisher,
  ) {}

  /** Every plan, for the builder's list. */
  async list(audience?: FeatureAudience): Promise<Plan[]> {
    return this.plans.find({
      where: audience === undefined ? {} : { audience },
      order: { audience: 'ASC', slug: 'ASC' },
    });
  }

  /** One plan and its matrix. */
  async get(id: string): Promise<PlanWithMatrix | undefined> {
    const plan = await this.plans.findOne({ where: { id } });
    if (plan === null) return undefined;

    const rows = await this.cells.find({ where: { planId: id }, order: { featureKey: 'ASC' } });
    return {
      plan,
      entitlements: rows.map((row) => ({ featureKey: row.featureKey, value: row.valueJson })),
    };
  }

  /**
   * Create a plan.
   *
   * The slug is the caller's, validated by the DTO against the same shape the
   * catalogue uses. It is not derived from the name: a slug is identity and a
   * name is a label, and deriving one from the other would make renaming a plan
   * break every cached `upgradePath`.
   */
  async create(
    slug: string,
    audience: FeatureAudience,
    input: PlanInput,
    actorId: string | null,
  ): Promise<Plan> {
    return this.dataSource.transaction(async (manager) => {
      const existing = await manager.findOne(Plan, { where: { slug } });
      if (existing !== null) {
        throw new PlanRejectedError('slug_taken', `A plan with the slug "${slug}" already exists.`);
      }

      await this.assertAddonsExist(manager, input.addons ?? [], audience);
      assertOrganizerPricing(audience, input);

      const row = manager.create(Plan, { ...columnsOf(input), slug, audience, updatedBy: actorId });
      const saved = await manager.save(Plan, row);

      await this.audit.record(
        {
          actorId,
          action: PLAN_AUDIT_ACTIONS.create,
          entityType: PLAN_AUDIT_ENTITY_TYPE,
          entityId: saved.id,
          before: null,
          after: auditable(saved),
        },
        manager,
      );
      return saved;
    });
  }

  /** Edit a plan. Returns `undefined` when there is no such plan. */
  async update(id: string, input: PlanInput, actorId: string | null): Promise<Plan | undefined> {
    return this.dataSource.transaction(async (manager) => {
      /*
       * `FOR UPDATE`, for the reason `FlagsService.set` locks: two
       * administrators saving the same plan at the same moment should produce
       * two truthful audit rows rather than two both claiming the same previous
       * state.
       */
      const before = await manager.findOne(Plan, {
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });
      if (before === null) return undefined;

      await this.assertAddonsExist(manager, input.addons ?? [], before.audience);
      await this.assertLifetimeBoundaryHeld(manager, before, input.interval);
      assertOrganizerPricing(before.audience, input);

      const previous = auditable(before);
      await manager.update(Plan, { id }, { ...columnsOf(input), updatedBy: actorId });
      const after = await manager.findOneOrFail(Plan, { where: { id } });

      await this.audit.record(
        {
          actorId,
          action: PLAN_AUDIT_ACTIONS.update,
          entityType: PLAN_AUDIT_ENTITY_TYPE,
          entityId: id,
          before: previous,
          after: auditable(after),
        },
        manager,
      );
      return after;
    });
  }

  /**
   * TASK-092b · once anybody holds a plan, its interval may not cross the
   * lifetime boundary. A recurring plan turned lifetime would leave its Stripe
   * and store subscriptions renewing a plan that says it never renews; a
   * lifetime plan turned recurring would describe its perpetual holders as
   * people with a renewal nobody will ever bill. Moving between recurring
   * intervals stays allowed — an existing subscription keeps the price and
   * period it was sold on, as a price change already does.
   */
  private async assertLifetimeBoundaryHeld(
    manager: EntityManager,
    before: Plan,
    next: PlanInput['interval'],
  ): Promise<void> {
    if ((before.interval === 'lifetime') === (next === 'lifetime')) return;
    const held = await manager.getRepository(UserSubscriptionRow).exists({
      where: { planId: before.id },
    });
    if (held) {
      throw new PlanRejectedError(
        'interval_locked',
        'This plan has subscribers, so it cannot change between lifetime and a recurring interval. Create a new plan instead.',
      );
    }
  }

  /**
   * Replace a plan's matrix.
   *
   * Every cell is re-validated against the shape its feature key requires, even
   * though the DTO already did: this method is also reachable from a future
   * import tool, and a matrix is not the place to rely on one boundary check.
   */
  async setEntitlements(
    planId: string,
    entitlements: readonly { featureKey: FeatureKey; value: EntitlementValue }[],
    actorId: string | null,
  ): Promise<PlanWithMatrix | undefined> {
    for (const cell of entitlements) {
      if (!isFeatureKey(cell.featureKey)) {
        throw new PlanRejectedError('bad_cell', `"${cell.featureKey}" is not a feature key.`);
      }
      if (!entitlementValueSchemaFor(cell.featureKey).safeParse(cell.value).success) {
        throw new PlanRejectedError(
          'bad_cell',
          `The value for "${cell.featureKey}" does not match the shape that key requires.`,
        );
      }
    }

    const updated = await this.dataSource.transaction(async (manager) => {
      const plan = await manager.findOne(Plan, {
        where: { id: planId },
        lock: { mode: 'pessimistic_write' },
      });
      if (plan === null) return undefined;

      const before = await manager.find(PlanEntitlementRow, { where: { planId } });

      await manager.delete(PlanEntitlementRow, { planId });
      if (entitlements.length > 0) {
        await manager.insert(
          PlanEntitlementRow,
          entitlements.map((cell) => ({
            planId,
            featureKey: cell.featureKey,
            valueJson: cell.value,
          })),
        );
      }

      await this.audit.record(
        {
          actorId,
          action: PLAN_AUDIT_ACTIONS.setEntitlements,
          entityType: PLAN_AUDIT_ENTITY_TYPE,
          entityId: planId,
          before: { entitlements: before.map(toCell) },
          after: { entitlements: entitlements.map((cell) => ({ ...cell })) },
        },
        manager,
      );

      return plan;
    });

    if (updated === undefined) return undefined;

    /*
     * Every subscriber's cached matrix is now wrong, and **nothing is
     * invalidated**. That is deliberate rather than an omission.
     *
     * Enumerating the subscribers would be one Redis `DEL` per account inside
     * an admin request, which for a popular plan is a request that times out;
     * and there is no per-account event to publish, because the thing that
     * changed is not any one account's subscription. So the bound is the TTL —
     * `entitlement.cache_ttl_seconds`, at most sixty seconds by the key's own
     * schema — and that ceiling being in the *schema* rather than only in the
     * default is precisely so this delay cannot be configured into something
     * that feels broken.
     *
     * The asymmetry with a subscription change is the right one: an upgrade
     * somebody just paid for has to work on the next request, while a matrix
     * edit is a considered change an operator makes and watches.
     */
    return this.get(planId);
  }

  /** Grant an account a plan from the console — a comp, a partner, a manual fix. */
  async subscribe(input: SubscriptionInput, actorId: string | null): Promise<UserSubscriptionRow> {
    const saved = await this.dataSource.transaction(async (manager) => {
      const plan = await manager.findOne(Plan, { where: { id: input.planId } });
      if (plan === null) {
        throw new PlanRejectedError('unknown_plan', 'There is no plan with that id.');
      }

      const row = manager.create(UserSubscriptionRow, {
        userId: input.userId,
        planId: input.planId,
        status: input.status,
        renewsAt: null,
        endsAt: input.endsAt ?? null,
        store: input.store ?? 'admin',
        externalId: null,
        businessId: input.businessId ?? null,
      });

      let created: UserSubscriptionRow;
      try {
        created = await manager.save(UserSubscriptionRow, row);
      } catch (error) {
        // The partial unique index on the entitling statuses. Turning it into a
        // 409 rather than a 500 is what makes "they already have it" an answer
        // the console can render.
        if (isUniqueViolation(error)) {
          throw new PlanRejectedError(
            'already_subscribed',
            input.businessId == null
              ? 'That account already holds this plan.'
              : 'That listing already holds this plan.',
          );
        }
        throw error;
      }

      await this.audit.record(
        {
          actorId,
          action: PLAN_AUDIT_ACTIONS.subscribe,
          entityType: SUBSCRIPTION_AUDIT_ENTITY_TYPE,
          entityId: created.id,
          before: null,
          after: {
            userId: created.userId,
            planId: created.planId,
            status: created.status,
            ...(created.businessId == null ? {} : { businessId: created.businessId }),
          },
        },
        manager,
      );
      return created;
    });

    await this.announceSubscriptionChanged(saved.userId, actorId, saved.businessId);
    return saved;
  }

  /** End a subscription. Returns `false` when there was no live row to end. */
  async unsubscribe(id: string, actorId: string | null): Promise<UserSubscriptionRow | undefined> {
    const ended = await this.dataSource.transaction(async (manager) => {
      const existing = await manager.findOne(UserSubscriptionRow, {
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });
      if (existing === null) return undefined;

      await manager.update(
        UserSubscriptionRow,
        { id },
        { status: 'cancelled', endsAt: new Date() },
      );

      await this.audit.record(
        {
          actorId,
          action: PLAN_AUDIT_ACTIONS.unsubscribe,
          entityType: SUBSCRIPTION_AUDIT_ENTITY_TYPE,
          entityId: id,
          before: { status: existing.status, endsAt: existing.endsAt },
          after: { status: 'cancelled' },
        },
        manager,
      );
      return existing;
    });

    if (ended === undefined) return undefined;

    await this.announceSubscriptionChanged(ended.userId, actorId, ended.businessId);
    return ended;
  }

  /**
   * TASK-329 · who holds a plan now: its entitling subscriptions and the ones
   * in dunning, newest first. For an add-on, each row names its listing.
   */
  async subscribersOf(
    planId: string,
    page: { readonly limit: number; readonly offset: number },
  ): Promise<{ items: UserSubscriptionRow[]; total: number }> {
    const [items, total] = await this.subscriptions.findAndCount({
      where: { planId, status: In(['trialing', 'active', 'grace', 'past_due']) },
      order: { createdAt: 'DESC', id: 'ASC' },
      take: page.limit,
      skip: page.offset,
    });
    return { items, total };
  }

  /** Every live subscription for one account — the user console's plan panel. */
  async subscriptionsFor(userId: string): Promise<UserSubscriptionRow[]> {
    return this.subscriptions.find({ where: { userId }, order: { createdAt: 'DESC' } });
  }

  /**
   * Refuse an add-on that does not exist or belongs to another audience.
   *
   * `addons_json` is a uuid array and PostgreSQL cannot constrain the elements
   * of one, so this is where that constraint lives. The audience check is the
   * more useful half: an add-on sold to businesses attached to a consumer plan
   * would merge business capabilities into a consumer's matrix.
   */
  private async assertAddonsExist(
    manager: EntityManager,
    addons: readonly string[],
    audience: FeatureAudience,
  ): Promise<void> {
    if (addons.length === 0) return;

    const found = await manager.find(Plan, {
      where: { id: In([...addons]) },
      select: { id: true, audience: true },
    });

    const wrong = addons.filter((id) => {
      const plan = found.find((candidate) => candidate.id === id);
      return plan === undefined || plan.audience !== audience;
    });

    if (wrong.length > 0) {
      throw new PlanRejectedError(
        'bad_addon',
        `These add-ons do not exist or belong to another audience: ${wrong.join(', ')}.`,
      );
    }
  }

  /** TASK-329 · `businessId` names the listing whose own entry the matrix drops too (TASK-324). */
  private async announceSubscriptionChanged(
    userId: string,
    actorId: string | null,
    businessId?: string | null,
  ): Promise<void> {
    await this.publish(
      { type: 'user', id: userId },
      businessId == null ? { userId } : { userId, businessId },
      actorId,
    );
  }

  /**
   * Failures are logged, never thrown, and never roll anything back.
   *
   * The change is committed by this point, so `api-core` is correct whatever
   * happens here; a failed publish costs a stale cache entry for at most the
   * TTL, not a wrong authorization decision. The same trade `FlagsService`
   * makes.
   */
  private async publish(
    subject: { type: string; id: string },
    payload: Record<string, string>,
    actorId: string | null,
  ): Promise<void> {
    try {
      await this.events.publish({
        name: 'subscription.changed',
        actor: actorId === null ? { type: 'system' } : { type: 'admin', id: actorId },
        subject,
        payload,
      });
    } catch (error) {
      this.logger.error(
        `failed to publish subscription.changed for ${subject.type} ${subject.id}: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }
}

/**
 * TASK-092f · feature map §39 prices *organizer* plans per group and makes
 * Starter free for a first-time *organizer*; the group count and the
 * "first-time" rule mean nothing for a consumer or a business, so the builder
 * refuses them there rather than storing a rule nothing would apply.
 */
function assertOrganizerPricing(audience: FeatureAudience, input: PlanInput): void {
  if (audience === 'organizer') return;
  if (input.quantityRule != null) {
    throw new PlanRejectedError(
      'organizer_only',
      'Only an organizer plan can be priced per group.',
    );
  }
  if (input.firstTimeFree) {
    throw new PlanRejectedError(
      'organizer_only',
      'Only an organizer plan can be free for first-time organizers.',
    );
  }
}

/** `PlanInput` mapped onto the entity's columns. */
function columnsOf(input: PlanInput): Partial<Plan> {
  return {
    name: input.name,
    description: input.description ?? null,
    priceJson: input.price ?? null,
    interval: input.interval,
    geoPricingJson: input.geoPricing,
    trialDays: input.trialDays,
    introOfferJson: input.introOffer ?? null,
    addonsJson: [...input.addons],
    upgradePath: input.upgradePath ?? null,
    graceDays: input.graceDays,
    taxJson: input.tax ?? null,
    categoryEligibility: [...input.categoryEligibility],
    countryEligibility: [...input.countryEligibility],
    storeProductsJson: input.storeProducts ?? null,
    status: input.status,
    isDefault: input.isDefault,
    quantityRuleJson: input.quantityRule ?? null,
    firstTimeFree: input.firstTimeFree,
  };
}

/**
 * What goes into an audit row.
 *
 * The whole row minus the timestamps TypeORM maintains, so a diff between
 * `before` and `after` shows only what an administrator changed rather than
 * always including `updated_at`.
 */
function auditable(plan: Plan): Record<string, unknown> {
  const { createdAt: _createdAt, updatedAt: _updatedAt, ...rest } = plan;
  return { ...rest };
}

function toCell(row: PlanEntitlementRow): { featureKey: string; value: EntitlementValue } {
  return { featureKey: row.featureKey, value: row.valueJson };
}

/** PostgreSQL's `unique_violation`. */
function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === '23505'
  );
}
