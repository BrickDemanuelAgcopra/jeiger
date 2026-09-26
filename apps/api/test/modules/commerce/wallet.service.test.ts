/**
 * The consumables wallet (P68 · `PAY-2`; ADR-076).
 *
 * The task's acceptance is "ledger invariants; weekly grant + expiry". Both
 * are asserted here over an in-memory store that keeps the migration's CHECKs,
 * with a fake clock: a weekly allowance arrives as a grant lot at the first
 * touch of a period and expires at the period end the matrix reports — with
 * **no job having run** — and after every operation `walletViolations` over
 * the store's rows is empty. The integration suite asserts the same over
 * PostgreSQL.
 */

/* oxlint-disable no-await-in-loop -- spending is sequential by nature */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  CONSUMABLE_KINDS,
  walletViolations,
  type ConsumableKind,
  type Decision,
  type FeatureKey,
} from '@jeiger/contracts';

import { WalletRefusedError } from '../../../src/modules/commerce/wallet/wallet.port.js';
import { WalletService } from '../../../src/modules/commerce/wallet/wallet.service.js';
import { FakeWalletStore } from './support/wallet-fakes.js';

const USER = 'aaaaaaaa-6868-4868-8868-686868686868';
const ENTITLEMENT = { userId: USER, audience: 'consumer' as const, country: 'GB' };
const MONDAY = new Date('2026-09-14T00:00:00.000Z');
const DAY = 86_400_000;

/** A resolver whose answer for a quota key is a weekly period ending the next Monday after `now`. */
class WeeklyResolver {
  now = MONDAY;
  /** Weekly allowance per key; absent → `plan` denial; `null` → unlimited. */
  readonly limits = new Map<FeatureKey, number | null>();
  readonly denials = new Map<FeatureKey, Decision>();

  async can(_context: unknown, key: FeatureKey): Promise<Decision> {
    const denied = this.denials.get(key);
    if (denied !== undefined) return denied;
    if (!this.limits.has(key)) return { allowed: false, reason: 'plan' };
    const limit = this.limits.get(key) ?? null;
    const weeks = Math.floor((this.now.getTime() - MONDAY.getTime()) / (7 * DAY));
    const resetsAt = new Date(MONDAY.getTime() + (weeks + 1) * 7 * DAY).toISOString();
    return {
      allowed: true,
      entitlement:
        limit === null
          ? { limit: null, remaining: null, resetsAt: null }
          : { limit, remaining: limit, resetsAt },
    };
  }
}

let store: FakeWalletStore;
let resolver: WeeklyResolver;
let wallet: WalletService;

function spendRequest(kind: ConsumableKind, key: string) {
  return {
    userId: USER,
    kind,
    entitlement: ENTITLEMENT,
    reference: `${kind}:target`,
    idempotencyKey: key,
  };
}

async function assertInvariants(): Promise<void> {
  for (const kind of CONSUMABLE_KINDS) {
    const violations = walletViolations({
      kind,
      balance: await store.balanceOf(USER, kind),
      lots: await store.allLots(USER, kind),
      ledger: await store.ledgerOf(USER, kind),
    });
    expect(violations, kind).toEqual([]);
  }
}

beforeEach(() => {
  store = new FakeWalletStore();
  resolver = new WeeklyResolver();
  wallet = new WalletService(store as never, resolver as never);
});

