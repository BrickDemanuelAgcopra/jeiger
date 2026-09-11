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

  findLive(userId: string, planId: string): Promise<BillingSubscriptionRow | null> {
    return this.rows.findOne({
      where: { userId, planId, status: In([...LIVE_SUBSCRIPTION_STATUSES]) },
    });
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
    }>,
    manager?: EntityManager,
  ): Promise<void> {
    const repository = (manager ?? this.dataSource.manager).getRepository(BillingSubscriptionRow);
    await repository.update({ id }, patch);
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

  /** `AUTH-6`. */
  async eraseFor(userId: string, manager?: EntityManager): Promise<number> {
    const scope = manager ?? this.dataSource.manager;
    const result = await scope.getRepository(BillingSubscriptionRow).delete({ userId });
    return result.affected ?? 0;
  }
}

/** The row as `@jeiger/contracts` states it. */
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
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
