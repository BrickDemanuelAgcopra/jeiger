/**
 * `WalletService` — the branches `wallet.service.test.ts` does not reach
 * (P68 · ADR-076; P78 · ADR-086 §5 revocation).
 *
 * A refunded pack takes back only what is left, once per transaction; a
 * release that finds no spend (or a replayed release) moves nothing; the
 * allowance read turns a malformed matrix answer (a limit with no period end,
 * a period already over, a limit of zero) into "nothing granted" rather than
 * credits that never reset. Invariants are checked over the fake's rows after
 * each operation, as the sibling file does.
 */

import { describe, expect, it } from 'vitest';
import {
  CONSUMABLE_KINDS,
  walletViolations,
  type ConsumableKind,
  type Decision,
} from '@jeiger/contracts';

import { WalletService } from '../../../src/modules/commerce/wallet/wallet.service.js';
import { FakeWalletStore } from './support/wallet-fakes.js';

const USER = 'aaaaaaaa-6868-4868-8868-686868686869';
const ENTITLEMENT = { userId: USER, audience: 'consumer' as const, country: 'GB' };
const NOW = new Date('2026-09-14T00:00:00.000Z');
const DAY = 86_400_000;

/** The fake store, plus the one read the revocation path adds (P78). */
class RevocableStore extends FakeWalletStore {
  async lotByTransaction(_manager: unknown, transactionId: string) {
    const lot = this.lots.find((entry) => entry.transactionId === transactionId);
    return lot === undefined
      ? null
      : {
          id: lot.id,
          userId: lot.userId,
          kind: lot.kind,
          source: lot.source,
          quantity: lot.quantity,
          remaining: lot.remaining,
          expiresAt: lot.expiresAt?.toISOString() ?? null,
          createdAt: lot.createdAt.toISOString(),
        };
  }
}

/** A resolver that answers one fixed decision for every key. */
function resolverAnswering(decision: Decision) {
  return { can: async () => decision };
}

function build(decision: Decision = { allowed: false, reason: 'plan' }) {
  const store = new RevocableStore();
  return { store, wallet: new WalletService(store as never, resolverAnswering(decision) as never) };
}

async function assertInvariants(store: FakeWalletStore): Promise<void> {
  const reads = await Promise.all(
    CONSUMABLE_KINDS.map(async (kind) => ({
      kind,
      balance: await store.balanceOf(USER, kind),
      lots: await store.allLots(USER, kind),
      ledger: await store.ledgerOf(USER, kind),
    })),
  );
  for (const read of reads) expect(walletViolations(read), read.kind).toEqual([]);
}

const pack = (kind: ConsumableKind, quantity: number, transactionId: string) => ({
  userId: USER,
  kind,
  quantity,
  expiresAt: null,
  transactionId,
  skuId: 'sku',
});

describe('revokePurchase', () => {
  it('takes back what is left of a refunded pack, once', async () => {
    const { store, wallet } = build();
    await wallet.creditPurchase(pack('note', 5, 'txn-1'), NOW);
    await wallet.spend(
      {
        userId: USER,
        kind: 'note',
        entitlement: ENTITLEMENT,
        reference: 'note:x',
        idempotencyKey: 'spend-1',
      },
      NOW,
    );

    expect(await wallet.revokePurchase('txn-1', NOW)).toBe(4);
    expect(await wallet.revokePurchase('txn-1', NOW)).toBe(0);

    expect(await store.balanceOf(USER, 'note')).toBe(0);
    expect(store.ledger.at(-1)).toMatchObject({
      reason: 'revoke',
      delta: -4,
      reference: 'transaction:txn-1',
      idempotencyKey: 'revoke:txn-1',
    });
    await assertInvariants(store);
  });

  it('takes nothing for a transaction that bought no lot, or a lot already empty', async () => {
    const { store, wallet } = build();
    await wallet.creditPurchase(pack('superswipe', 1, 'txn-2'), NOW);
    await wallet.spend(
      {
        userId: USER,
        kind: 'superswipe',
        entitlement: ENTITLEMENT,
        reference: 'r',
        idempotencyKey: 'spend-2',
      },
      NOW,
    );

    expect(await wallet.revokePurchase('txn-none', NOW)).toBe(0);
    expect(await wallet.revokePurchase('txn-2', NOW)).toBe(0);
    expect(store.ledger.map((row) => row.reason)).toEqual(['purchase', 'spend']);
  });
});

