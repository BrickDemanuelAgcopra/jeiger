/**
 * An in-memory `WalletStore` with the same surface and the same CHECKs the
 * migration states (P68 · `PAY-2`): `remaining ∈ [0, quantity]`,
 * `balance ≥ 0`, `balance_after ≥ 0`, a delta whose sign matches its reason,
 * and the two unique keys (`grant_key`, `transaction_id`). A write that would
 * break one throws, the way PostgreSQL would, so a service bug surfaces here
 * rather than only in the integration suite.
 */

import {
  WALLET_REASON_SIGN,
  type ConsumableKind,
  type WalletLedgerReason,
  type WalletLotSource,
} from '@jeiger/contracts';

import type {
  NewLedgerRow,
  NewLot,
  StoredLedgerRow,
  StoredLot,
} from '../../../../src/modules/commerce/wallet/wallet.store.js';

interface MutableLot {
  id: string;
  userId: string | null;
  kind: ConsumableKind;
  source: WalletLotSource;
  quantity: number;
  remaining: number;
  expiresAt: Date | null;
  grantKey: string | null;
  transactionId: string | null;
  skuId: string | null;
  createdAt: Date;
}

const MANAGER = Symbol('fake-wallet-manager');

export class FakeWalletStore {
  readonly lots: MutableLot[] = [];
  readonly ledger: StoredLedgerRow[] = [];
  readonly balances = new Map<string, number>();
  readonly locks: string[] = [];
  private sequence = 0;

  async transaction<T>(work: (manager: never) => Promise<T>): Promise<T> {
    const lots = this.lots.map((lot) => ({ ...lot }));
    const ledger = [...this.ledger];
    const balances = new Map(this.balances);
    try {
      return await work(MANAGER as never);
    } catch (error) {
      this.lots.splice(0, this.lots.length, ...lots);
      this.ledger.splice(0, this.ledger.length, ...ledger);
      this.balances.clear();
      for (const [key, value] of balances) this.balances.set(key, value);
      throw error;
    }
  }

  async lock(_manager: unknown, userId: string): Promise<void> {
    this.locks.push(userId);
  }

  async lotsWithCredit(
    _manager: unknown,
    userId: string,
    kind?: ConsumableKind,
  ): Promise<StoredLot[]> {
    return this.lots
      .filter(
        (lot) =>
          lot.userId === userId && lot.remaining > 0 && (kind === undefined || lot.kind === kind),
      )
      .map(toStored);
  }

  async allLots(userId: string, kind: ConsumableKind): Promise<StoredLot[]> {
    return this.lots.filter((lot) => lot.userId === userId && lot.kind === kind).map(toStored);
  }

  async insertLot(_manager: unknown, lot: NewLot): Promise<string | null> {
    if (lot.grantKey !== undefined && this.lots.some((entry) => entry.grantKey === lot.grantKey)) {
      return null;
    }
    if (
      lot.transactionId !== undefined &&
      this.lots.some((entry) => entry.transactionId === lot.transactionId)
    ) {
      return null;
    }
    if (lot.quantity <= 0) throw new Error('wallet_lots_quantity_check');
    this.sequence += 1;
    const id = `00000000-0000-4000-8000-${String(this.sequence).padStart(12, '0')}`;
    this.lots.push({
      id,
      userId: lot.userId,
      kind: lot.kind,
      source: lot.source,
      quantity: lot.quantity,
      remaining: lot.quantity,
      expiresAt: lot.expiresAt,
      grantKey: lot.grantKey ?? null,
      transactionId: lot.transactionId ?? null,
      skuId: lot.skuId ?? null,
      createdAt: lot.at,
    });
    return id;
  }

  async moveLot(_manager: unknown, lotId: string, delta: number): Promise<number> {
    const lot = this.lots.find((entry) => entry.id === lotId);
    if (lot === undefined) throw new Error(`wallet lot ${lotId} does not exist`);
    const next = lot.remaining + delta;
    if (next < 0 || next > lot.quantity) throw new Error('wallet_lots_remaining_check');
    lot.remaining = next;
    return next;
  }

