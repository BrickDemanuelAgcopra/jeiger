/**
 * P102a · `RPS-8`: the compliance guard, the coin ledger's invariants and the
 * earning rules (PDD §9.4).
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  AdminVirtualGoodCreateSchema,
  CASH_OUT_TERMS,
  COIN_LEDGER_REASONS,
  COIN_REASON_SIGN,
  DEFAULT_SEAT_COSMETICS,
  RANDOM_CONTAINER_TERMS,
  RpsRoomCosmeticsSchema,
  RpsRoomViewSchema,
  RpsSeatCosmeticsSchema,
  VirtualGoodEquipRequestSchema,
  VirtualGoodGiftRequestSchema,
  VirtualGoodPurchaseRequestSchema,
  coinLedgerViolations,
  complianceTokens,
  earnAmount,
  earnsFromGame,
  pickDrop,
  virtualGoodCatalogueViolations,
  virtualGoodComplianceViolations,
  type CoinLedgerReason,
  type VirtualGoodComplianceInput,
} from '../src/index.js';

const arena: VirtualGoodComplianceInput = {
  sku: 'phobos',
  kind: 'arena_theme',
  name: 'Phobos',
  description: 'A red moon over the arena floor.',
  dropRate: null,
  priceCoins: 400,
  defaultOwned: false,
  assets: { floor: '#140b0b', grid: '#3d1f1f', accent: '#f59e0b' },
};

const reasons = (item: VirtualGoodComplianceInput) =>
  virtualGoodComplianceViolations(item).map((violation) => violation.reason);

const dropItem = (sku: string, dropRate: number | null, active = true) => ({
  sku,
  dropRate,
  active,
});

describe('virtualGoodComplianceViolations — the compliance guard', () => {
  it('passes a cosmetic with its kind’s assets', () => {
    expect(reasons(arena)).toEqual([]);
    expect(reasons({ ...arena, sku: 'wave', kind: 'emote', assets: { glyph: '👋' } })).toEqual([]);
    expect(
      reasons({ ...arena, sku: 'fx', kind: 'animation', assets: { animation: 'confetti' } }),
    ).toEqual([]);
  });

  it('refuses a kind that is not cosmetic', () => {
    expect(reasons({ ...arena, kind: 'coin_bundle' })).toContain('not_cosmetic');
    expect(reasons({ ...arena, kind: 'voucher' })).toContain('not_cosmetic');
  });

  it.each([
    ['name', { name: 'Cash out skin' }],
    ['description', { description: 'Redeemable for a free coffee' }],
    ['sku', { sku: 'gold_payout' }],
    [
      'an asset key',
      { assets: { floor: '#000000', grid: '#000000', accent: '#000000', cashValue: 5 } },
    ],
    ['a camelCase asset key', { assets: { withdrawLimit: 1 } }],
    ['a nested asset value', { assets: { meta: { note: 'tradeable on the market' } } }],
    ['wagering words', { description: 'Wager it on your next match' }],
  ])('refuses cash-out semantics in %s', (_where, change) => {
    expect(reasons({ ...arena, ...change })).toContain('cash_out_semantics');
  });

  it('matches whole words, not substrings', () => {
    expect(reasons({ ...arena, description: 'An alphabet of stars, cashmere soft.' })).toEqual([]);
  });

  it('refuses a container of random contents', () => {
    expect(reasons({ ...arena, name: 'Mystery crate' })).toContain('paid_randomness');
    expect(reasons({ ...arena, description: 'Contents chosen at random' })).toContain(
      'paid_randomness',
    );
  });

  it('refuses assets that do not match the kind, unknown keys included', () => {
    expect(reasons({ ...arena, assets: { floor: '#140b0b' } })).toContain('invalid_assets');
    expect(
      reasons({ ...arena, assets: { ...(arena.assets as object), hands: '#ffffff' } }),
    ).toContain('invalid_assets');
    expect(reasons({ ...arena, kind: 'animation', assets: { animation: 'explode' } })).toContain(
      'invalid_assets',
    );
  });

  it('refuses a free default that is also sold or dropped', () => {
    expect(reasons({ ...arena, defaultOwned: true })).toContain('default_priced');
    expect(reasons({ ...arena, defaultOwned: true, priceCoins: null, dropRate: 0.1 })).toContain(
      'default_priced',
    );
    expect(reasons({ ...arena, defaultOwned: true, priceCoins: null })).toEqual([]);
  });

  it('property: any item carrying a forbidden word anywhere is refused', () => {
    const terms = [...CASH_OUT_TERMS, ...RANDOM_CONTAINER_TERMS];
    fc.assert(
      fc.property(
        fc.constantFrom(...terms),
        fc.constantFrom('name', 'description', 'assetKey', 'assetValue'),
        fc.constantFrom('', 'Shiny ', 'the_'),
        (term, where, prefix) => {
          const text = `${prefix}${term}`;
          const item: VirtualGoodComplianceInput =
            where === 'name'
              ? { ...arena, name: text }
              : where === 'description'
                ? { ...arena, description: `${text} today` }
                : where === 'assetKey'
                  ? { ...arena, assets: { ...(arena.assets as object), [text]: 1 } }
                  : { ...arena, assets: { ...(arena.assets as object), note: text } };
          const found = reasons(item);
          return found.includes('cash_out_semantics') || found.includes('paid_randomness');
        },
      ),
    );
  });

  it('tokenises camelCase, snake_case and punctuation', () => {
    expect(complianceTokens('cashOut_now-Redeem!')).toEqual(['cash', 'out', 'now', 'redeem']);
  });

  it('refuses an active catalogue whose drop rates exceed one', () => {
    expect(virtualGoodCatalogueViolations([dropItem('a', 0.6), dropItem('b', 0.4)])).toEqual([]);
    expect(
      virtualGoodCatalogueViolations([dropItem('a', 0.1), dropItem('b', 0.2), dropItem('c', 0.7)]),
    ).toEqual([]);
    expect(
      virtualGoodCatalogueViolations([dropItem('a', 0.6), dropItem('b', 0.5)])[0]?.reason,
    ).toBe('drop_rates_exceed_one');
    expect(virtualGoodCatalogueViolations([dropItem('a', 0.6), dropItem('b', 0.5, false)])).toEqual(
      [],
    );
  });

  it('accepts the admin create body only with a known kind, and defaults it off sale', () => {
    const parsed = AdminVirtualGoodCreateSchema.parse({
      sku: 'tycho',
      kind: 'arena_theme',
      name: 'Tycho',
      assets: { floor: '#070d14', grid: '#173042', accent: '#a78bfa' },
    });
    expect(parsed).toMatchObject({
      active: false,
      priceCoins: null,
      dropRate: null,
      rarity: 'common',
    });
    expect(AdminVirtualGoodCreateSchema.safeParse({ ...parsed, kind: 'cash' }).success).toBe(false);
  });
});

describe('the coin ledger — no transfer exists', () => {
  it('has no reason that moves coins to another account', () => {
    expect(COIN_LEDGER_REASONS).not.toContain('transfer');
    expect(COIN_LEDGER_REASONS).not.toContain('gift');
  });

  it('names no coin recipient in any request; a gift names an item', () => {
    expect(Object.keys(VirtualGoodPurchaseRequestSchema.shape)).toEqual(['itemId']);
    expect(Object.keys(VirtualGoodGiftRequestSchema.shape).toSorted()).toEqual([
      'itemId',
      'recipientUserId',
    ]);
    expect(
      VirtualGoodGiftRequestSchema.safeParse({
        itemId: crypto.randomUUID(),
        recipientUserId: crypto.randomUUID(),
        coins: 5,
      }).success,
    ).toBe(false);
  });
});

/** Replays moves the way the service does: a debit that would overdraw is refused. */
const replay = (moves: readonly { reason: CoinLedgerReason; size: number }[]) => {
  const rows: { reason: CoinLedgerReason; delta: number; balanceAfter: number }[] = [];
  let balance = 0;
  for (const move of moves) {
    const delta = COIN_REASON_SIGN[move.reason] * move.size;
    if (balance + delta < 0) continue;
    balance += delta;
    rows.push({ reason: move.reason, delta, balanceAfter: balance });
  }
  return { balance, rows };
};