describe('weekly grant + expiry (the acceptance)', () => {
  it('grants the allowance at the first touch of a week and expires what is left at its end', async () => {
    resolver.limits.set('dating.superswipe', 3);
    let now = new Date(MONDAY.getTime() + 2 * DAY);
    resolver.now = now;

    const first = await wallet.spend(spendRequest('superswipe', 'k1'), now);
    expect(first).toMatchObject({ from: 'grant', available: 2 });
    expect(store.reasonsOf(USER, 'superswipe')).toEqual(['grant', 'spend']);
    expect(store.lots[0]?.expiresAt?.toISOString()).toBe('2026-09-21T00:00:00.000Z');
    await assertInvariants();

    // The period ends; nothing ran. The next touch settles the old grant and makes the new one.
    now = new Date('2026-09-21T00:00:00.000Z');
    resolver.now = now;
    const second = await wallet.spend(spendRequest('superswipe', 'k2'), now);
    expect(second).toMatchObject({ from: 'grant', available: 2 });
    expect(store.reasonsOf(USER, 'superswipe')).toEqual([
      'grant',
      'spend',
      'expire',
      'grant',
      'spend',
    ]);
    expect(store.ledger.find((row) => row.reason === 'expire')?.delta).toBe(-2);
    await assertInvariants();
  });

  it('grants a period once, whatever the number of touches', async () => {
    resolver.limits.set('dating.note', 2);
    resolver.now = MONDAY;
    await wallet.view(USER, ENTITLEMENT, MONDAY);
    await wallet.view(USER, ENTITLEMENT, new Date(MONDAY.getTime() + 1_000));
    await wallet.spend(spendRequest('note', 'n1'), new Date(MONDAY.getTime() + 2_000));
    expect(store.reasonsOf(USER, 'note')).toEqual(['grant', 'spend']);
    await assertInvariants();
  });

  it('refuses once the week is spent, and says when it refills', async () => {
    resolver.limits.set('dating.superswipe', 1);
    await wallet.spend(spendRequest('superswipe', 'a'), MONDAY);
    const refused = await wallet
      .spend(spendRequest('superswipe', 'b'), MONDAY)
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(WalletRefusedError);
    expect((refused as WalletRefusedError).refusal).toEqual({
      kind: 'insufficient',
      resetsAt: '2026-09-21T00:00:00.000Z',
    });
    await assertInvariants();
  });

  it('lets the sweep expire a wallet nobody touches', async () => {
    resolver.limits.set('dating.spotlight', 2);
    await wallet.view(USER, ENTITLEMENT, MONDAY);
    expect(await wallet.settleDue(new Date('2026-09-20T23:59:59.000Z'), 10)).toBe(0);
    expect(await wallet.settleDue(new Date('2026-09-21T00:00:00.000Z'), 10)).toBe(1);
    expect(store.reasonsOf(USER, 'spotlight')).toEqual(['grant', 'expire']);
    expect(await store.balanceOf(USER, 'spotlight')).toBe(0);
    await assertInvariants();
  });
});

describe('what spends first', () => {
  it('spends the weekly grant before a purchased pack', async () => {
    await wallet.creditPurchase(
      {
        userId: USER,
        kind: 'superswipe',
        quantity: 5,
        expiresAt: null,
        transactionId: 't1',
        skuId: 's1',
      },
      MONDAY,
    );
    resolver.limits.set('dating.superswipe', 1);
    expect((await wallet.spend(spendRequest('superswipe', 'x1'), MONDAY)).from).toBe('grant');
    expect((await wallet.spend(spendRequest('superswipe', 'x2'), MONDAY)).from).toBe('purchase');
    await assertInvariants();
  });

  it('lets a Free account spend a purchased pack — a plan denial only means no grant', async () => {
    await wallet.creditPurchase(
      {
        userId: USER,
        kind: 'note',
        quantity: 1,
        expiresAt: null,
        transactionId: 't2',
        skuId: 's1',
      },
      MONDAY,
    );
    expect(await wallet.spend(spendRequest('note', 'y1'), MONDAY)).toMatchObject({
      from: 'purchase',
      available: 0,
    });
    await expect(wallet.spend(spendRequest('note', 'y2'), MONDAY)).rejects.toBeInstanceOf(
      WalletRefusedError,
    );
    await assertInvariants();
  });

  it('a receipt carries the boost terms of the pack the credit was bought from (TASK-092g)', async () => {
    store.skuBoosts.set('spot-pack', { minutes: 180, multiplier: 1.5 });
    await wallet.creditPurchase(
      {
        userId: USER,
        kind: 'spotlight',
        quantity: 1,
        expiresAt: null,
        transactionId: 't-boost',
        skuId: 'spot-pack',
      },
      MONDAY,
    );
    await wallet.creditPurchase(
      {
        userId: USER,
        kind: 'spotlight',
        quantity: 1,
        expiresAt: null,
        transactionId: 't-plain',
        skuId: 'plain-pack',
      },
      MONDAY,
    );
    const receipts = [
      await wallet.spend(spendRequest('spotlight', 'b1'), MONDAY),
      await wallet.spend(spendRequest('spotlight', 'b2'), MONDAY),
    ];
    const terms = receipts.map((receipt) => receipt.boost);
    expect(terms).toHaveLength(2);
    expect(terms).toContainEqual(null);
    expect(terms).toContainEqual({ minutes: 180, multiplier: 1.5 });
    // A replay answers the terms it spent under.
    const first = receipts[0]!;
    expect((await wallet.spend(spendRequest('spotlight', 'b1'), MONDAY)).boost).toEqual(
      first.boost,
    );
  });

  it('refuses outright when the pipeline refuses before the plan — a pack does not buy past Date Mode', async () => {
    await wallet.creditPurchase(
      {
        userId: USER,
        kind: 'superswipe',
        quantity: 3,
        expiresAt: null,
        transactionId: 't3',
        skuId: 's1',
      },
      MONDAY,
    );
    resolver.denials.set('dating.superswipe', { allowed: false, reason: 'mode' });
    const refused = await wallet
      .spend(spendRequest('superswipe', 'z'), MONDAY)
      .catch((error: unknown) => error);
    expect((refused as WalletRefusedError).refusal).toEqual({ kind: 'denied', reason: 'mode' });
    expect(store.reasonsOf(USER, 'superswipe')).toEqual(['purchase']);
  });

  it('counts nothing under an unlimited grant', async () => {
    resolver.limits.set('dating.superswipe', null);
    expect(await wallet.spend(spendRequest('superswipe', 'u'), MONDAY)).toMatchObject({
      from: 'unlimited',
      available: null,
      lotId: null,
      boost: null,
    });
    expect(store.ledger).toEqual([]);
  });

  it('never spends an expired purchase', async () => {
    await wallet.creditPurchase(
      {
        userId: USER,
        kind: 'spotlight',
        quantity: 2,
        expiresAt: new Date(MONDAY.getTime() + DAY),
        transactionId: 't4',
        skuId: 's1',
      },
      MONDAY,
    );
    await expect(
      wallet.spend(spendRequest('spotlight', 'e'), new Date(MONDAY.getTime() + DAY)),
    ).rejects.toBeInstanceOf(WalletRefusedError);
    expect(store.reasonsOf(USER, 'spotlight')).toEqual(['purchase', 'expire']);
    await assertInvariants();
  });
});

