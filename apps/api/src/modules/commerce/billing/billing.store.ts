/**
 * The only code that reads or writes `billing_profiles` and `payment_methods`.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository, type EntityManager } from 'typeorm';
import type { CurrencyCode, PaymentMethod } from '@jeiger/contracts';

import { BillingProfileRow, PaymentMethodRow } from '../entities/billing.entity.js';

@Injectable()
export class BillingStore {
  constructor(
    @InjectRepository(BillingProfileRow) private readonly profiles: Repository<BillingProfileRow>,
    @InjectRepository(PaymentMethodRow) private readonly methods: Repository<PaymentMethodRow>,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  findProfile(userId: string): Promise<BillingProfileRow | null> {
    return this.profiles.findOne({ where: { userId } });
  }

  /**
   * Create the profile if it is missing, and return it either way.
   *
   * `ON CONFLICT DO NOTHING` then read, rather than a read-then-insert: two
   * requests from the same account arriving together — a checkout and a
   * "manage cards" page load — would both pass a read, and the loser's unique
   * violation would abort whatever transaction it was in.
   */
  async ensureProfile(
    userId: string,
    defaults: { readonly country?: string | null; readonly currency?: CurrencyCode | null } = {},
  ): Promise<BillingProfileRow> {
    await this.profiles
      .createQueryBuilder()
      .insert()
      .into(BillingProfileRow)
      .values({
        userId,
        country: defaults.country ?? null,
        currency: defaults.currency ?? null,
      })
      .orIgnore()
      .execute();

    const row = await this.profiles.findOne({ where: { userId } });
    if (row === null) throw new Error(`Billing profile for ${userId} vanished after upsert.`);
    return row;
  }

  async setCustomerId(userId: string, customerId: string): Promise<void> {
    await this.profiles.update({ userId }, { stripeCustomerId: customerId });
  }

  async updateProfile(
    userId: string,
    patch: {
      readonly country?: string | null;
      readonly currency?: CurrencyCode | null;
      readonly taxId?: string | null;
    },
  ): Promise<void> {
    await this.profiles.update({ userId }, patch);
  }

  listMethods(userId: string): Promise<PaymentMethodRow[]> {
    return this.methods.find({ where: { userId }, order: { createdAt: 'DESC' } });
  }

  findMethod(userId: string, id: string): Promise<PaymentMethodRow | null> {
    return this.methods.findOne({ where: { id, userId } });
  }

  findMethodByProviderId(stripePaymentMethodId: string): Promise<PaymentMethodRow | null> {
    return this.methods.findOne({ where: { stripePaymentMethodId } });
  }

  /**
   * Record a method Stripe has attached, or return the one already recorded.
   *
   * The provider id is unique, so a client that syncs twice cannot create two
   * rows for one card.
   */
  async upsertMethod(input: {
    readonly userId: string;
    readonly stripePaymentMethodId: string;
    readonly kind: string;
    readonly brand: string | null;
    readonly last4: string | null;
    readonly expMonth: number | null;
    readonly expYear: number | null;
  }): Promise<PaymentMethodRow> {
    await this.methods
      .createQueryBuilder()
      .insert()
      .into(PaymentMethodRow)
      .values({ ...input, isDefault: false })
      .orIgnore()
      .execute();

    const row = await this.methods.findOne({
      where: { stripePaymentMethodId: input.stripePaymentMethodId },
    });
    if (row === null) {
      throw new Error(`Payment method ${input.stripePaymentMethodId} vanished after upsert.`);
    }
    return row;
  }

  async deleteMethod(userId: string, id: string): Promise<void> {
    await this.methods.delete({ id, userId });
  }

  /**
   * Make one method the default, clearing the previous one.
   *
   * In a transaction, because a partial unique index on `(user_id) WHERE
   * is_default` means setting the new one before clearing the old one violates
   * it. Clearing first inside one transaction is the only order that works, and
   * it is the reason this cannot be two `update` calls from a service.
   */
  async setDefaultMethod(userId: string, id: string): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(PaymentMethodRow);
      await repository.update({ userId, isDefault: true }, { isDefault: false });
      await repository.update({ userId, id }, { isDefault: true });
      await manager
        .getRepository(BillingProfileRow)
        .update({ userId }, { defaultPaymentMethodId: id });
    });
  }

  /** `AUTH-6`. Removes the saved methods and the profile; the ledger is not touched. */
  async eraseFor(userId: string, manager?: EntityManager): Promise<Record<string, number>> {
    const scope = manager ?? this.dataSource.manager;
    const methods = await scope.getRepository(PaymentMethodRow).delete({ userId });
    const profiles = await scope.getRepository(BillingProfileRow).delete({ userId });
    return {
      payment_methods: methods.affected ?? 0,
      billing_profiles: profiles.affected ?? 0,
    };
  }
}

/** The row as `@jeiger/contracts` states it. */
export function toPaymentMethod(row: PaymentMethodRow): PaymentMethod {
  return {
    id: row.id,
    kind: row.kind,
    brand: row.brand,
    last4: row.last4,
    expMonth: row.expMonth,
    expYear: row.expYear,
    isDefault: row.isDefault,
    createdAt: row.createdAt.toISOString(),
  };
}