describe('coinLedgerViolations — the invariants', () => {
  const ledgerArb = fc.array(
    fc.record({
      reason: fc.constantFrom(...COIN_LEDGER_REASONS),
      size: fc.integer({ min: 1, max: 500 }),
    }),
    { maxLength: 40 },
  );

  it('property: a ledger written by the service rules has no violation', () => {
    fc.assert(
      fc.property(ledgerArb, (moves) => {
        const { balance, rows } = replay(moves);
        return coinLedgerViolations({ balance, ledger: rows }).length === 0;
      }),
    );
  });

  it('property: tampering with any row is caught', () => {
    fc.assert(
      fc.property(
        ledgerArb.filter((moves) => replay(moves).rows.length > 0),
        fc.nat(),
        fc.constantFrom('delta', 'balanceAfter', 'balance', 'sign'),
        (moves, pick, how) => {
          const { balance, rows } = replay(moves);
          const index = pick % rows.length;
          const row = rows[index]!;
          const ledger = rows.slice();
          let snapshot = balance;
          if (how === 'delta') ledger[index] = { ...row, delta: row.delta + 1 };
          else if (how === 'balanceAfter')
            ledger[index] = { ...row, balanceAfter: row.balanceAfter + 1 };
          else if (how === 'balance') snapshot = balance + 1;
          else ledger[index] = { ...row, delta: -row.delta };
          return coinLedgerViolations({ balance: snapshot, ledger }).length > 0;
        },
      ),
    );
  });

  it('names an overdraft and a wrong sign', () => {
    const rules = coinLedgerViolations({
      balance: -5,
      ledger: [{ reason: 'spend', delta: -5, balanceAfter: -5 }],
    }).map((violation) => violation.rule);
    expect(rules).toEqual(expect.arrayContaining(['balance_non_negative', 'running_non_negative']));
    expect(
      coinLedgerViolations({
        balance: 5,
        ledger: [{ reason: 'spend', delta: 5, balanceAfter: 5 }],
      }).map((violation) => violation.rule),
    ).toEqual(['delta_sign_matches_reason']);
  });
});