describe('release', () => {
  it('moves nothing when the receipt’s key recorded no spend', async () => {
    const { store, wallet } = build();
    await wallet.creditPurchase(pack('note', 2, 'txn-3'), NOW);
    const lotId = store.lots[0]?.id ?? null;

    await wallet.release(
      {
        userId: USER,
        kind: 'note',
        from: 'purchase',
        available: 2,
        lotId,
        boost: null,
        idempotencyKey: 'never-spent',
      } as never,
      NOW,
    );

    expect(await store.balanceOf(USER, 'note')).toBe(2);
    expect(store.ledger).toHaveLength(1);
  });

  it('logs rather than throws when the store fails', async () => {
    const { store, wallet } = build();
    store.transaction = async () => {
      throw 'store unreachable';
    };

    await expect(
      wallet.release(
        { userId: USER, kind: 'note', lotId: 'lot', idempotencyKey: 'k' } as never,
        NOW,
      ),
    ).resolves.toBeUndefined();
  });
});

describe('a replayed spend', () => {
  it('reports a purchase when the lot it came from is no longer known', async () => {
    const { store, wallet } = build();
    await wallet.creditPurchase(pack('note', 3, 'txn-4'), NOW);
    const request = {
      userId: USER,
      kind: 'note' as const,
      entitlement: ENTITLEMENT,
      reference: 'note:y',
      idempotencyKey: 'spend-4',
    };
    await wallet.spend(request, NOW);
    store.lotSource = async () => null;

    expect(await wallet.spend(request, NOW)).toMatchObject({ from: 'purchase', available: 2 });
  });
});

const allowed = (entitlement: Record<string, unknown> | undefined): Decision =>
  ({ allowed: true, ...(entitlement === undefined ? {} : { entitlement }) }) as Decision;

describe('allowance answers the wallet cannot grant from', () => {
  it('reads an allowed decision with no entitlement as unlimited', async () => {
    const { wallet } = build(allowed(undefined));

    expect(await wallet.allowanceOf(ENTITLEMENT, 'note')).toEqual({
      blocked: false,
      allowance: { granted: true, unlimited: true, limit: null, resetsAt: null },
    });
  });

  it('reads a limit with no period end as a limit with no reset', async () => {
    const { wallet } = build(allowed({ limit: 3, remaining: 3 }));

    expect(await wallet.allowanceOf(ENTITLEMENT, 'note')).toMatchObject({
      allowance: { granted: true, unlimited: false, limit: 3, resetsAt: null },
    });
  });

  it.each([
    ['a limit with no period end', { limit: 3, remaining: 3, resetsAt: null }],
    [
      'a period already over',
      { limit: 3, remaining: 3, resetsAt: new Date(NOW.getTime() - DAY).toISOString() },
    ],
    [
      'a limit of zero',
      { limit: 0, remaining: 0, resetsAt: new Date(NOW.getTime() + DAY).toISOString() },
    ],
  ])('grants nothing for %s', async (_label, entitlement) => {
    const { store, wallet } = build(allowed(entitlement));

    const view = await wallet.view(USER, ENTITLEMENT, NOW);

    expect(store.lots).toHaveLength(0);
    expect(view.kinds.every((kind) => kind.available === 0)).toBe(true);
  });

  it('shows a blocked kind as not granted', async () => {
    const { wallet } = build({ allowed: false, reason: 'mode' } as Decision);

    const view = await wallet.view(USER, ENTITLEMENT, NOW);

    expect(view.kinds[0]?.allowance).toEqual({
      granted: false,
      unlimited: false,
      limit: null,
      resetsAt: null,
    });
  });
});
