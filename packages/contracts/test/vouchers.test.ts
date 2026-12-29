/**
 * Merchant vouchers — the arithmetic and the rules (TASK-338 · `PAY-4`).
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { configKey } from '../src/config-keys.js';
import {
  VOUCHER_OFFER_STATUSES,
  VOUCHER_STATUSES,
  VoucherRulesSchema,
  VoucherSchema,
  VoucherStandingListSchema,
  canTransitionVoucherOffer,
  splitVoucherRedemption,
  voucherBalance,
  voucherOfferEditable,
  voucherOfferOnSale,
  voucherOfferProblems,
  voucherRefundAskVerdict,
  voucherRefundableMinor,
  type VoucherHold,
  type VoucherOfferWrite,
  type VoucherStatus,
} from '../src/vouchers.js';

const NOW = new Date('2026-12-29T12:00:00Z');
const DAY_MS = 86_400_000;
const inDays = (days: number): Date => new Date(NOW.getTime() + days * DAY_MS);
const RULES = { maxFaceMinor: 50_000, maxDiscountPercent: 60, promoMaxDays: 365, promoMinDays: 14 };

function deal(over: Partial<VoucherOfferWrite> = {}): VoucherOfferWrite {
  return {
    kind: 'deal',
    title: '$50 for $30',
    finePrint: 'One per table.',
    paidMinor: 3000,
    faceMinor: 5000,
    currency: 'USD',
    promoEndsAt: inDays(90).toISOString(),
    quantityCap: null,
    ...over,
  };
}

const codes = (offer: VoucherOfferWrite): string[] =>
  voucherOfferProblems(offer, RULES, NOW).map((problem) => `${problem.path}:${problem.code}`);

function voucher(over: Record<string, unknown> = {}) {
  return {
    status: 'active' as VoucherStatus,
    paidMinor: 3000,
    faceMinor: 5000,
    redeemedMinor: 0,
    refundedMinor: 0,
    feeMinor: 300,
    feeTakenMinor: 0,
    promoEndsAt: inDays(90) as Date | null,
    ...over,
  };
}

describe('an offer under the platform’s limits', () => {
  it('accepts a deal and a gift certificate that say what they are', () => {
    expect(codes(deal())).toEqual([]);
    expect(
      codes(
        deal({ kind: 'gift_certificate', paidMinor: 5000, faceMinor: 5000, promoEndsAt: null }),
      ),
    ).toEqual([]);
  });

  it('holds a gift certificate to its price and a deal to a discount with an end', () => {
    expect(codes(deal({ kind: 'gift_certificate' }))).toEqual([
      'faceMinor:not_equal',
      'promoEndsAt:not_allowed',
    ]);
    expect(codes(deal({ faceMinor: 3000 }))).toEqual(['faceMinor:no_discount']);
    expect(codes(deal({ promoEndsAt: null }))).toEqual(['promoEndsAt:required']);
    expect(codes(deal({ faceMinor: 2000 }))).toEqual(['faceMinor:below_paid']);
  });

  it('holds the worth, the discount and the end date to the limits', () => {
    expect(codes(deal({ paidMinor: 30_000, faceMinor: 60_000 }))).toEqual(['faceMinor:too_large']);
    // 5000 for 1500 is a 70% discount; the limit is 60%.
    expect(codes(deal({ paidMinor: 1500 }))).toEqual(['paidMinor:discount_too_large']);
    expect(codes(deal({ paidMinor: 2000 }))).toEqual([]);
    expect(codes(deal({ promoEndsAt: inDays(3).toISOString() }))).toEqual(['promoEndsAt:too_soon']);
    expect(codes(deal({ promoEndsAt: inDays(400).toISOString() }))).toEqual([
      'promoEndsAt:too_late',
    ]);
  });

  it('ships closed, and its limits must agree', () => {
    expect(configKey('voucher.rules')?.default).toBeUndefined();
    expect(VoucherRulesSchema.safeParse(RULES).success).toBe(true);
    expect(VoucherRulesSchema.safeParse({ ...RULES, promoMinDays: 500 }).success).toBe(false);
  });
});

describe('an offer’s life', () => {
  it('goes on sale only by the platform’s approval, and ended is final', () => {
    expect(canTransitionVoucherOffer('draft', 'in_review', 'merchant')).toBe(true);
    expect(canTransitionVoucherOffer('in_review', 'approved', 'admin')).toBe(true);
    expect(canTransitionVoucherOffer('in_review', 'approved', 'merchant')).toBe(false);
    expect(canTransitionVoucherOffer('draft', 'approved', 'merchant')).toBe(false);
    expect(canTransitionVoucherOffer('paused', 'approved', 'merchant')).toBe(true);
    for (const to of VOUCHER_OFFER_STATUSES) {
      expect(canTransitionVoucherOffer('ended', to, 'admin')).toBe(false);
      expect(canTransitionVoucherOffer('ended', to, 'merchant')).toBe(false);
    }
    expect(VOUCHER_OFFER_STATUSES.filter((status) => voucherOfferEditable(status))).toEqual([
      'draft',
      'rejected',
    ]);
  });

  it('is on sale while approved, under its cap, and before a deal’s end', () => {
    const offer = {
      status: 'approved' as const,
      quantityCap: 2,
      soldCount: 1,
      promoEndsAt: inDays(5).toISOString(),
    };
    expect(voucherOfferOnSale(offer, NOW)).toBe(true);
    expect(voucherOfferOnSale({ ...offer, soldCount: 2 }, NOW)).toBe(false);
    expect(voucherOfferOnSale({ ...offer, status: 'paused' }, NOW)).toBe(false);
    expect(voucherOfferOnSale({ ...offer, promoEndsAt: inDays(-1).toISOString() }, NOW)).toBe(
      false,
    );
    expect(voucherOfferOnSale({ ...offer, quantityCap: null, promoEndsAt: null }, NOW)).toBe(true);
  });
});

describe('a voucher’s balance', () => {
  it('spends paid value first, and keeps what is left', () => {
    expect(voucherBalance(voucher({ redeemedMinor: 1000 }), NOW)).toEqual({
      paidLeftMinor: 2000,
      promoLeftMinor: 2000,
      redeemableMinor: 4000,
      promoExpired: false,
    });
    expect(voucherBalance(voucher({ redeemedMinor: 3500 }), NOW)).toMatchObject({
      paidLeftMinor: 0,
      promoLeftMinor: 1500,
    });
  });

  it('keeps the paid part after the promotional part has ended', () => {
    const late = voucherBalance(voucher({ redeemedMinor: 1000, promoEndsAt: inDays(-1) }), NOW);
    expect(late).toEqual({
      paidLeftMinor: 2000,
      promoLeftMinor: 0,
      redeemableMinor: 2000,
      promoExpired: true,
    });
    // A gift certificate has nothing that ends.
    expect(
      voucherBalance(
        voucher({ faceMinor: 3000, promoEndsAt: null, redeemedMinor: 500 }),
        inDays(5000),
      ),
    ).toMatchObject({ paidLeftMinor: 2500, redeemableMinor: 2500 });
  });
});

describe('redeeming part of a voucher', () => {
  it('pays the merchant the paid part less the fee, and nothing for the promotional part', () => {
    expect(splitVoucherRedemption(voucher(), 1000, NOW)).toEqual({
      fromPaidMinor: 1000,
      fromPromoMinor: 0,
      feeMinor: 100,
      payoutMinor: 900,
      exhausts: false,
    });
    // 2500 more: 2000 finishes the paid value, 500 is promotional.
    expect(
      splitVoucherRedemption(voucher({ redeemedMinor: 1000, feeTakenMinor: 100 }), 2500, NOW),
    ).toEqual({
      fromPaidMinor: 2000,
      fromPromoMinor: 500,
      feeMinor: 200,
      payoutMinor: 1800,
      exhausts: false,
    });
    expect(
      splitVoucherRedemption(voucher({ redeemedMinor: 3500, feeTakenMinor: 300 }), 1500, NOW),
    ).toEqual({
      fromPaidMinor: 0,
      fromPromoMinor: 1500,
      feeMinor: 0,
      payoutMinor: 0,
      exhausts: true,
    });
  });

  it('refuses more than is left, anything of a voucher that is not active, and nothing', () => {
    expect(splitVoucherRedemption(voucher(), 5001, NOW)).toBe('over_balance');
    expect(splitVoucherRedemption(voucher(), 0, NOW)).toBe('over_balance');
    expect(splitVoucherRedemption(voucher(), 10.5, NOW)).toBe('over_balance');
    expect(splitVoucherRedemption(voucher({ status: 'pending' }), 100, NOW)).toBe('not_active');
    expect(splitVoucherRedemption(voucher({ redeemedMinor: 5000 }), 1, NOW)).toBe('nothing_left');
    // After the end date only the paid value can be redeemed.
    expect(splitVoucherRedemption(voucher({ promoEndsAt: inDays(-1) }), 3001, NOW)).toBe(
      'over_balance',
    );
  });

  it('whatever the parts, the fees sum to the fee and the payouts to the paid value less it', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 100_000 }),
        fc.integer({ min: 0, max: 100_000 }),
        fc.integer({ min: 0, max: 100 }),
        fc.array(fc.integer({ min: 1, max: 30_000 }), { minLength: 1, maxLength: 12 }),
        (paid, promo, feePercent, parts) => {
          const fee = Math.floor((paid * feePercent) / 100);
          const state = voucher({
            paidMinor: paid,
            faceMinor: paid + promo,
            feeMinor: fee,
            promoEndsAt: promo === 0 ? null : inDays(30),
          });
          let fees = 0;
          let payouts = 0;
          let fromPaid = 0;
          for (const part of parts) {
            const left = voucherBalance(state, NOW).redeemableMinor;
            if (left === 0) break;
            const split = splitVoucherRedemption(state, Math.min(part, left), NOW);
            if (typeof split === 'string') throw new Error(`refused: ${split}`);
            expect(split.feeMinor + split.payoutMinor).toBe(split.fromPaidMinor);
            expect(split.payoutMinor).toBeGreaterThanOrEqual(0);
            fees += split.feeMinor;
            payouts += split.payoutMinor;
            fromPaid += split.fromPaidMinor;
            state.redeemedMinor += split.fromPaidMinor + split.fromPromoMinor;
            state.feeTakenMinor += split.feeMinor;
          }
          // Never more fee than was fixed, and never more than the share redeemed so far.
          expect(fees).toBeLessThanOrEqual(fee);
          expect(fees).toBe(Math.floor((fee * fromPaid) / paid));
          expect(payouts).toBe(fromPaid - fees);
          // What a refund would give back is exactly the paid value not redeemed.
          expect(voucherRefundableMinor(state)).toBe(paid - fromPaid);
          if (fromPaid === paid) expect(fees).toBe(fee);
        },
      ),
    );
  });
});

describe('a refund', () => {
  it('returns only the paid value not redeemed, and never promotional value', () => {
    expect(voucherRefundableMinor(voucher())).toBe(3000);
    expect(voucherRefundableMinor(voucher({ redeemedMinor: 1000 }))).toBe(2000);
    expect(voucherRefundableMinor(voucher({ redeemedMinor: 4000 }))).toBe(0);
    expect(voucherRefundableMinor(voucher({ redeemedMinor: 1000, refundedMinor: 2000 }))).toBe(0);
    expect(voucherRefundableMinor(voucher({ status: 'pending' }))).toBe(0);
  });

  it('leaves nothing to redeem: the promotional value goes with the money', () => {
    expect(
      voucherBalance(voucher({ redeemedMinor: 1000, refundedMinor: 2000 }), NOW),
    ).toMatchObject({
      paidLeftMinor: 0,
      promoLeftMinor: 0,
      redeemableMinor: 0,
    });
  });
});

describe('asking for a refund', () => {
  const ask = (over: Record<string, unknown> = {}) => ({
    ...voucher(),
    hold: null as VoucherHold | null,
    createdAt: NOW,
    asked: false,
    ...over,
  });
  const OPEN = { refundRequestDays: 14 };

  it('is closed with no rules, and with rules that state no window', () => {
    expect(voucherRefundAskVerdict(ask(), null, NOW)).toBe('closed');
    expect(voucherRefundAskVerdict(ask(), {}, NOW)).toBe('closed');
    expect(VoucherRulesSchema.parse(RULES).refundRequestDays).toBeUndefined();
    expect(VoucherRulesSchema.safeParse({ ...RULES, refundRequestDays: 14 }).success).toBe(true);
    expect(VoucherRulesSchema.safeParse({ ...RULES, refundRequestDays: 0 }).success).toBe(false);
  });

  it('is open through the last day of the window and not after it', () => {
    expect(voucherRefundAskVerdict(ask(), OPEN, NOW)).toBe('ok');
    expect(voucherRefundAskVerdict(ask(), OPEN, inDays(14))).toBe('ok');
    expect(voucherRefundAskVerdict(ask(), OPEN, new Date(inDays(14).getTime() + 1))).toBe(
      'too_late',
    );
  });

  it('is refused for a voucher that is not active, held, spent, or already asked about', () => {
    expect(voucherRefundAskVerdict(ask({ status: 'redeemed' }), OPEN, NOW)).toBe('not_active');
    expect(voucherRefundAskVerdict(ask({ hold: 'dispute' }), OPEN, NOW)).toBe('on_hold');
    expect(voucherRefundAskVerdict(ask({ hold: 'charged_back' }), OPEN, NOW)).toBe('on_hold');
    // Paid value spent; only the merchant's own discount is left, which is never money.
    expect(voucherRefundAskVerdict(ask({ redeemedMinor: 3000 }), OPEN, NOW)).toBe(
      'nothing_to_refund',
    );
    expect(voucherRefundAskVerdict(ask({ asked: true }), OPEN, NOW)).toBe('already_asked');
  });

  it('is never allowed where a refund would return nothing', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...VOUCHER_STATUSES),
        fc.integer({ min: 0, max: 5000 }),
        fc.constantFrom<VoucherHold | null>(null, 'dispute', 'charged_back'),
        fc.integer({ min: 0, max: 30 }),
        (status, redeemedMinor, hold, days) => {
          const subject = ask({ status, redeemedMinor, hold });
          if (voucherRefundAskVerdict(subject, OPEN, inDays(days)) !== 'ok') return;
          expect(hold).toBeNull();
          expect(days).toBeLessThanOrEqual(14);
          expect(voucherRefundableMinor(subject)).toBeGreaterThan(0);
        },
      ),
    );
  });
});

describe('a voucher’s standing', () => {
  it('is a read of its own: the voucher shape the phone parses gains no field', () => {
    // The installed phone app reads these keys and this status list as they are.
    expect(Object.keys(VoucherSchema.shape).toSorted()).toEqual([
      'balance',
      'businessId',
      'createdAt',
      'currency',
      'faceMinor',
      'finePrint',
      'id',
      'kind',
      'paidMinor',
      'promoEndsAt',
      'redeemedMinor',
      'refundedMinor',
      'status',
      'title',
    ]);
    expect([...VOUCHER_STATUSES]).toEqual([
      'pending',
      'active',
      'redeemed',
      'refunded',
      'cancelled',
    ]);
    const standing = {
      voucherId: '11111111-1111-4111-8111-111111111111',
      hold: 'dispute',
      refundRequest: null,
      mayAskRefund: false,
      refundableMinor: 0,
    };
    expect(VoucherStandingListSchema.safeParse({ items: [standing] }).success).toBe(true);
    expect(
      VoucherStandingListSchema.safeParse({ items: [{ ...standing, hold: 'frozen' }] }).success,
    ).toBe(false);
  });
});
