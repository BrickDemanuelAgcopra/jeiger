/**
 * Coupons — feature map §29's "intro offers" and §39's "promo & intro offers"
 * (P26).
 *
 * **Validation and redemption are two different questions, asked at two
 * different times.** {@link validate} answers "would this code work?" and is
 * safe to call from a checkout form on every keystroke; {@link redeem} claims
 * it, and is called once, inside the subscription creation. Collapsing them
 * would mean a subscriber who typed a code and then abandoned checkout had
 * consumed one of a hundred redemptions.
 *
 * **Every refusal has a code, and the copy is the client's.**
 * `COUPON_REJECTIONS` is a closed list, so a web and a mobile client render the
 * same seven cases in their own language rather than displaying a sentence this
 * service wrote in English.
 *
 * **The coupon is mirrored into Stripe.** JEIGER decides *whether* a code
 * applies — plan eligibility, country, per-account limit — and Stripe applies
 * the *discount*, because Stripe is the thing that raises the invoice and a
 * discount JEIGER computed itself would have to be reconciled against what was
 * actually billed. `applyCoupon` in `@jeiger/contracts` exists for the preview
 * the client shows, not for the charge.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  CouponInputSchema,
  repeatingCouponMonths,
  type Coupon,
  type CouponRejection,
  type PlanInterval,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { STRIPE_GATEWAY, type StripeGatewayPort } from '../stripe/stripe.gateway.js';
import { CouponStore, toCoupon } from './coupon.store.js';

export const COUPON_AUDIT_ENTITY_TYPE = 'coupon';
export const COUPON_AUDIT_ACTIONS = {
  create: 'coupon.create',
  setActive: 'coupon.set_active',
} as const;

/** A validated code, or the reason it is not one. */
export type CouponCheck =
  | { readonly ok: true; readonly coupon: Coupon }
  | { readonly ok: false; readonly reason: CouponRejection };

export class CouponRejectedError extends Error {
  constructor(
    readonly reason: 'invalid' | 'code_taken' | 'not_found',
    message: string,
    readonly issues: readonly { path: string; message: string }[] = [],
  ) {
    super(message);
    this.name = 'CouponRejectedError';
  }
}

@Injectable()
export class CouponService {
  private readonly logger = new Logger(CouponService.name);

  constructor(
    private readonly store: CouponStore,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly audit: AuditService,
    @Inject(STRIPE_GATEWAY) private readonly stripe: StripeGatewayPort,
  ) {}

  /**
   * Would this code apply to this account, on this plan, in this country?
   *
   * Read-only and cheap. The checks are in the order a person would expect to
   * be told about them: does it exist, is it live, is it in date, is there any
   * left, have I used it, is it for this plan, is it for here.
   */
  async validate(args: {
    readonly code: string;
    readonly userId: string;
    readonly planId: string;
    readonly country?: string | undefined;
    /** TASK-092c · the plan's interval, which a repeating coupon must be expressible on. */
    readonly interval?: PlanInterval | undefined;
  }): Promise<CouponCheck> {
    const row = await this.store.findByCode(args.code);
    if (row === null) return { ok: false, reason: 'unknown' };
    if (!row.active) return { ok: false, reason: 'inactive' };
    if (row.expiresAt !== null && row.expiresAt.getTime() <= Date.now()) {
      return { ok: false, reason: 'expired' };
    }
    if (row.maxRedemptions !== null && row.redeemedCount >= row.maxRedemptions) {
      return { ok: false, reason: 'exhausted' };
    }
    if (await this.store.hasRedeemed(row.id, args.userId)) {
      return { ok: false, reason: 'already_redeemed' };
    }
    if (row.planIds.length > 0 && !row.planIds.includes(args.planId)) {
      return { ok: false, reason: 'wrong_plan' };
    }
    /*
     * A country restriction on a caller whose country is unknown refuses —
     * the rule `GeoEligibilityRegistry` and `FlagsService` both state, and here
     * it is the direction that cannot be exploited by stripping a header.
     */
    if (
      row.countries.length > 0 &&
      (args.country === undefined || !row.countries.includes(args.country))
    ) {
      return { ok: false, reason: 'wrong_country' };
    }
    // TASK-092c · Stripe counts a repeating discount in months, so a coupon for
    // N periods can only be charged exactly on a plan billed in months (q802).
    if (
      row.duration === 'repeating' &&
      args.interval !== undefined &&
      repeatingCouponMonths(row.durationInPeriods ?? 1, args.interval) === null
    ) {
      return { ok: false, reason: 'wrong_interval' };
    }

    return { ok: true, coupon: toCoupon(row) };
  }

