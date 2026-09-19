/**
 * The consumables wallet (`PAY-2`; P68 · TASK-068; ADR-076).
 *
 * The task's acceptance is "ledger invariants; weekly grant + expiry". The
 * invariants are asserted here as a property: a reference wallet driven by an
 * arbitrary sequence of grants, purchases, spends, releases, expiries and
 * clock moves — written with the same pure rules the API uses (`spendOrder`,
 * `lotsDueToExpire`) — must satisfy `walletViolations` after every step, and
 * must never spend a credit that has expired. The API's integration suite
 * then checks the same function against the rows PostgreSQL holds.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  AdminSetConsumablePricesSchema,
  AdminUpdateConsumableSkuSchema,
  availableCredits,
  CONSUMABLE_FEATURE_KEYS,
  CONSUMABLE_KINDS,
  DatingSpentSchema,
  isFeatureKey,
  lotsDueToExpire,
  priceFor,
  spendOrder,
  walletGrantKey,
  WalletSpendSummarySchema,
  walletViolations,
  WALLET_LEDGER_REASONS,
  WALLET_REASON_SIGN,
  type WalletLedgerRow,
  type WalletLot,
} from '../src/index.js';

const T0 = Date.parse('2026-09-14T00:00:00.000Z');
const iso = (ms: number): string => new Date(ms).toISOString();

function lot(overrides: Partial<WalletLot> & Pick<WalletLot, 'id'>): WalletLot {
  return {
    kind: 'superswipe',
    source: 'purchase',
    quantity: 5,
    remaining: 5,
    expiresAt: null,
    createdAt: iso(T0),
    ...overrides,
  };
}

describe('vocabulary', () => {
  it('maps every kind onto a quota-kind feature key', () => {
    for (const kind of CONSUMABLE_KINDS) {
      expect(isFeatureKey(CONSUMABLE_FEATURE_KEYS[kind])).toBe(true);
    }
    expect(CONSUMABLE_FEATURE_KEYS).toEqual({
      superswipe: 'dating.superswipe',
      spotlight: 'dating.spotlight',
      note: 'dating.note',
    });
  });

  it('gives every reason a sign, crediting exactly the four that add', () => {
    expect(Object.keys(WALLET_REASON_SIGN).toSorted()).toEqual(
      [...WALLET_LEDGER_REASONS].toSorted(),
    );
    // P78: `revoke` takes back what is left of a refunded store pack.
    expect(WALLET_LEDGER_REASONS.filter((reason) => WALLET_REASON_SIGN[reason] === -1)).toEqual([
      'spend',
      'expire',
      'revoke',
    ]);
  });

  it('keys a weekly grant by account, kind and period end', () => {
    expect(walletGrantKey('u', 'note', '2026-09-21T00:00:00.000Z')).toBe(
      'grant:u:note:2026-09-21T00:00:00.000Z',
    );
  });

  it('keeps the dating copy of the spend summary identical to the wallet one', () => {
    expect(DatingSpentSchema.shape.kind.options).toEqual(
      WalletSpendSummarySchema.shape.kind.options,
    );
    expect(DatingSpentSchema.shape.from.options).toEqual(
      WalletSpendSummarySchema.shape.from.options,
    );
  });
});

describe('spendOrder', () => {
  const now = new Date(T0 + 1_000);

  it('spends the soonest expiry first and a never-expiring lot last', () => {
    const order = spendOrder(
      [
        lot({ id: 'forever' }),
        lot({ id: 'late', expiresAt: iso(T0 + 7 * 86_400_000) }),
        lot({ id: 'soon', source: 'grant', expiresAt: iso(T0 + 86_400_000) }),
      ],
      now,
    );
    expect(order.map((entry) => entry.id)).toEqual(['soon', 'late', 'forever']);
  });

  it('skips empty and expired lots, and treats expires_at as exclusive', () => {
    const order = spendOrder(
      [
        lot({ id: 'empty', remaining: 0 }),
        lot({ id: 'expired', expiresAt: iso(T0) }),
        lot({ id: 'edge', expiresAt: iso(T0 + 1_000) }),
        lot({ id: 'ok' }),
      ],
      now,
    );
    expect(order.map((entry) => entry.id)).toEqual(['ok']);
  });

  it('breaks ties by age, then id', () => {
    const order = spendOrder(
      [lot({ id: 'b' }), lot({ id: 'a' }), lot({ id: 'older', createdAt: iso(T0 - 1) })],
      now,
    );
    expect(order.map((entry) => entry.id)).toEqual(['older', 'a', 'b']);
  });

  it('counts only live credit as available', () => {
    expect(
      availableCredits([lot({ id: 'x', remaining: 2 }), lot({ id: 'y', expiresAt: iso(T0) })], now),
    ).toBe(2);
  });

  it('reports exactly the lots with credit past their expiry as due', () => {
    const due = lotsDueToExpire(
      [
        lot({ id: 'due', expiresAt: iso(T0) }),
        lot({ id: 'spent', remaining: 0, expiresAt: iso(T0) }),
        lot({ id: 'later', expiresAt: iso(T0 + 5_000) }),
      ],
      now,
    );
    expect(due.map((entry) => entry.id)).toEqual(['due']);
  });
});

describe('priceFor', () => {
  const prices = [
    { country: null, currency: 'USD', amount: 499 },
    { country: 'GB', currency: 'GBP', amount: 399 },
  ];

  it('quotes the country row, else the global row', () => {
    expect(priceFor(prices, 'GB')).toEqual(prices[1]);
    expect(priceFor(prices, 'FR')).toEqual(prices[0]);
    expect(priceFor(prices, null)).toEqual(prices[0]);
  });

  it('sells nothing where no row applies', () => {
    expect(priceFor([{ country: 'GB', currency: 'GBP', amount: 399 }], 'FR')).toBeNull();
  });

  it('refuses a price list naming a country twice or two global prices', () => {
    expect(
      AdminSetConsumablePricesSchema.safeParse({
        prices: [
          { country: null, currency: 'USD', amount: 1 },
          { country: null, currency: 'EUR', amount: 1 },
        ],
      }).success,
    ).toBe(false);
    expect(AdminUpdateConsumableSkuSchema.safeParse({}).success).toBe(false);
  });
});

describe('walletViolations', () => {
  it('accepts a consistent wallet', () => {
    const lots = [lot({ id: 'a', quantity: 2, remaining: 1 })];
    const ledger: WalletLedgerRow[] = [
      { kind: 'superswipe', lotId: 'a', delta: 2, reason: 'purchase', balanceAfter: 2 },
      { kind: 'superswipe', lotId: 'a', delta: -1, reason: 'spend', balanceAfter: 1 },
    ];
    expect(walletViolations({ kind: 'superswipe', balance: 1, lots, ledger })).toEqual([]);
  });

  it('names each broken rule', () => {
    const rules = walletViolations({
      kind: 'superswipe',
      balance: 3,
      lots: [lot({ id: 'a', quantity: 2, remaining: 3 })],
      ledger: [
        { kind: 'superswipe', lotId: 'a', delta: -2, reason: 'purchase', balanceAfter: 2 },
        { kind: 'superswipe', lotId: 'ghost', delta: 1, reason: 'spend', balanceAfter: 5 },
      ],
    }).map((violation) => violation.rule);
    expect(rules).toEqual(
      expect.arrayContaining([
        'delta_sign_matches_reason',
        'running_non_negative',
        'balance_after_chain',
        'balance_matches_ledger',
        'lot_remaining_in_range',
        'lot_matches_ledger',
        'ledger_names_known_lot',
      ]),
    );
  });
});

/*
 * ---------------------------------------------------------------------------
 * The property — a reference wallet under arbitrary operations
 * ---------------------------------------------------------------------------
 */