  async moveBalance(
    _manager: unknown,
    userId: string,
    kind: ConsumableKind,
    delta: number,
  ): Promise<number> {
    const key = `${userId}:${kind}`;
    const next = (this.balances.get(key) ?? 0) + delta;
    if (next < 0) throw new Error('wallet_balances_non_negative');
    this.balances.set(key, next);
    return next;
  }

  async appendLedger(_manager: unknown, row: NewLedgerRow): Promise<StoredLedgerRow> {
    if (row.delta === 0 || Math.sign(row.delta) !== WALLET_REASON_SIGN[row.reason]) {
      throw new Error('wallet_ledger_delta_sign_check');
    }
    if (row.balanceAfter < 0) throw new Error('wallet_ledger_balance_after_check');
    if (
      row.idempotencyKey !== null &&
      this.ledger.some((entry) => entry.idempotencyKey === row.idempotencyKey)
    ) {
      throw new Error('wallet_ledger_idempotency_key_key');
    }
    const stored: StoredLedgerRow = {
      id: String(this.ledger.length + 1),
      userId: row.userId,
      kind: row.kind,
      lotId: row.lotId,
      reason: row.reason,
      delta: row.delta,
      balanceAfter: row.balanceAfter,
      reference: row.reference,
      idempotencyKey: row.idempotencyKey,
      createdAt: row.at,
    };
    this.ledger.push(stored);
    return stored;
  }

  async ledgerByKey(_manager: unknown, key: string): Promise<StoredLedgerRow | null> {
    return this.ledger.find((row) => row.idempotencyKey === key) ?? null;
  }

  async lotSource(_manager: unknown, lotId: string): Promise<WalletLotSource | null> {
    return this.lots.find((lot) => lot.id === lotId)?.source ?? null;
  }

  /** TASK-092g · a pack's boost terms, by the lot's SKU id. */
  readonly skuBoosts = new Map<string, unknown>();

  async boostOfLot(_manager: unknown, lotId: string): Promise<unknown> {
    const skuId = this.lots.find((lot) => lot.id === lotId)?.skuId;
    return skuId == null ? null : (this.skuBoosts.get(skuId) ?? null);
  }

  async balanceOf(userId: string, kind: ConsumableKind): Promise<number> {
    return this.balances.get(`${userId}:${kind}`) ?? 0;
  }

  async ledgerOf(userId: string, kind: ConsumableKind): Promise<StoredLedgerRow[]> {
    return this.ledger.filter((row) => row.userId === userId && row.kind === kind);
  }

  async recentLedger(userId: string, limit: number): Promise<StoredLedgerRow[]> {
    return this.ledger
      .filter((row) => row.userId === userId)
      .toReversed()
      .slice(0, limit);
  }

  async walletsDue(now: Date, limit: number): Promise<string[]> {
    const due = new Set<string>();
    for (const lot of this.lots) {
      if (
        lot.userId !== null &&
        lot.remaining > 0 &&
        lot.expiresAt !== null &&
        lot.expiresAt <= now
      ) {
        due.add(lot.userId);
      }
    }
    return [...due].slice(0, limit);
  }

  /** Every ledger reason the fake has recorded for an account, in order — for readable assertions. */
  reasonsOf(userId: string, kind: ConsumableKind): WalletLedgerReason[] {
    return this.ledger
      .filter((row) => row.userId === userId && row.kind === kind)
      .map((row) => row.reason);
  }
}

function toStored(lot: MutableLot): StoredLot {
  return {
    id: lot.id,
    userId: lot.userId,
    kind: lot.kind,
    source: lot.source,
    quantity: lot.quantity,
    remaining: lot.remaining,
    expiresAt: lot.expiresAt === null ? null : lot.expiresAt.toISOString(),
    createdAt: lot.createdAt.toISOString(),
  };
}
