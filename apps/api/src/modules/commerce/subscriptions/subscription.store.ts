/**
 * The only code that reads or writes `billing_subscriptions`.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  In,
  IsNull,
  LessThanOrEqual,
  Not,
  Repository,
  type EntityManager,
} from 'typeorm';
import type {
  BillingSubscription,
  CurrencyCode,
  FreeGrant,
  ListingSubscription,
  StoreEnvironment,
  SubscriptionCancelReason,
  SubscriptionStatus,
} from '@jeiger/contracts';

import { BillingSubscriptionRow } from '../entities/billing.entity.js';

/** The statuses the partial unique index treats as live. Mirrors the migration. */
export const LIVE_SUBSCRIPTION_STATUSES: readonly SubscriptionStatus[] = [
  'trialing',
  'active',
  'grace',
  'past_due',
];

@Injectable()
export class SubscriptionStore {
  constructor(
    @InjectRepository(BillingSubscriptionRow)
    private readonly rows: Repository<BillingSubscriptionRow>,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  findById(id: string): Promise<BillingSubscriptionRow | null> {
    return this.rows.findOne({ where: { id } });
  }

  findOwned(id: string, userId: string): Promise<BillingSubscriptionRow | null> {
    return this.rows.findOne({ where: { id, userId } });
  }

  findByStripeId(stripeSubscriptionId: string): Promise<BillingSubscriptionRow | null> {
    return this.rows.findOne({ where: { stripeSubscriptionId } });
  }

  /** Everything the account has ever held, newest first — the history panel. */
  listFor(userId: string): Promise<BillingSubscriptionRow[]> {
    return this.rows.find({ where: { userId }, order: { createdAt: 'DESC' } });
  }

  /** The account's own live subscription to a plan — never an add-on bought for a listing. */
  findLive(userId: string, planId: string): Promise<BillingSubscriptionRow | null> {
    return this.rows.findOne({
      where: { userId, planId, businessId: IsNull(), status: In([...LIVE_SUBSCRIPTION_STATUSES]) },
    });
  }

  /* ---------------------------------------------- TASK-324 · one listing's add-ons */

  /** A listing's live subscription to a plan, whoever pays for it. */
  findLiveForListing(businessId: string, planId: string): Promise<BillingSubscriptionRow | null> {
    return this.rows.findOne({
      where: { businessId, planId, status: In([...LIVE_SUBSCRIPTION_STATUSES]) },
    });
  }

  /** Every add-on of a listing that has not ended, newest first. */
  listLiveForListing(businessId: string): Promise<BillingSubscriptionRow[]> {
    return this.rows.find({
      where: { businessId, status: In([...LIVE_SUBSCRIPTION_STATUSES]) },
      order: { createdAt: 'DESC' },
    });
  }

  /** One subscription, only as that listing's. */
  findForListing(id: string, businessId: string): Promise<BillingSubscriptionRow | null> {
    return this.rows.findOne({ where: { id, businessId } });
  }

  async create(
    input: {
      readonly userId: string;
      readonly planId: string;
      readonly status: SubscriptionStatus;
      readonly stripeSubscriptionId: string | null;
      readonly stripeCustomerId: string | null;
      readonly currentPeriodStart: Date | null;
      readonly currentPeriodEnd: Date | null;
      readonly trialEndsAt: Date | null;
      readonly couponId: string | null;
      readonly currency: CurrencyCode;
      /** P92a · where it was sold; `null` when the buyer could not be placed. */
      readonly region: string | null;
      /** TASK-092c · the price book row and price-test variant it was sold on. */
      readonly priceRowId?: string | null;
      readonly priceTestId?: string | null;
      readonly priceVariant?: string | null;
      /** TASK-092f · the units billed; defaults to 1. */
      readonly quantity?: number;
      /** TASK-092f · a row that costs nothing, and why. */
      readonly freeGrant?: FreeGrant | null;
      /** TASK-324 · the listing an add-on is bought for; absent is the account's own plan. */
      readonly businessId?: string | null;
    },
    manager?: EntityManager,
  ): Promise<BillingSubscriptionRow> {
    const repository = (manager ?? this.dataSource.manager).getRepository(BillingSubscriptionRow);
    return repository.save(repository.create({ ...input, dunningAttempt: 0 }));
  }

  /**
   * Narrowed updates only.
   *
   * Not because a trigger forbids more — `billing_subscriptions` has none —
   * but because this row is written from three places (the subscriber's own
   * requests, the webhook handlers, the dunning worker) and a full-row `save`
   * from one of them would silently revert a column another had just set.
   */
  async patch(
    id: string,
    patch: Partial<{
      status: SubscriptionStatus;
      planId: string;
      stripeSubscriptionId: string | null;
      currentPeriodStart: Date | null;
      currentPeriodEnd: Date | null;
      trialEndsAt: Date | null;
      graceEndsAt: Date | null;
      cancelAtPeriodEnd: boolean;
      cancelReason: SubscriptionCancelReason | null;
      cancelComment: string | null;
      cancelledAt: Date | null;
      snoozedUntil: Date | null;
      dunningAttempt: number;
      nextRetryAt: Date | null;
      couponId: string | null;
      // P78 · a store row's snapshot.
      storeProductId: string | null;
      storeStateAt: Date | null;
      autoRenew: boolean;
      userId: string;
      // P92a · the country a plan change was priced for.
      region: string | null;
      // TASK-092c · the price book row and test variant a plan change was sold on.
      priceRowId: string | null;
      priceTestId: string | null;
      priceVariant: string | null;
      // TASK-092f · the units billed, after a plan change or a recount.
      quantity: number;
    }>,
    manager?: EntityManager,
  ): Promise<void> {
    const repository = (manager ?? this.dataSource.manager).getRepository(BillingSubscriptionRow);
    await repository.update({ id }, patch);
  }

  /**
   * P78 · a store subscription, locked for the caller's transaction.
   *
   * The advisory lock comes first and is keyed on the store's own id, so the
   * phone's verify, a restore and the store's notification — which can all
   * arrive in the same second for a new purchase — serialise *before* any of
   * them looks for the row. Without it two first inserts race, and in
   * PostgreSQL the loser's unique violation aborts its whole transaction.
   */
  async lockStore(
    manager: EntityManager,
    store: 'apple' | 'google',
    storeOriginalId: string,
  ): Promise<BillingSubscriptionRow | null> {
    await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
      `store-subscription:${store}:${storeOriginalId}`,
    ]);
    return manager.getRepository(BillingSubscriptionRow).findOne({
      where: { store, storeOriginalId },
      lock: { mode: 'pessimistic_write' },
    });
  }

  findByStoreId(
    store: 'apple' | 'google',
    storeOriginalId: string,
  ): Promise<BillingSubscriptionRow | null> {
    return this.rows.findOne({ where: { store, storeOriginalId } });
  }

  async createStore(
    manager: EntityManager,
    input: {
      readonly userId: string;
      readonly planId: string;
      readonly status: SubscriptionStatus;
      readonly store: 'apple' | 'google';
      readonly storeOriginalId: string;
      readonly storeProductId: string;
      readonly storeEnvironment: StoreEnvironment;
      readonly storeStateAt: Date;
      readonly autoRenew: boolean;
      readonly currentPeriodStart: Date | null;
      readonly currentPeriodEnd: Date | null;
      readonly trialEndsAt: Date | null;
      readonly graceEndsAt: Date | null;
      readonly currency: CurrencyCode;
      /** P92a · the storefront the store sold it in, when it said. */
      readonly region: string | null;
    },
  ): Promise<BillingSubscriptionRow> {
    const repository = manager.getRepository(BillingSubscriptionRow);
    return repository.save(
      repository.create({
        ...input,
        stripeSubscriptionId: null,
        stripeCustomerId: null,
        cancelAtPeriodEnd: !input.autoRenew,
        couponId: null,
        dunningAttempt: 0,
      }),
    );
  }

  /**
   * TASK-092b · the perpetual row a charge bought, locked. The advisory lock is
   * the account and plan's, not the charge's: two *different* paid charges for
   * one lifetime plan (two tabs, two intents) must queue on one lock so the
   * second sees the first's row and is refunded rather than racing it into
   * `billing_subscriptions_live_unique`.
   */
  async lockPurchase(
    manager: EntityManager,
    userId: string,
    planId: string,
    purchaseTransactionId: string,
  ): Promise<{
    readonly bought: BillingSubscriptionRow | null;
    readonly live: BillingSubscriptionRow | null;
  }> {
    await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
      `lifetime-purchase:${userId}:${planId}`,
    ]);
    const repository = manager.getRepository(BillingSubscriptionRow);
    const bought = await repository.findOne({
      where: { purchaseTransactionId },
      lock: { mode: 'pessimistic_write' },
    });
    const live =
      bought === null
        ? await repository.findOne({
            where: {
              userId,
              planId,
              businessId: IsNull(),
              store: 'web',
              status: In([...LIVE_SUBSCRIPTION_STATUSES]),
            },
          })
        : null;
    return { bought, live };
  }

  findByPurchase(purchaseTransactionId: string): Promise<BillingSubscriptionRow | null> {
    return this.rows.findOne({ where: { purchaseTransactionId } });
  }

  /**
   * TASK-092b · a lifetime purchase's row. Every column a renewal would write is
   * fixed here, and `billing_subscriptions_perpetual_check` refuses any other
   * value — so this is the only shape a perpetual row can have.
   */
  async createPerpetual(
    manager: EntityManager,
    input: {
      readonly userId: string;
      readonly planId: string;
      readonly purchaseTransactionId: string;
      readonly purchasedAt: Date;
      readonly currency: CurrencyCode;
      readonly region: string | null;
      readonly stripeCustomerId: string | null;
      /** TASK-092c · the price-book row and test variant it was sold on. */
      readonly priceRowId?: string | null;
      readonly priceTestId?: string | null;
      readonly priceVariant?: string | null;
      /** A store purchase: Apple's `originalTransactionId`, Play's purchase token. */
      readonly store?: {
        readonly store: 'apple' | 'google';
        readonly originalId: string;
        readonly productId: string;
        readonly environment: StoreEnvironment;
        readonly stateAt: Date;
      };
    },
  ): Promise<BillingSubscriptionRow> {
    const repository = manager.getRepository(BillingSubscriptionRow);
    return repository.save(
      repository.create({
        userId: input.userId,
        planId: input.planId,
        status: 'active',
        perpetual: true,
        purchaseTransactionId: input.purchaseTransactionId,
        currentPeriodStart: input.purchasedAt,
        currentPeriodEnd: null,
        trialEndsAt: null,
        graceEndsAt: null,
        cancelAtPeriodEnd: false,
        autoRenew: false,
        stripeSubscriptionId: null,
        stripeCustomerId: input.store === undefined ? input.stripeCustomerId : null,
        couponId: null,
        dunningAttempt: 0,
        nextRetryAt: null,
        currency: input.currency,
        region: input.region,
        priceRowId: input.priceRowId ?? null,
        priceTestId: input.priceTestId ?? null,
        priceVariant: input.priceVariant ?? null,
        store: input.store?.store ?? 'web',
        storeOriginalId: input.store?.originalId ?? null,
        storeProductId: input.store?.productId ?? null,
        storeEnvironment: input.store?.environment ?? null,
        storeStateAt: input.store?.stateAt ?? null,
      }),
    );
  }

  /** What the dunning sweep drains: retries that have come due. */
  dueForRetry(now: Date, limit: number): Promise<BillingSubscriptionRow[]> {
    return this.rows.find({
      where: { nextRetryAt: LessThanOrEqual(now) },
      order: { nextRetryAt: 'ASC' },
      take: limit,
    });
  }

  /** How many recovery attempts are outstanding — the finance console's "retries". */
  countDueForRetry(): Promise<number> {
    return this.rows.count({ where: { nextRetryAt: Not(IsNull()) } });
  }

  /** Every live subscription — the MRR/ARR read model's input. */
  listLive(): Promise<BillingSubscriptionRow[]> {
    return this.rows.find({
      where: { status: In(['trialing', 'active', 'grace']) },
    });
  }

  /**
   * TASK-092c · what a price test sold: per variant, the subscriptions started
   * under it (web, store and lifetime alike) and how many still entitle.
   * Counted from this table's own copy of the test and variant, so no module
   * reads another's rows and an ended test's sales keep their variant.
   */
  async priceTestResults(
    testId: string,
  ): Promise<{ variant: string; subscriptions: number; active: number }[]> {
    const rows = (await this.dataSource.query(
      `SELECT price_variant AS variant,
              count(*)::int AS subscriptions,
              count(*) FILTER (WHERE status IN ('trialing', 'active', 'grace'))::int AS active
         FROM billing_subscriptions
        WHERE price_test_id = $1
        GROUP BY price_variant
        ORDER BY price_variant`,
      [testId],
    )) as { variant: string; subscriptions: number; active: number }[];
    return rows;
  }

  /**
   * TASK-092f · an account's live subscriptions held at Stripe — the rows a
   * group-count recount may re-quantify. A free-granted, perpetual or store
   * row has no Stripe quantity to move.
   */
  listLiveAtStripe(userId: string, manager?: EntityManager): Promise<BillingSubscriptionRow[]> {
    return (manager ?? this.dataSource.manager).getRepository(BillingSubscriptionRow).find({
      where: {
        userId,
        status: In([...LIVE_SUBSCRIPTION_STATUSES]),
        stripeSubscriptionId: Not(IsNull()),
        perpetual: false,
      },
      order: { createdAt: 'ASC' },
    });
  }

  /**
   * TASK-092f · a keyset page of the accounts holding a live Stripe
   * subscription, for the recount sweep. Accounts, not rows: the recount is
   * per account.
   */
  async accountsLiveAtStripe(after: string | null, limit: number): Promise<string[]> {
    const rows = (await this.dataSource.query(
      `SELECT DISTINCT user_id
         FROM billing_subscriptions
        WHERE status = ANY($1::text[])
          AND stripe_subscription_id IS NOT NULL
          AND NOT perpetual
          AND ($2::uuid IS NULL OR user_id > $2)
        ORDER BY user_id
        LIMIT $3`,
      [[...LIVE_SUBSCRIPTION_STATUSES], after, limit],
    )) as { user_id: string }[];
    return rows.map((row) => row.user_id);
  }

  /** `AUTH-6`. */
  async eraseFor(userId: string, manager?: EntityManager): Promise<number> {
    const scope = manager ?? this.dataSource.manager;
    const result = await scope.getRepository(BillingSubscriptionRow).delete({ userId });
    return result.affected ?? 0;
  }
}