type Op =
  | { readonly op: 'grant'; readonly quantity: number; readonly ttlMs: number }
  | { readonly op: 'purchase'; readonly quantity: number; readonly ttlMs: number | null }
  | { readonly op: 'spend' }
  | { readonly op: 'release' }
  | { readonly op: 'tick'; readonly ms: number }
  | { readonly op: 'settle' };

const opArbitrary: fc.Arbitrary<Op> = fc.oneof(
  fc.record({
    op: fc.constant('grant' as const),
    quantity: fc.integer({ min: 1, max: 5 }),
    ttlMs: fc.integer({ min: 1, max: 10_000 }),
  }),
  fc.record({
    op: fc.constant('purchase' as const),
    quantity: fc.integer({ min: 1, max: 10 }),
    ttlMs: fc.option(fc.integer({ min: 1, max: 20_000 }), { nil: null }),
  }),
  fc.record({ op: fc.constant('spend' as const) }),
  fc.record({ op: fc.constant('release' as const) }),
  fc.record({ op: fc.constant('tick' as const), ms: fc.integer({ min: 0, max: 5_000 }) }),
  fc.record({ op: fc.constant('settle' as const) }),
);

/** The service's algorithm, restated over memory: settle first, then act. */
class ReferenceWallet {
  now = T0;
  balance = 0;
  lots: WalletLot[] = [];
  ledger: WalletLedgerRow[] = [];
  spends: { lotId: string }[] = [];
  private seq = 0;