describe('earning', () => {
  it('earns only from a game decided by play — winner and loser alike', () => {
    expect(earnsFromGame({ winner: 'challenger', forfeitedBy: null, fallbackReason: null })).toBe(
      true,
    );
    expect(
      earnsFromGame({ winner: 'challengee', forfeitedBy: 'challenger', fallbackReason: null }),
    ).toBe(false);
    expect(earnsFromGame({ winner: null, forfeitedBy: null, fallbackReason: 'outage' })).toBe(
      false,
    );
    expect(earnsFromGame({ winner: null, forfeitedBy: null, fallbackReason: null })).toBe(false);
  });

  it('property: never exceeds the per-game amount or the daily cap', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000 }),
        fc.integer({ min: 0, max: 100_000 }),
        fc.integer({ min: -10, max: 200_000 }),
        (perGame, dailyCap, earnedToday) => {
          const amount = earnAmount({ perGame, dailyCap }, earnedToday);
          const already = Math.max(0, earnedToday);
          const withinCap = already >= dailyCap ? amount === 0 : already + amount <= dailyCap;
          return amount >= 0 && amount <= perGame && withinCap;
        },
      ),
    );
  });

  it('drops by laying the rates end to end in SKU order, and never a duplicate', () => {
    const a = { id: 'id-a', sku: 'a', dropRate: 0.25, active: true };
    const b = { id: 'id-b', sku: 'b', dropRate: 0.25, active: true };
    const off = { id: 'id-c', sku: 'c', dropRate: 0.5, active: false };
    const items = [b, off, a];
    expect(pickDrop(items, new Set(), 0.1)).toBe(a);
    expect(pickDrop(items, new Set(), 0.3)).toBe(b);
    expect(pickDrop(items, new Set(), 0.6)).toBeNull();
    expect(pickDrop(items, new Set(['id-a']), 0.1)).toBeNull();
    expect(pickDrop(items, new Set(), 1)).toBeNull();
    expect(pickDrop(items, new Set(), Number.NaN)).toBeNull();
  });
});

describe('the room reads each seat’s cosmetics at join', () => {
  it('accepts the defaults and an equipped seat; refuses free text as an emote', () => {
    expect(RpsSeatCosmeticsSchema.parse(DEFAULT_SEAT_COSMETICS)).toEqual(DEFAULT_SEAT_COSMETICS);
    expect(
      RpsRoomCosmeticsSchema.safeParse({
        challenger: DEFAULT_SEAT_COSMETICS,
        challengee: { ...DEFAULT_SEAT_COSMETICS, skin: 'ember', victoryAnimation: 'confetti' },
      }).success,
    ).toBe(true);
    expect(
      RpsRoomCosmeticsSchema.safeParse({
        challenger: { ...DEFAULT_SEAT_COSMETICS, emotes: ['Free text!'] },
        challengee: DEFAULT_SEAT_COSMETICS,
      }).success,
    ).toBe(false);
  });

  it('leaves the per-poll room view without them (P59’s read budget)', () => {
    expect(Object.keys(RpsRoomViewSchema.shape)).not.toContain('cosmetics');
  });

  it('refuses an equip request that names nothing or an unknown slot', () => {
    expect(VirtualGoodEquipRequestSchema.safeParse({}).success).toBe(false);
    expect(VirtualGoodEquipRequestSchema.safeParse({ hands: null }).success).toBe(false);
    expect(VirtualGoodEquipRequestSchema.safeParse({ skin: null }).success).toBe(true);
  });
});
