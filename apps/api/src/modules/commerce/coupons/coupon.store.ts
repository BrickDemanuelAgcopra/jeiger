/**
 * The only code that reads or writes `coupons` and `coupon_redemptions`.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository, type EntityManager } from 'typeorm';
import type { Coupon, CouponInput } from '@jeiger/contracts';

import { CouponRedemptionRow, CouponRow } from '../entities/commerce-ops.entity.js';

@Injectable()
export class CouponStore {
  constructor(
    @InjectRepository(CouponRow) private readonly coupons: Repository<CouponRow>,
    @InjectRepository(CouponRedemptionRow)
    private readonly redemptions: Repository<CouponRedemptionRow>,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  /** Codes are stored and compared upper-cased, so `welcome` finds `WELCOME`. */
  findByCode(code: string): Promise<CouponRow | null> {
    return this.coupons.findOne({ where: { code: code.trim().toUpperCase() } });
  }

  findById(id: string): Promise<CouponRow | null> {
    return this.coupons.findOne({ where: { id } });
  }

  list(): Promise<CouponRow[]> {
    return this.coupons.find({ order: { createdAt: 'DESC' } });
  }

  async create(
    manager: EntityManager,
    input: CouponInput,
    actorId: string | null,
  ): Promise<CouponRow> {
    const repository = manager.getRepository(CouponRow);
    return repository.save(
      repository.create({
        code: input.code.trim().toUpperCase(),
        name: input.name,
        kind: input.kind,
        value: input.value,
        currency: input.currency ?? null,
        duration: input.duration,
        durationInPeriods: input.durationInPeriods ?? null,
        maxRedemptions: input.maxRedemptions ?? null,
        redeemedCount: 0,
        expiresAt:
          input.expiresAt === null || input.expiresAt === undefined
            ? null
            : new Date(input.expiresAt),
        planIds: [...input.planIds],
        countries: [...input.countries],
        active: input.active,
        updatedBy: actorId,
      }),
    );
  }

  async setActive(
    manager: EntityManager,
    id: string,
    active: boolean,
    actorId: string | null,
  ): Promise<boolean> {
    const result = await manager
      .getRepository(CouponRow)
      .update({ id }, { active, updatedBy: actorId });
    return (result.affected ?? 0) > 0;
  }

  async setStripeCouponId(id: string, stripeCouponId: string): Promise<void> {
    await this.coupons.update({ id }, { stripeCouponId });
  }

  hasRedeemed(couponId: string, userId: string): Promise<boolean> {
    return this.redemptions.existsBy({ couponId, userId });
  }

  /**
   * Claim a coupon for an account, atomically.
   *
   * The `UNIQUE (coupon_id, user_id)` index and the `max_redemptions` ceiling
   * are both enforced here rather than checked first: a check-then-insert is
   * exactly how a "limited to 100" coupon is redeemed 140 times when it is
   * shared on a deals site. The insert is ignored on conflict and the counter
   * is bumped conditionally in the same statement, so the two cannot disagree.
   *
   * @returns `true` when this call claimed it, `false` when it was already
   * claimed or the ceiling was reached.
   */
  async claim(
    couponId: string,
    userId: string,
    billingSubscriptionId: string | null,
  ): Promise<boolean> {
    return this.dataSource
      .transaction(async (manager) => {
        const bumped = await manager
          .getRepository(CouponRow)
          .createQueryBuilder()
          .update(CouponRow)
          .set({ redeemedCount: () => 'redeemed_count + 1' })
          .where('id = :couponId', { couponId })
          .andWhere('active')
          .andWhere('(expires_at IS NULL OR expires_at > now())')
          .andWhere('(max_redemptions IS NULL OR redeemed_count < max_redemptions)')
          .execute();

        if ((bumped.affected ?? 0) === 0) return false;

        const inserted = await manager
          .getRepository(CouponRedemptionRow)
          .createQueryBuilder()
          .insert()
          .into(CouponRedemptionRow)
          .values({ couponId, userId, billingSubscriptionId })
          .orIgnore()
          .execute();

        // The account had already redeemed it. Roll the whole transaction back
        // rather than leaving the counter one ahead of the redemptions.
        if ((inserted.raw as unknown[]).length === 0) {
          throw new CouponAlreadyRedeemedSignal();
        }
        return true;
      })
      .catch((error: unknown) => {
        if (error instanceof CouponAlreadyRedeemedSignal) return false;
        throw error;
      });
  }

  /** How many times each coupon has been redeemed — the finance console's panel. */
  async redemptionCounts(): Promise<Map<string, number>> {
    const rows = (await this.redemptions
      .createQueryBuilder('r')
      .select('r.coupon_id', 'couponId')
      .addSelect('COUNT(*)::int', 'count')
      .groupBy('r.coupon_id')
      .getRawMany()) as { couponId: string; count: number }[];
    return new Map(rows.map((row) => [row.couponId, row.count]));
  }

  /** `AUTH-6`. A redemption names a person; the coupon itself does not. */
  async eraseFor(userId: string, manager?: EntityManager): Promise<number> {
    const scope = manager ?? this.dataSource.manager;
    const result = await scope.getRepository(CouponRedemptionRow).delete({ userId });
    return result.affected ?? 0;
  }
}

/** Rolls the claim transaction back without turning a normal outcome into an error. */
class CouponAlreadyRedeemedSignal extends Error {
  constructor() {
    super('already redeemed');
    this.name = 'CouponAlreadyRedeemedSignal';
  }
}

/** The row as `@jeiger/contracts` states it. */
export function toCoupon(row: CouponRow): Coupon {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    kind: row.kind,
    value: row.value,
    currency: row.currency,
    duration: row.duration,
    durationInPeriods: row.durationInPeriods,
    maxRedemptions: row.maxRedemptions,
    redeemedCount: row.redeemedCount,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    planIds: row.planIds,
    countries: row.countries,
    active: row.active,
    stripeCouponId: row.stripeCouponId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
