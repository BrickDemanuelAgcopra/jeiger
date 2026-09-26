/**
 * The wallet's rows, read and written (P68 · `PAY-2`; ADR-076 §2).
 *
 * **Every write runs inside a transaction the service opens and under the
 * wallet lock** — `pg_advisory_xact_lock(hashtextextended('wallet:' || user, 0))`
 * — taken first. One lock per account rather than per kind, because the
 * invariant the lock protects (balance = Σ remaining = Σ delta) is per kind
 * but the settlement that precedes every write touches every kind at once, and
 * two locks taken in varying order are a deadlock waiting for load.
 *
 * A row lock could not do this job: the rule sums across lots (P44's rule —
 * a rule that reads across rows locks before it counts), and a new grant is a
 * row that does not exist yet.
 *
 * `manager.query` everywhere, for the reasons `SwipeStore` gives: each write
 * returns something a repository call cannot, and an `UPDATE … RETURNING` is
 * wrapped in a CTE or TypeORM hands back `[rows, affected]` (P50).
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import type {
  ConsumableKind,
  WalletLedgerReason,
  WalletLot,
  WalletLotSource,
} from '@jeiger/contracts';

/** A lot as the store hands it over: the contracts shape plus its owner. */
export interface StoredLot extends WalletLot {
  readonly userId: string | null;
}

export interface StoredLedgerRow {
  readonly id: string;
  readonly userId: string | null;
  readonly kind: ConsumableKind;
  readonly lotId: string;
  readonly reason: WalletLedgerReason;
  readonly delta: number;
  readonly balanceAfter: number;
  readonly reference: string | null;
  readonly idempotencyKey: string | null;
  readonly createdAt: Date;
}

export interface NewLot {
  readonly userId: string;
  readonly kind: ConsumableKind;
  readonly source: WalletLotSource;
  readonly quantity: number;
  readonly expiresAt: Date | null;
  readonly grantKey?: string | undefined;
  readonly transactionId?: string | undefined;
  readonly skuId?: string | undefined;
  readonly at: Date;
}

export interface NewLedgerRow {
  readonly userId: string;
  readonly kind: ConsumableKind;
  readonly lotId: string;
  readonly reason: WalletLedgerReason;
  readonly delta: number;
  readonly balanceAfter: number;
  readonly reference: string | null;
  readonly idempotencyKey: string | null;
  readonly at: Date;
}

interface LotRecord {
  id: string;
  user_id: string | null;
  kind: ConsumableKind;
  source: WalletLotSource;
  quantity: number;
  remaining: number;
  expires_at: Date | null;
  created_at: Date;
}

interface LedgerRecord {
  id: string;
  user_id: string | null;
  kind: ConsumableKind;
  lot_id: string;
  reason: WalletLedgerReason;
  delta: number;
  balance_after: number;
  reference: string | null;
  idempotency_key: string | null;
  created_at: Date;
}

const LOT_COLUMNS = 'id, user_id, kind, source, quantity, remaining, expires_at, created_at';
const LEDGER_COLUMNS =
  'id::text AS id, user_id, kind, lot_id, reason, delta, balance_after, reference, idempotency_key, created_at';