  apply(op: Op): void {
    if (op.op === 'tick') {
      this.now += op.ms;
      return;
    }
    // Every touch settles expiry first, under the lock — the lazy half.
    this.settle();
    if (op.op === 'settle') return;
    if (op.op === 'grant' || op.op === 'purchase') {
      const id = `lot-${String((this.seq += 1))}`;
      const ttl = op.op === 'grant' ? op.ttlMs : op.ttlMs;
      this.lots.push(
        lot({
          id,
          source: op.op,
          quantity: op.quantity,
          remaining: op.quantity,
          expiresAt: ttl === null ? null : iso(this.now + ttl),
          createdAt: iso(this.now),
        }),
      );
      this.write(id, op.quantity, op.op);
      return;
    }
    if (op.op === 'spend') {
      const first = spendOrder(this.lots, new Date(this.now))[0];
      if (first === undefined) return;
      // The acceptance's second half: a spend never takes an expired credit.
      expect(first.expiresAt === null || Date.parse(first.expiresAt) > this.now).toBe(true);
      this.adjust(first.id, -1);
      this.write(first.id, -1, 'spend');
      this.spends.push({ lotId: first.id });
      return;
    }
    // release: hand back the most recent spend, into the lot it came from.
    const last = this.spends.pop();
    if (last === undefined) return;
    this.adjust(last.lotId, 1);
    this.write(last.lotId, 1, 'release');
  }

  private settle(): void {
    for (const due of lotsDueToExpire(this.lots, new Date(this.now))) {
      const amount = due.remaining;
      this.adjust(due.id, -amount);
      this.write(due.id, -amount, 'expire');
    }
  }

  private adjust(lotId: string, delta: number): void {
    this.lots = this.lots.map((entry) =>
      entry.id === lotId ? { ...entry, remaining: entry.remaining + delta } : entry,
    );
  }

  private write(lotId: string, delta: number, reason: WalletLedgerRow['reason']): void {
    this.balance += delta;
    this.ledger.push({ kind: 'superswipe', lotId, delta, reason, balanceAfter: this.balance });
  }
}

describe('the ledger invariants, as a property', () => {
  it('holds after every operation of any sequence', () => {
    fc.assert(
      fc.property(fc.array(opArbitrary, { maxLength: 60 }), (ops) => {
        const wallet = new ReferenceWallet();
        for (const op of ops) {
          wallet.apply(op);
          expect(
            walletViolations({
              kind: 'superswipe',
              balance: wallet.balance,
              lots: wallet.lots,
              ledger: wallet.ledger,
            }),
          ).toEqual([]);
        }
      }),
      { numRuns: 500 },
    );
  });

  it('leaves no live credit on a grant once its period has ended and the wallet is touched', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10 }),
        fc.integer({ min: 0, max: 10 }),
        (quantity, spends) => {
          const wallet = new ReferenceWallet();
          wallet.apply({ op: 'grant', quantity, ttlMs: 7 * 86_400_000 });
          for (let i = 0; i < spends; i += 1) wallet.apply({ op: 'spend' });
          wallet.apply({ op: 'tick', ms: 7 * 86_400_000 });
          wallet.apply({ op: 'settle' });
          expect(wallet.balance).toBe(0);
          expect(availableCredits(wallet.lots, new Date(wallet.now))).toBe(0);
          const expired = wallet.ledger.filter((row) => row.reason === 'expire');
          expect(expired.reduce((sum, row) => sum - row.delta, 0)).toBe(
            Math.max(quantity - spends, 0),
          );
        },
      ),
    );
  });
});
