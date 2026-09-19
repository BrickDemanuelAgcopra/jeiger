/**
 * "Gift this" as data and pure functions (P76 · `HOME-5`, `COL-2`; ADR-084):
 * the two machines, the redeem code, and the money arithmetic every surface
 * shares.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  GIFT_STATUSES,
  GIFT_TRANSITIONS,
  GiftCreateRequestSchema,
  GiftRecipientInputSchema,
  OPEN_GIFT_STATUSES,
  REDEEM_CODE_ALPHABET,
  REDEEM_CODE_BYTES,
  REDEEM_CODE_LENGTH,
  breakageOutcome,
  canTransitionGift,
  formatRedeemCode,
  giftChargeFor,
  giftIsExpired,
  giftPayoutFor,
  giftAwaitsRefund,
  giftRefundAmount,
  maskGiftContact,
  normalizeRedeemCode,
  redeemCodeFromBytes,
  type GiftStatus,
} from '../src/index.js';

const ID = '76767676-aaaa-4aaa-8aaa-767676767601';

describe('the gift status machine', () => {
  it('names every status and only statuses', () => {
    expect(Object.keys(GIFT_TRANSITIONS).toSorted()).toEqual([...GIFT_STATUSES].toSorted());
    for (const targets of Object.values(GIFT_TRANSITIONS)) {
      for (const target of targets) expect(GIFT_STATUSES).toContain(target);
    }
  });

  it('allows exactly the listed pairs', () => {
    const allowed = new Set(
      Object.entries(GIFT_TRANSITIONS).flatMap(([from, to]) => to.map((t) => `${from}>${t}`)),
    );
    for (const from of GIFT_STATUSES) {
      for (const to of GIFT_STATUSES) {
        expect(canTransitionGift(from, to)).toBe(allowed.has(`${from}>${to}`));
      }
    }
  });

  it('never leaves redeemed, expired, refunded, cancelled or charged back', () => {
    const terminal: GiftStatus[] = ['redeemed', 'expired', 'refunded', 'cancelled', 'charged_back'];
    for (const status of terminal) expect(GIFT_TRANSITIONS[status]).toEqual([]);
  });

  it('only a paid, active gift can be redeemed, and a won dispute reinstates it', () => {
    const toRedeemed = GIFT_STATUSES.filter((from) => canTransitionGift(from, 'redeemed'));
    expect(toRedeemed).toEqual(['active']);
    expect(canTransitionGift('disputed', 'active')).toBe(true);
    expect(canTransitionGift('pending', 'redeemed')).toBe(false);
  });

  it('open statuses are exactly those that can still move', () => {
    for (const status of GIFT_STATUSES) {
      expect(OPEN_GIFT_STATUSES.includes(status)).toBe(GIFT_TRANSITIONS[status].length > 0);
    }
  });
});

describe('the redeem code', () => {
  const bytes = fc.uint8Array({ minLength: REDEEM_CODE_BYTES, maxLength: REDEEM_CODE_BYTES });

  it('encodes 8 bytes into 12 Crockford characters', () => {
    fc.assert(
      fc.property(bytes, (value) => {
        const code = redeemCodeFromBytes(value);
        expect(code).toHaveLength(REDEEM_CODE_LENGTH);
        for (const char of code) expect(REDEEM_CODE_ALPHABET).toContain(char);
      }),
    );
  });

  it('is a function of the first 60 bits, so different bits give different codes', () => {
    expect(redeemCodeFromBytes(new Uint8Array(8))).toBe('000000000000');
    expect(redeemCodeFromBytes(new Uint8Array([255, 255, 255, 255, 255, 255, 255, 255]))).toBe(
      'ZZZZZZZZZZZZ',
    );
    // The last four bits are dropped: only the first 60 decide the code.
    expect(redeemCodeFromBytes(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 15]))).toBe('000000000000');
    expect(redeemCodeFromBytes(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 16]))).toBe('000000000001');
  });

  it('refuses too few bytes', () => {
    expect(() => redeemCodeFromBytes(new Uint8Array(7))).toThrow(/8 random bytes/);
  });

  it('round-trips through display and a person typing it back', () => {
    fc.assert(
      fc.property(bytes, fc.boolean(), (value, lower) => {
        const code = redeemCodeFromBytes(value);
        const shown = formatRedeemCode(code);
        expect(shown).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/u);
        const typed = lower ? shown.toLowerCase().replaceAll('-', ' ') : shown;
        expect(normalizeRedeemCode(typed)).toBe(code);
      }),
    );
  });

  it('forgives Crockford confusables and refuses anything else', () => {
    expect(normalizeRedeemCode('O0IL-1234-ABCD')).toBe('00111234ABCD');
    expect(normalizeRedeemCode('  k7q2 9mzx 4trb ')).toBe('K7Q29MZX4TRB');
    expect(normalizeRedeemCode('UUUU-UUUU-UUUU')).toBeNull(); // U is not in the alphabet
    expect(normalizeRedeemCode('K7Q2-9MZX-4TR')).toBeNull(); // too short
    expect(normalizeRedeemCode('K7Q2-9MZX-4TRBB')).toBeNull(); // too long
    expect(normalizeRedeemCode("K7Q2';DROP")).toBeNull();
  });
});

describe('the money', () => {
  const terms = fc.record({
    price: fc.integer({ min: 0, max: 10_000_000 }),
    giftFee: fc.integer({ min: 0, max: 1_000_000 }),
    commission: fc.integer({ min: 0, max: 20_000_000 }),
  });

  it('charges price plus fee and pays out price less commission, never below zero', () => {
    fc.assert(
      fc.property(terms, (t) => {
        expect(giftChargeFor(t)).toBe(t.price + t.giftFee);
        const payout = giftPayoutFor(t);
        expect(payout).toBeGreaterThanOrEqual(0);
        expect(payout).toBeLessThanOrEqual(t.price);
        expect(payout).toBe(Math.max(0, t.price - t.commission));
        expect(Number.isInteger(payout)).toBe(true);
      }),
    );
  });

  it('refunds the price, and the fee only when the rules say so', () => {
    fc.assert(
      fc.property(terms, fc.boolean(), (t, withFee) => {
        const refund = giftRefundAmount(t, withFee);
        expect(refund).toBe(t.price + (withFee ? t.giftFee : 0));
        expect(refund).toBeLessThanOrEqual(giftChargeFor(t));
      }),
    );
  });

  it('breakage refunds the sender or retains what was charged', () => {
    const t = { price: 2_500, giftFee: 150 };
    expect(breakageOutcome('refund_sender', t, true)).toEqual({ kind: 'refund', amount: 2_650 });
    expect(breakageOutcome('refund_sender', t, false)).toEqual({ kind: 'refund', amount: 2_500 });
    expect(breakageOutcome('retain', t, true)).toEqual({ kind: 'retain', amount: 2_650 });
  });

  it('expires at the instant, not after it', () => {
    const at = new Date('2026-12-18T12:00:00.000Z');
    expect(giftIsExpired(at, new Date(at.getTime() - 1))).toBe(false);
    expect(giftIsExpired(at, at)).toBe(true);
    expect(giftIsExpired(null, at)).toBe(false);
  });
});

describe('recipients', () => {
  it('accepts each kind with its own fields only', () => {
    expect(GiftRecipientInputSchema.safeParse({ kind: 'user', userId: ID }).success).toBe(true);
    expect(GiftRecipientInputSchema.safeParse({ kind: 'email', email: 'a@b.co' }).success).toBe(
      true,
    );
    expect(
      GiftRecipientInputSchema.safeParse({ kind: 'phone', phone: '+447700900123' }).success,
    ).toBe(true);
    expect(
      GiftRecipientInputSchema.safeParse({ kind: 'wishlist', collectionId: ID, itemId: ID })
        .success,
    ).toBe(true);
    // A field from another kind is refused rather than ignored.
    expect(
      GiftRecipientInputSchema.safeParse({ kind: 'user', userId: ID, email: 'a@b.co' }).success,
    ).toBe(false);
    expect(
      GiftRecipientInputSchema.safeParse({ kind: 'email', email: 'not-an-email' }).success,
    ).toBe(false);
    expect(
      GiftCreateRequestSchema.safeParse({
        productId: ID,
        recipient: { kind: 'wishlist', collectionId: ID },
      }).success,
    ).toBe(false);
  });

  it('masks what the sender typed', () => {
    expect(maskGiftContact('email', 'dana@example.com')).toBe('d•••@example.com');
    expect(maskGiftContact('email', 'broken')).toBe('•••');
    expect(maskGiftContact('phone', '+447700900123')).toBe('•••0123');
    expect(maskGiftContact('phone', '123')).toBe('•••');
  });
});

describe('giftAwaitsRefund', () => {
  const base = { transactionId: ID, refundTransactionId: null, breakageAmount: 0 } as const;
  it('offers a refund on an active gift, and a retry on a closed one still owed', () => {
    expect(giftAwaitsRefund({ ...base, status: 'active' })).toBe(true);
    expect(giftAwaitsRefund({ ...base, status: 'refunded' })).toBe(true);
    expect(giftAwaitsRefund({ ...base, status: 'expired' })).toBe(true);
  });
  it('offers nothing once the refund is issued, under retain, or with no charge', () => {
    expect(giftAwaitsRefund({ ...base, status: 'refunded', refundTransactionId: ID })).toBe(false);
    expect(giftAwaitsRefund({ ...base, status: 'expired', breakageAmount: 2500 })).toBe(false);
    expect(giftAwaitsRefund({ ...base, status: 'refunded', transactionId: null })).toBe(false);
    for (const status of [
      'redeemed',
      'cancelled',
      'disputed',
      'charged_back',
      'pending',
    ] as const) {
      expect(giftAwaitsRefund({ ...base, status })).toBe(false);
    }
  });
});