/** The row as `@jeiger/contracts` states it. */
/** TASK-324 · a listing's add-on, as the dashboard reads it. Names no payer, only "is it you". */
export function toListingSubscription(
  row: BillingSubscriptionRow,
  callerId: string,
): ListingSubscription {
  return {
    id: row.id,
    planId: row.planId,
    status: row.status,
    currentPeriodEnd: row.currentPeriodEnd?.toISOString() ?? null,
    cancelAtPeriodEnd: row.cancelAtPeriodEnd,
    currency: row.currency,
    paidByCaller: row.userId === callerId,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toBillingSubscription(row: BillingSubscriptionRow): BillingSubscription {
  return {
    id: row.id,
    userId: row.userId,
    planId: row.planId,
    status: row.status,
    stripeSubscriptionId: row.stripeSubscriptionId,
    stripeCustomerId: row.stripeCustomerId,
    currentPeriodStart: row.currentPeriodStart?.toISOString() ?? null,
    currentPeriodEnd: row.currentPeriodEnd?.toISOString() ?? null,
    trialEndsAt: row.trialEndsAt?.toISOString() ?? null,
    graceEndsAt: row.graceEndsAt?.toISOString() ?? null,
    cancelAtPeriodEnd: row.cancelAtPeriodEnd,
    cancelReason: row.cancelReason,
    cancelComment: row.cancelComment,
    cancelledAt: row.cancelledAt?.toISOString() ?? null,
    snoozedUntil: row.snoozedUntil?.toISOString() ?? null,
    couponId: row.couponId,
    dunningAttempt: row.dunningAttempt,
    nextRetryAt: row.nextRetryAt?.toISOString() ?? null,
    currency: row.currency,
    store: row.store,
    storeProductId: row.storeProductId,
    autoRenew: row.autoRenew,
    perpetual: row.perpetual,
    purchaseTransactionId: row.purchaseTransactionId,
    quantity: row.quantity,
    freeGrant: row.freeGrant,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