@Injectable()
export class WalletStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  /** Serialise everything done to one account's wallet. Held until the transaction ends. */
  async lock(manager: EntityManager, userId: string): Promise<void> {
    await manager.query(
      `SELECT pg_advisory_xact_lock(hashtextextended('wallet:' || $1::text, 0))`,
      [userId],
    );
  }

  /** Lots with credit left, every kind or one, expired or not — the settlement reads the expired ones. */
  async lotsWithCredit(
    manager: EntityManager,
    userId: string,
    kind?: ConsumableKind,
  ): Promise<StoredLot[]> {
    const rows = await manager.query<LotRecord[]>(
      `SELECT ${LOT_COLUMNS} FROM wallet_lots
        WHERE user_id = $1 AND remaining > 0 AND ($2::text IS NULL OR kind = $2)
        ORDER BY created_at, id`,
      [userId, kind ?? null],
    );
    return rows.map(toLot);
  }

  /** Every lot of the account, for the reconciliation and the invariant test. */
  async allLots(
    userId: string,
    kind: ConsumableKind,
    manager?: EntityManager,
  ): Promise<StoredLot[]> {
    const rows = await (manager ?? this.dataSource).query<LotRecord[]>(
      `SELECT ${LOT_COLUMNS} FROM wallet_lots WHERE user_id = $1 AND kind = $2 ORDER BY created_at, id`,
      [userId, kind],
    );
    return rows.map(toLot);
  }

  /**
   * Open a lot. `null` when a unique key says it already exists — a weekly
   * grant already made this period, or a purchase already credited.
   */
  async insertLot(manager: EntityManager, lot: NewLot): Promise<string | null> {
    const rows = await manager.query<{ id: string }[]>(
      `INSERT INTO wallet_lots
         (user_id, kind, source, quantity, remaining, expires_at, grant_key, transaction_id, sku_id, created_at)
       VALUES ($1, $2, $3, $4, $4, $5, $6, $7, $8, $9)
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [
        lot.userId,
        lot.kind,
        lot.source,
        lot.quantity,
        lot.expiresAt,
        lot.grantKey ?? null,
        lot.transactionId ?? null,
        lot.skuId ?? null,
        lot.at,
      ],
    );
    return rows[0]?.id ?? null;
  }

  /** The purchase lot a ledger transaction credited, or `null` (P78: a store refund revokes it). */
  async lotByTransaction(manager: EntityManager, transactionId: string): Promise<StoredLot | null> {
    const rows = await manager.query<LotRecord[]>(
      `SELECT ${LOT_COLUMNS} FROM wallet_lots WHERE transaction_id = $1`,
      [transactionId],
    );
    const row = rows[0];
    return row === undefined ? null : toLot(row);
  }

  /** Move a lot's `remaining` by `delta`; the CHECK refuses anything outside `[0, quantity]`. */
  async moveLot(manager: EntityManager, lotId: string, delta: number): Promise<number> {
    const rows = await manager.query<{ remaining: number }[]>(
      `WITH moved AS (
         UPDATE wallet_lots SET remaining = remaining + $2 WHERE id = $1 RETURNING remaining
       )
       SELECT remaining FROM moved`,
      [lotId, delta],
    );
    const moved = rows[0];
    if (moved === undefined) throw new Error(`wallet lot ${lotId} does not exist`);
    return moved.remaining;
  }

  /**
   * Move the snapshot by `delta` and answer the balance after it.
   *
   * An UPDATE, then an INSERT when there was no row — not one
   * `INSERT … ON CONFLICT DO UPDATE`: PostgreSQL checks `balance >= 0` on the
   * row the INSERT *proposes* before it looks for the conflict, so a debit
   * written that way fails its CHECK even though the row it would update holds
   * enough (found by the integration suite). Both run under the wallet lock,
   * so nothing can insert the row between them; a debit on a wallet with no
   * row still fails the CHECK, which is right.
   */
  async moveBalance(
    manager: EntityManager,
    userId: string,
    kind: ConsumableKind,
    delta: number,
    at: Date,
  ): Promise<number> {
    const updated = await manager.query<{ balance: number }[]>(
      `WITH moved AS (
         UPDATE wallet_balances SET balance = balance + $3, updated_at = $4
          WHERE user_id = $1 AND kind = $2
          RETURNING balance
       )
       SELECT balance FROM moved`,
      [userId, kind, delta, at],
    );
    const existing = updated[0];
    if (existing !== undefined) return existing.balance;

    const inserted = await manager.query<{ balance: number }[]>(
      `INSERT INTO wallet_balances (user_id, kind, balance, updated_at)
       VALUES ($1, $2, $3, $4)
       RETURNING balance`,
      [userId, kind, delta, at],
    );
    const created = inserted[0];
    if (created === undefined) throw new Error('wallet_balances insert returned no row');
    return created.balance;
  }

  async appendLedger(manager: EntityManager, row: NewLedgerRow): Promise<StoredLedgerRow> {
    const rows = await manager.query<LedgerRecord[]>(
      `INSERT INTO wallet_ledger
         (user_id, kind, lot_id, reason, delta, balance_after, reference, idempotency_key, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING ${LEDGER_COLUMNS}`,
      [
        row.userId,
        row.kind,
        row.lotId,
        row.reason,
        row.delta,
        row.balanceAfter,
        row.reference,
        row.idempotencyKey,
        row.at,
      ],
    );
    const written = rows[0];
    if (written === undefined) throw new Error('wallet_ledger insert returned no row');
    return toLedger(written);
  }

  /** The ledger row an idempotency key already produced, if any. */
  async ledgerByKey(manager: EntityManager, key: string): Promise<StoredLedgerRow | null> {
    const rows = await manager.query<LedgerRecord[]>(
      `SELECT ${LEDGER_COLUMNS} FROM wallet_ledger WHERE idempotency_key = $1`,
      [key],
    );
    const found = rows[0];
    return found === undefined ? null : toLedger(found);
  }

  async lotSource(manager: EntityManager, lotId: string): Promise<WalletLotSource | null> {
    const rows = await manager.query<{ source: WalletLotSource }[]>(
      `SELECT source FROM wallet_lots WHERE id = $1`,
      [lotId],
    );
    return rows[0]?.source ?? null;
  }

  /**
   * TASK-092g · the boost terms of the SKU a lot was bought from, raw — `null`
   * for a grant, an adjustment or a pack sold on the region's terms. Read
   * through `sku_id` rather than copied onto the lot: the trigger freezes a
   * SKU's terms, so the join answers what was sold.
   */
  async boostOfLot(manager: EntityManager, lotId: string): Promise<unknown> {
    const rows = await manager.query<{ boost_json: unknown }[]>(
      `SELECT s.boost_json
         FROM wallet_lots l
         JOIN consumable_skus s ON s.id = l.sku_id
        WHERE l.id = $1`,
      [lotId],
    );
    return rows[0]?.boost_json ?? null;
  }

  async balances(userId: string, manager?: EntityManager): Promise<Map<ConsumableKind, number>> {
    const rows = await (manager ?? this.dataSource).query<
      { kind: ConsumableKind; balance: number }[]
    >(`SELECT kind, balance FROM wallet_balances WHERE user_id = $1`, [userId]);
    return new Map(rows.map((row) => [row.kind, row.balance]));
  }

  /** Every ledger row of an account and kind, oldest first — the invariant test's input. */
  async ledgerOf(userId: string, kind: ConsumableKind): Promise<StoredLedgerRow[]> {
    const rows = await this.dataSource.query<LedgerRecord[]>(
      `SELECT ${LEDGER_COLUMNS} FROM wallet_ledger WHERE user_id = $1 AND kind = $2 ORDER BY id`,
      [userId, kind],
    );
    return rows.map(toLedger);
  }

  /** The most recent ledger rows, newest first. */
  async recentLedger(userId: string, limit: number): Promise<StoredLedgerRow[]> {
    const rows = await this.dataSource.query<LedgerRecord[]>(
      `SELECT ${LEDGER_COLUMNS} FROM wallet_ledger WHERE user_id = $1 ORDER BY id DESC LIMIT $2`,
      [userId, limit],
    );
    return rows.map(toLedger);
  }

  /** Accounts holding at least one lot whose expiry has passed with credit left. */
  async walletsDue(now: Date, limit: number): Promise<string[]> {
    const rows = await this.dataSource.query<{ user_id: string }[]>(
      `SELECT DISTINCT user_id FROM wallet_lots
        WHERE remaining > 0 AND expires_at IS NOT NULL AND expires_at <= $1 AND user_id IS NOT NULL
        LIMIT $2`,
      [now, limit],
    );
    return rows.map((row) => row.user_id);
  }

  /**
   * `AUTH-6`: detach, never delete. The ledger may not lose a row (its trigger
   * allows exactly this UPDATE), the lots it points at stay with it, and the
   * snapshot — which is only ever a derived figure — goes.
   */
  async detach(userId: string): Promise<{ ledger: number; lots: number; balances: number }> {
    return this.dataSource.transaction(async (manager) => {
      await this.lock(manager, userId);
      const ledger = await manager.query<{ n: string }[]>(
        `WITH detached AS (UPDATE wallet_ledger SET user_id = NULL WHERE user_id = $1 RETURNING 1)
         SELECT count(*)::text AS n FROM detached`,
        [userId],
      );
      const lots = await manager.query<{ n: string }[]>(
        `WITH detached AS (UPDATE wallet_lots SET user_id = NULL WHERE user_id = $1 RETURNING 1)
         SELECT count(*)::text AS n FROM detached`,
        [userId],
      );
      const balances = await manager.query<{ n: string }[]>(
        `WITH gone AS (DELETE FROM wallet_balances WHERE user_id = $1 RETURNING 1)
         SELECT count(*)::text AS n FROM gone`,
        [userId],
      );
      return {
        ledger: Number(ledger[0]?.n ?? 0),
        lots: Number(lots[0]?.n ?? 0),
        balances: Number(balances[0]?.n ?? 0),
      };
    });
  }

  /** `AUTH-6` export: the account's own lots, newest first. */
  async lotsForExport(userId: string, limit: number): Promise<StoredLot[]> {
    const rows = await this.dataSource.query<LotRecord[]>(
      `SELECT ${LOT_COLUMNS} FROM wallet_lots WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`,
      [userId, limit],
    );
    return rows.map(toLot);
  }
}

function toLot(row: LotRecord): StoredLot {
  return {
    id: row.id,
    userId: row.user_id,
    kind: row.kind,
    source: row.source,
    quantity: row.quantity,
    remaining: row.remaining,
    expiresAt: row.expires_at === null ? null : row.expires_at.toISOString(),
    createdAt: row.created_at.toISOString(),
  };
}

function toLedger(row: LedgerRecord): StoredLedgerRow {
  return {
    id: row.id,
    userId: row.user_id,
    kind: row.kind,
    lotId: row.lot_id,
    reason: row.reason,
    delta: row.delta,
    balanceAfter: row.balance_after,
    reference: row.reference,
    idempotencyKey: row.idempotency_key,
    createdAt: row.created_at,
  };
}