  /**
   * Claim a validated coupon and return the Stripe coupon id to bill against.
   *
   * The claim is atomic (see `CouponStore.claim`); a `false` from it means
   * somebody else took the last redemption between `validate` and here, which
   * is exactly the race the ceiling exists to lose safely.
   */
  async redeem(args: {
    readonly coupon: Coupon;
    readonly userId: string;
    readonly billingSubscriptionId: string | null;
    /** TASK-092c · the plan's interval: a repeating coupon's periods become months for it. */
    readonly interval: PlanInterval;
  }): Promise<{ readonly stripeCouponId: string | null } | null> {
    const claimed = await this.store.claim(args.coupon.id, args.userId, args.billingSubscriptionId);
    if (!claimed) return null;

    return { stripeCouponId: await this.ensureMirrored(args.coupon, args.interval) };
  }

  /**
   * The Stripe coupon for a JEIGER coupon, created on first use.
   *
   * Lazily rather than at creation, so a deployment with no Stripe credentials
   * can still write coupons in the console — the discount only has to exist at
   * Stripe when somebody actually subscribes with it.
   */
  private async ensureMirrored(coupon: Coupon, interval: PlanInterval): Promise<string | null> {
    if (!this.stripe.isConfigured()) return null;

    /*
     * TASK-092c · a repeating coupon is one Stripe coupon **per length in
     * months**: "three periods" is three months on a monthly plan and three
     * years on an annual one, and Stripe has only months. Before this, the
     * periods were sent as months whatever the plan, so a three-period coupon
     * on an annual plan discounted one invoice. Its id carries the months, so
     * each length is created once and found afterwards; the cached column
     * keeps the once/forever mirror, which does not depend on the plan.
     */
    if (coupon.duration === 'repeating') {
      const months = repeatingCouponMonths(coupon.durationInPeriods ?? 1, interval);
      if (months === null) return null;
      return this.stripe.ensureCoupon({
        id: `jeiger_coupon_${coupon.id}_${months}m`,
        name: coupon.code,
        kind: coupon.kind,
        value: coupon.value,
        currency: coupon.currency,
        duration: 'repeating',
        durationInMonths: months,
      });
    }

    if (coupon.stripeCouponId !== null) return coupon.stripeCouponId;
    const stripeCouponId = await this.stripe.ensureCoupon({
      id: `jeiger_coupon_${coupon.id}`,
      name: coupon.code,
      kind: coupon.kind,
      value: coupon.value,
      currency: coupon.currency,
      duration: coupon.duration,
      durationInMonths: null,
    });
    await this.store.setStripeCouponId(coupon.id, stripeCouponId);
    return stripeCouponId;
  }

  async list(): Promise<readonly Coupon[]> {
    return (await this.store.list()).map(toCoupon);
  }

  async create(input: unknown, actorId: string | null): Promise<Coupon> {
    const parsed = CouponInputSchema.safeParse(input);
    if (!parsed.success) {
      throw new CouponRejectedError(
        'invalid',
        'That is not a coupon this platform can offer.',
        parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      );
    }

    const existing = await this.store.findByCode(parsed.data.code);
    if (existing !== null) {
      throw new CouponRejectedError('code_taken', 'A coupon with that code already exists.');
    }

    return this.dataSource.transaction(async (manager) => {
      const created = await this.store.create(manager, parsed.data, actorId);
      await this.audit.record(
        {
          actorId,
          action: COUPON_AUDIT_ACTIONS.create,
          entityType: COUPON_AUDIT_ENTITY_TYPE,
          entityId: created.id,
          before: null,
          after: { code: created.code, kind: created.kind, value: created.value },
        },
        manager,
      );
      return toCoupon(created);
    });
  }

  /**
   * Turn a coupon off (or back on).
   *
   * The only edit. A coupon whose *terms* changed is a new code, for the reason
   * a fee schedule row is never edited: somebody redeemed the old one and the
   * invoice has to stay explicable. Deactivating does not revoke a discount
   * already applied — Stripe holds that on the subscription — which is correct:
   * withdrawing a promotion should not claw back what people already bought
   * under it.
   */
  async setActive(id: string, active: boolean, actorId: string | null): Promise<void> {
    const before = await this.store.findById(id);
    if (before === null) throw new CouponRejectedError('not_found', 'There is no such coupon.');

    await this.dataSource.transaction(async (manager) => {
      await this.store.setActive(manager, id, active, actorId);
      await this.audit.record(
        {
          actorId,
          action: COUPON_AUDIT_ACTIONS.setActive,
          entityType: COUPON_AUDIT_ENTITY_TYPE,
          entityId: id,
          before: { active: before.active },
          after: { active },
        },
        manager,
      );
    });
  }
}
