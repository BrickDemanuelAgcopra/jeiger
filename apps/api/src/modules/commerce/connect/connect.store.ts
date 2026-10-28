/**
 * The only code that reads or writes `payout_accounts` and `payouts`.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, IsNull, Repository, type EntityManager } from 'typeorm';
import type {
  ConnectAccountStatus,
  CurrencyCode,
  PayoutAccount,
  PayoutAccountOwner,
  PayoutStatus,
} from '@jeiger/contracts';

import { PayoutAccountRow, PayoutRow } from '../entities/commerce-ops.entity.js';

@Injectable()
export class ConnectStore {
  constructor(
    @InjectRepository(PayoutAccountRow) private readonly accounts: Repository<PayoutAccountRow>,
    @InjectRepository(PayoutRow) private readonly payouts: Repository<PayoutRow>,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  /** The live account for one owner. `disabled_at IS NULL` is the index's predicate. */
  findLive(ownerType: PayoutAccountOwner, ownerId: string): Promise<PayoutAccountRow | null> {
    return this.accounts.findOne({ where: { ownerType, ownerId, disabledAt: IsNull() } });
  }

  /**
   * TASK-193 (PRD §12 q1302): which of these owners hold a live account with
   * payouts enabled — one query for a page of cards, not one per card.
   */
  async payableOwnerIds(
    ownerType: PayoutAccountOwner,
    ownerIds: readonly string[],
  ): Promise<string[]> {
    if (ownerIds.length === 0) return [];
    const rows = await this.accounts.find({
      select: { ownerId: true },
      where: {
        ownerType,
        ownerId: In([...new Set(ownerIds)]),
        disabledAt: IsNull(),
        payoutsEnabled: true,
      },
    });
    return rows.map((row) => row.ownerId);
  }

  findByStripeId(stripeAccountId: string): Promise<PayoutAccountRow | null> {
    return this.accounts.findOne({ where: { stripeAccountId } });
  }

  findById(id: string): Promise<PayoutAccountRow | null> {
    return this.accounts.findOne({ where: { id } });
  }

  list(): Promise<PayoutAccountRow[]> {
    return this.accounts.find({ order: { createdAt: 'DESC' } });
  }

  create(input: {
    readonly ownerType: PayoutAccountOwner;
    readonly ownerId: string;
    readonly stripeAccountId: string;
    readonly country: string;
    readonly defaultCurrency: CurrencyCode | null;
    readonly status: ConnectAccountStatus;
    readonly chargesEnabled: boolean;
    readonly payoutsEnabled: boolean;
    readonly detailsSubmitted: boolean;
    readonly currentlyDue: readonly string[];
  }): Promise<PayoutAccountRow> {
    return this.accounts.save(
      this.accounts.create({ ...input, currentlyDue: [...input.currentlyDue] }),
    );
  }

  async patch(
    id: string,
    patch: Partial<{
      status: ConnectAccountStatus;
      chargesEnabled: boolean;
      payoutsEnabled: boolean;
      detailsSubmitted: boolean;
      currentlyDue: string[];
      defaultCurrency: CurrencyCode | null;
      disabledAt: Date | null;
    }>,
  ): Promise<void> {
    await this.accounts.update({ id }, patch);
  }

  /**
   * Record a payout Stripe reported, or update the one already recorded.
   *
   * Upsert on the provider id, because `payout.created`, `payout.paid` and
   * `payout.failed` all describe the same payout and arrive separately — and
   * out of order, since webhooks are not ordered.
   */
  async upsertPayout(input: {
    readonly payoutAccountId: string;
    readonly stripePayoutId: string;
    readonly amount: number;
    readonly currency: CurrencyCode;
    readonly status: PayoutStatus;
    readonly arrivalDate: Date | null;
    readonly failureCode: string | null;
  }): Promise<void> {
    await this.payouts
      .createQueryBuilder()
      .insert()
      .into(PayoutRow)
      .values({ ...input, amount: String(input.amount) })
      .orUpdate(['status', 'arrival_date', 'failure_code'], ['stripe_payout_id'])
      .execute();
  }

  listPayouts(payoutAccountId?: string): Promise<PayoutRow[]> {
    return this.payouts.find({
      ...(payoutAccountId === undefined ? {} : { where: { payoutAccountId } }),
      order: { createdAt: 'DESC' },
      take: 200,
    });
  }

  /**
   * `AUTH-6` for a *personal* payout account.
   *
   * A business's account is not erased with a person: the business outlives the
   * account that created it, and `BusinessDataRightsContributor` releases the
   * listing rather than deleting it. An organizer's personal account is this
   * module's to remove.
   */
  async eraseFor(userId: string, manager?: EntityManager): Promise<number> {
    const scope = manager ?? this.dataSource.manager;
    const result = await scope
      .getRepository(PayoutAccountRow)
      .delete({ ownerType: 'user', ownerId: userId });
    return result.affected ?? 0;
  }
}

/** The row as `@jeiger/contracts` states it. */
export function toPayoutAccount(row: PayoutAccountRow): PayoutAccount {
  return {
    id: row.id,
    ownerType: row.ownerType,
    ownerId: row.ownerId,
    stripeAccountId: row.stripeAccountId,
    country: row.country,
    defaultCurrency: row.defaultCurrency,
    status: row.status,
    chargesEnabled: row.chargesEnabled,
    payoutsEnabled: row.payoutsEnabled,
    detailsSubmitted: row.detailsSubmitted,
    currentlyDue: row.currentlyDue,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