describe('release and idempotency', () => {
  it('hands a credit back once, however many times it is released', async () => {
    resolver.limits.set('dating.superswipe', 2);
    const receipt = await wallet.spend(spendRequest('superswipe', 'r'), MONDAY);
    await wallet.release(receipt, MONDAY);
    await wallet.release(receipt, MONDAY);
    expect(store.reasonsOf(USER, 'superswipe')).toEqual(['grant', 'spend', 'release']);
    expect(await store.balanceOf(USER, 'superswipe')).toBe(2);
    await assertInvariants();
  });

  it('answers a replayed key with the recorded spend instead of spending again', async () => {
    resolver.limits.set('dating.note', 3);
    await wallet.spend(spendRequest('note', 'same'), MONDAY);
    const replay = await wallet.spend(spendRequest('note', 'same'), MONDAY);
    expect(replay.from).toBe('grant');
    expect(store.reasonsOf(USER, 'note')).toEqual(['grant', 'spend']);
  });

  it('settles a lot that expired between the spend and its release', async () => {
    resolver.limits.set('dating.superswipe', 1);
    const receipt = await wallet.spend(spendRequest('superswipe', 'late'), MONDAY);
    await wallet.release(receipt, new Date('2026-09-21T00:00:01.000Z'));
    expect(store.reasonsOf(USER, 'superswipe')).toEqual(['grant', 'spend', 'release', 'expire']);
    expect(await store.balanceOf(USER, 'superswipe')).toBe(0);
    await assertInvariants();
  });

  it('does nothing for an unlimited receipt or none', async () => {
    await wallet.release(null);
    await wallet.release({
      userId: USER,
      kind: 'note',
      from: 'unlimited',
      available: null,
      lotId: null,
      boost: null,
      idempotencyKey: 'u',
    });
    expect(store.ledger).toEqual([]);
  });
});

describe('purchases', () => {
  it('credits a transaction once', async () => {
    const credit = {
      userId: USER,
      kind: 'note' as const,
      quantity: 5,
      expiresAt: null,
      transactionId: 'txn',
      skuId: 'sku',
    };
    expect(await wallet.creditPurchase(credit, MONDAY)).toBe(true);
    expect(await wallet.creditPurchase(credit, MONDAY)).toBe(false);
    expect(await store.balanceOf(USER, 'note')).toBe(5);
    await assertInvariants();
  });
});

describe('the view', () => {
  it('shows each kind’s allowance, live lots in spending order and the latest ledger rows', async () => {
    resolver.limits.set('dating.superswipe', 2);
    await wallet.creditPurchase(
      {
        userId: USER,
        kind: 'superswipe',
        quantity: 5,
        expiresAt: null,
        transactionId: 'v',
        skuId: 's',
      },
      MONDAY,
    );
    const view = await wallet.view(USER, ENTITLEMENT, MONDAY);
    const superswipe = view.kinds.find((entry) => entry.kind === 'superswipe');
    expect(superswipe).toMatchObject({
      available: 7,
      allowance: {
        granted: true,
        unlimited: false,
        limit: 2,
        resetsAt: '2026-09-21T00:00:00.000Z',
      },
    });
    expect(superswipe?.lots.map((lot) => lot.source)).toEqual(['grant', 'purchase']);
    expect(view.kinds.find((entry) => entry.kind === 'note')?.allowance.granted).toBe(false);
    expect(view.ledger[0]?.reason).toBe('grant');
  });
});
