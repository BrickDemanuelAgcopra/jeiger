/**
 * `RSVP-4`'s arithmetic — P86b · TASK-086b (ADR-104).
 *
 * The properties here are the ones a second implementation on the web or the
 * phone could get wrong: which price applies on a boundary, what a scoped promo
 * code discounts, and that a quote's total is its parts.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  HOLDING_TICKET_ORDER_STATUSES,
  TICKET_ORDER_STATUSES,
  TICKET_ORDER_TRANSITIONS,
  TicketPromoInputSchema,
  TicketTierInputSchema,
  canTransitionTicketOrder,
  evaluateTicketPromo,
  quoteTicketOrder,
  ticketHoldIsLive,
  ticketOrderProceeds,
  ticketPartySize,
  ticketPriceAt,
  tierIsOnSale,
  type TicketPromoFacts,
} from '../src/index.js';

const AT = new Date('2026-06-01T12:00:00.000Z');

function promo(overrides: Partial<TicketPromoFacts> = {}): TicketPromoFacts {
  return {
    kind: 'pct',
    value: 1_000,
    maxRedemptions: null,
    maxPerUser: 1,
    redeemedCount: 0,
    startsAt: null,
    expiresAt: null,
    tierIds: [],
    active: true,
    ...overrides,
  };
}

describe('ticketPriceAt', () => {
  it('uses the early-bird price strictly before its deadline', () => {
    const tier = {
      priceMinor: 2_500,
      earlyBirdPriceMinor: 2_000,
      earlyBirdUntil: new Date('2026-06-01T12:00:00.000Z'),
    };
    expect(ticketPriceAt(tier, new Date('2026-06-01T11:59:59.999Z'))).toEqual({
      unitPriceMinor: 2_000,
      earlyBird: true,
    });
    // The instant itself is the standard price: "until 5pm" and "from 5pm"
    // cannot both be true.
    expect(ticketPriceAt(tier, AT)).toEqual({ unitPriceMinor: 2_500, earlyBird: false });
  });

  it('is the standard price when either half of the early bird is missing', () => {
    expect(
      ticketPriceAt({ priceMinor: 900, earlyBirdPriceMinor: 500, earlyBirdUntil: null }, AT)
        .unitPriceMinor,
    ).toBe(900);
    expect(
      ticketPriceAt(
        { priceMinor: 900, earlyBirdPriceMinor: null, earlyBirdUntil: new Date(Date.now() + 1e6) },
        AT,
      ).unitPriceMinor,
    ).toBe(900);
  });

  it('never charges more than the standard price', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1_000_000 }),
        fc.integer({ min: 0, max: 1_000_000 }),
        fc.integer({ min: -1e10, max: 1e10 }),
        (price, early, offset) => {
          const capped = Math.min(price, early);
          const { unitPriceMinor } = ticketPriceAt(
            {
              priceMinor: price,
              earlyBirdPriceMinor: capped,
              earlyBirdUntil: new Date(AT.getTime() + offset),
            },
            AT,
          );
          expect(unitPriceMinor).toBeLessThanOrEqual(price);
        },
      ),
    );
  });
});

describe('tierIsOnSale', () => {
  const base = { status: 'on_sale' as const, salesStartAt: null, salesEndAt: null };

  it('refuses a draft and an off-sale tier whatever the window says', () => {
    expect(tierIsOnSale({ ...base, status: 'draft' }, AT)).toBe(false);
    expect(tierIsOnSale({ ...base, status: 'off_sale' }, AT)).toBe(false);
  });

  it('opens at its start and closes at its end', () => {
    const windowed = {
      ...base,
      salesStartAt: new Date('2026-06-01T12:00:00.000Z'),
      salesEndAt: new Date('2026-06-02T12:00:00.000Z'),
    };
    expect(tierIsOnSale(windowed, new Date('2026-06-01T11:59:59.999Z'))).toBe(false);
    expect(tierIsOnSale(windowed, AT)).toBe(true);
    expect(tierIsOnSale(windowed, new Date('2026-06-02T11:59:59.999Z'))).toBe(true);
    expect(tierIsOnSale(windowed, new Date('2026-06-02T12:00:00.000Z'))).toBe(false);
  });
});

describe('evaluateTicketPromo', () => {
  const lines = [
    { tierId: 'a', lineMinor: 10_000 },
    { tierId: 'b', lineMinor: 5_000 },
  ];

  it('discounts every line when the code names no tier', () => {
    const verdict = evaluateTicketPromo(promo(), { lines, usedByUser: 0, now: AT });
    expect(verdict).toEqual({ ok: true, discountMinor: 1_500, eligibleMinor: 15_000 });
  });

  it('discounts only the tiers it names', () => {
    const verdict = evaluateTicketPromo(promo({ tierIds: ['b'] }), {
      lines,
      usedByUser: 0,
      now: AT,
    });
    expect(verdict).toEqual({ ok: true, discountMinor: 500, eligibleMinor: 5_000 });
  });

  it('refuses a code whose tiers are not in the order', () => {
    expect(
      evaluateTicketPromo(promo({ tierIds: ['z'] }), { lines, usedByUser: 0, now: AT }),
    ).toEqual({ ok: false, reason: 'no_eligible_items' });
  });

  it('names each refusal separately', () => {
    const cases: [TicketPromoFacts, number, string][] = [
      [promo({ active: false }), 0, 'inactive'],
      [promo({ startsAt: new Date(AT.getTime() + 1) }), 0, 'not_started'],
      [promo({ expiresAt: AT }), 0, 'expired'],
      [promo({ maxRedemptions: 3, redeemedCount: 3 }), 0, 'exhausted'],
      [promo({ maxPerUser: 2 }), 2, 'user_limit'],
    ];
    for (const [facts, usedByUser, reason] of cases) {
      expect(evaluateTicketPromo(facts, { lines, usedByUser, now: AT })).toEqual({
        ok: false,
        reason,
      });
    }
  });

  it('never discounts more than the eligible lines are worth', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.constantFrom('pct' as const, 'fixed' as const),
        fc.integer({ min: 1, max: 1_000_000 }),
        (lineMinor, kind, value) => {
          const verdict = evaluateTicketPromo(
            promo({ kind, value: kind === 'pct' ? Math.min(value, 10_000) : value }),
            { lines: [{ tierId: 'a', lineMinor }], usedByUser: 0, now: AT },
          );
          if (verdict.ok) {
            expect(verdict.discountMinor).toBeGreaterThan(0);
            expect(verdict.discountMinor).toBeLessThanOrEqual(lineMinor);
          }
        },
      ),
    );
  });
});

describe('quoteTicketOrder', () => {
  const lines = [
    { tierId: 'a', tierName: 'Standard', quantity: 2, unitPriceMinor: 2_500, earlyBird: false },
    { tierId: 'b', tierName: 'Early', quantity: 1, unitPriceMinor: 2_000, earlyBird: true },
  ];

  it('sums the lines and adds the fee on top of the discounted subtotal', () => {
    const quote = quoteTicketOrder({
      lines,
      currency: 'GBP',
      discountMinor: 700,
      serviceFeeMinor: 130,
      promoCode: 'SAVE',
    });
    expect(quote.subtotalMinor).toBe(7_000);
    expect(quote.quantity).toBe(3);
    expect(quote.totalMinor).toBe(7_000 - 700 + 130);
    expect(quote.promoCode).toBe('SAVE');
    expect(quote.promoRejection).toBeNull();
  });

  it('clamps a discount to the subtotal, so a total is never negative', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            quantity: fc.integer({ min: 1, max: 20 }),
            unitPriceMinor: fc.integer({ min: 0, max: 100_000 }),
          }),
          { minLength: 1, maxLength: 6 },
        ),
        fc.integer({ min: -1_000, max: 10_000_000 }),
        fc.integer({ min: 0, max: 100_000 }),
        (raw, discount, fee) => {
          const quote = quoteTicketOrder({
            lines: raw.map((line, index) => ({
              tierId: String(index),
              tierName: `T${index}`,
              earlyBird: false,
              ...line,
            })),
            currency: 'GBP',
            discountMinor: discount,
            serviceFeeMinor: fee,
          });
          expect(quote.discountMinor).toBeGreaterThanOrEqual(0);
          expect(quote.discountMinor).toBeLessThanOrEqual(quote.subtotalMinor);
          expect(quote.totalMinor).toBe(
            quote.subtotalMinor - quote.discountMinor + quote.serviceFeeMinor,
          );
          expect(quote.totalMinor).toBeGreaterThanOrEqual(0);
        },
      ),
    );
  });

  it('carries a rejection instead of a discount when the code did not apply', () => {
    const quote = quoteTicketOrder({
      lines,
      currency: 'GBP',
      promoCode: 'NOPE',
      promoRejection: 'expired',
    });
    expect(quote.discountMinor).toBe(0);
    expect(quote.promoRejection).toBe('expired');
  });
});

describe('ticketOrderProceeds', () => {
  it('is the face value after discounts and refunds, and never the service fee', () => {
    expect(
      ticketOrderProceeds({ subtotalMinor: 7_000, discountMinor: 700, refundedMinor: 0 }),
    ).toBe(6_300);
    expect(
      ticketOrderProceeds({ subtotalMinor: 7_000, discountMinor: 700, refundedMinor: 6_300 }),
    ).toBe(0);
  });

  it('floors at zero rather than owing an organizer a negative', () => {
    expect(ticketOrderProceeds({ subtotalMinor: 100, discountMinor: 0, refundedMinor: 500 })).toBe(
      0,
    );
  });
});

describe('the order machine', () => {
  it('lets a won dispute leave the charge standing, and nothing leave a refund', () => {
    expect(canTransitionTicketOrder('disputed', 'paid')).toBe(true);
    expect(canTransitionTicketOrder('disputed', 'charged_back')).toBe(true);
    expect(TICKET_ORDER_TRANSITIONS.refunded).toEqual([]);
    expect(TICKET_ORDER_TRANSITIONS.charged_back).toEqual([]);
    expect(TICKET_ORDER_TRANSITIONS.cancelled).toEqual([]);
  });

  it('names a target for every status, and every target is a status', () => {
    for (const status of TICKET_ORDER_STATUSES) {
      expect(TICKET_ORDER_TRANSITIONS[status]).toBeDefined();
      for (const target of TICKET_ORDER_TRANSITIONS[status]) {
        expect(TICKET_ORDER_STATUSES).toContain(target);
      }
    }
  });

  it('holds a place for a pending order only while its hold is ahead of now', () => {
    expect(
      ticketHoldIsLive({ status: 'pending', holdExpiresAt: new Date(AT.getTime() + 1) }, AT),
    ).toBe(true);
    expect(ticketHoldIsLive({ status: 'pending', holdExpiresAt: AT }, AT)).toBe(false);
    expect(ticketHoldIsLive({ status: 'pending', holdExpiresAt: null }, AT)).toBe(false);
  });

  it('holds a place for every settled status that still means somebody is coming', () => {
    for (const status of TICKET_ORDER_STATUSES) {
      if (status === 'pending') continue;
      expect(ticketHoldIsLive({ status, holdExpiresAt: null }, AT)).toBe(
        HOLDING_TICKET_ORDER_STATUSES.includes(status),
      );
    }
    // A disputed order keeps its place: the card network has not decided, and
    // the person may still turn up.
    expect(HOLDING_TICKET_ORDER_STATUSES).toContain('disputed');
    expect(HOLDING_TICKET_ORDER_STATUSES).not.toContain('refunded');
  });
});

describe('ticketPartySize', () => {
  it('is one person per ticket', () => {
    expect(ticketPartySize(4)).toBe(4);
    expect(ticketPartySize(0)).toBe(0);
    expect(ticketPartySize(-3)).toBe(0);
  });
});

describe('the input schemas', () => {
  const tier = {
    name: 'Standard',
    priceMinor: 2_500,
    maxPerOrder: 10,
    position: 0,
    status: 'draft' as const,
  };

  it('refuses half an early bird', () => {
    expect(TicketTierInputSchema.safeParse({ ...tier, earlyBirdPriceMinor: 2_000 }).success).toBe(
      false,
    );
    expect(
      TicketTierInputSchema.safeParse({ ...tier, earlyBirdUntil: '2026-06-01T12:00:00.000Z' })
        .success,
    ).toBe(false);
    expect(
      TicketTierInputSchema.safeParse({
        ...tier,
        earlyBirdPriceMinor: 2_000,
        earlyBirdUntil: '2026-06-01T12:00:00.000Z',
      }).success,
    ).toBe(true);
  });

  it('refuses an early bird dearer than the standard price', () => {
    expect(
      TicketTierInputSchema.safeParse({
        ...tier,
        earlyBirdPriceMinor: 3_000,
        earlyBirdUntil: '2026-06-01T12:00:00.000Z',
      }).success,
    ).toBe(false);
  });

  it('refuses a percentage over 100%', () => {
    expect(
      TicketPromoInputSchema.safeParse({ code: 'HALF', kind: 'pct', value: 5_000 }).success,
    ).toBe(true);
    expect(
      TicketPromoInputSchema.safeParse({ code: 'FREE', kind: 'pct', value: 10_001 }).success,
    ).toBe(false);
    // A fixed discount of any size is legal: it floors at the price.
    expect(
      TicketPromoInputSchema.safeParse({ code: 'BIG', kind: 'fixed', value: 999_999 }).success,
    ).toBe(true);
  });
});
