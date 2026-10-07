/**
 * Every read and write of `affiliate_payouts` and `affiliate_payout_lines`
 * (TASK-106i · `MON-4`; ADR-167), and the unclaimed-entry reads a payout is
 * decided from. Nothing outside `affiliates/` calls it.
 *
 * Every `UPDATE … RETURNING` goes through a CTE, because `manager.query`
 * answers `[rows, affected]` for a bare one.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import type { AffiliateEntryKind, AffiliatePayoutStatus } from '@jeiger/contracts';

export interface PayoutRow {
  readonly id: string;
  readonly partnerId: string;
  readonly currency: string;
  readonly amountMinor: number;
  readonly status: AffiliatePayoutStatus;
  readonly attempts: number;
  readonly lastError: string | null;
  readonly transactionId: string | null;
  readonly transferRef: string | null;
  readonly createdAt: Date;
  readonly paidAt: Date | null;
}

export interface PayoutLineRow {
  readonly payoutId: string;
  readonly entryId: string;
  readonly conversionId: string;
  readonly kind: AffiliateEntryKind;
  readonly amountMinor: number;
  readonly createdAt: Date;
}

/** An entry no payout has claimed. */
export interface UnclaimedEntryRow {
  readonly id: string;
  readonly partnerId: string;
  readonly kind: AffiliateEntryKind;
  readonly amountMinor: number;
  readonly currency: string;
  readonly createdAt: Date;
}

/** A partner and currency whose unclaimed entries already reach the currency's minimum. */
export interface PayoutCandidate {
  readonly partnerId: string;
  readonly currency: string;
}

const PAYOUT_COLUMNS = `id, partner_id, currency, amount_minor, status, attempts, last_error,
  transaction_id, transfer_ref, created_at, paid_at`;

type Raw = Record<string, unknown>;

const date = (value: unknown): Date => (value instanceof Date ? value : new Date(String(value)));
const dateOrNull = (value: unknown): Date | null =>
  value === null || value === undefined ? null : date(value);
const textOrNull = (value: unknown): string | null =>
  value === null || value === undefined ? null : String(value);

function toPayout(raw: Raw): PayoutRow {
  return {
    id: String(raw.id),
    partnerId: String(raw.partner_id),
    currency: String(raw.currency),
    amountMinor: Number(raw.amount_minor),
    status: raw.status as AffiliatePayoutStatus,
    attempts: Number(raw.attempts),
    lastError: textOrNull(raw.last_error),
    transactionId: textOrNull(raw.transaction_id),
    transferRef: textOrNull(raw.transfer_ref),
    createdAt: date(raw.created_at),
    paidAt: dateOrNull(raw.paid_at),
  };
}

function toUnclaimed(raw: Raw): UnclaimedEntryRow {
  return {
    id: String(raw.id),
    partnerId: String(raw.partner_id),
    kind: raw.kind as AffiliateEntryKind,
    amountMinor: Number(raw.amount_minor),
    currency: String(raw.currency),
    createdAt: date(raw.created_at),
  };
}

@Injectable()
export class AffiliatePayoutsStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  private q(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  /** One payout decision per partner at a time; released at commit. */
  async lockPartner(manager: EntityManager, partnerId: string): Promise<void> {
    await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
      `affiliate-payout:${partnerId}`,
    ]);
  }

  /**
   * Active partners and currencies whose unclaimed entries come to at least
   * the currency's minimum — matured accruals (written at or before
   * `maturedBy`) less every reversal. A filter for the run, so a balance
   * below its minimum never starves the batch; the decision itself is
   * `affiliatePayoutOf`, asked again under the partner's lock.
   */
  async candidates(
    minimums: Readonly<Record<string, number>>,
    maturedBy: Date,
    limit: number,
  ): Promise<PayoutCandidate[]> {
    const currencies = Object.keys(minimums);
    if (currencies.length === 0) return [];
    const rows: Raw[] = await this.dataSource.query(
      `WITH rules AS (
         SELECT * FROM unnest($1::text[], $2::bigint[]) AS r (currency, minimum_minor))
       SELECT e.partner_id, e.currency
         FROM affiliate_commission_entries e
         JOIN partners p ON p.id = e.partner_id AND p.state = 'active'
         JOIN rules r ON r.currency = e.currency
        WHERE NOT EXISTS (SELECT 1 FROM affiliate_payout_lines l WHERE l.entry_id = e.id)
        GROUP BY e.partner_id, e.currency, r.minimum_minor
       HAVING sum(CASE WHEN e.kind = 'reversal' THEN -e.amount_minor
                       WHEN e.created_at <= $3 THEN e.amount_minor
                       ELSE 0 END) >= r.minimum_minor
        ORDER BY e.partner_id, e.currency
        LIMIT $4`,
      [currencies, currencies.map((currency) => minimums[currency]), maturedBy, limit],
    );
    return rows.map((raw) => ({
      partnerId: String(raw.partner_id),
      currency: String(raw.currency),
    }));
  }

  /** A partner's unclaimed entries, oldest first; in one currency when one is given. */
  async unclaimed(
    partnerId: string,
    currency: string | null,
    manager?: EntityManager,
  ): Promise<UnclaimedEntryRow[]> {
    const rows: Raw[] = await this.q(manager).query(
      `SELECT e.id, e.partner_id, e.kind, e.amount_minor, e.currency, e.created_at
         FROM affiliate_commission_entries e
        WHERE e.partner_id = $1
          AND ($2::text IS NULL OR e.currency = $2)
          AND NOT EXISTS (SELECT 1 FROM affiliate_payout_lines l WHERE l.entry_id = e.id)
        ORDER BY e.created_at, e.id`,
      [partnerId, currency],
    );
    return rows.map(toUnclaimed);
  }

  async insertPayout(
    manager: EntityManager,
    input: { readonly partnerId: string; readonly currency: string; readonly amountMinor: number },
  ): Promise<PayoutRow> {
    const rows: Raw[] = await manager.query(
      `INSERT INTO affiliate_payouts (partner_id, currency, amount_minor)
       VALUES ($1, $2, $3) RETURNING ${PAYOUT_COLUMNS}`,
      [input.partnerId, input.currency, input.amountMinor],
    );
    return toPayout(rows[0] as Raw);
  }

  /** Claim the entries for a payout. `UNIQUE (entry_id)` refuses a second claim. */
  async insertLines(
    manager: EntityManager,
    payout: PayoutRow,
    entries: readonly UnclaimedEntryRow[],
  ): Promise<void> {
    if (entries.length === 0) return;
    await manager.query(
      `INSERT INTO affiliate_payout_lines (payout_id, entry_id, partner_id, kind, amount_minor, currency)
       SELECT $1, e.id, e.partner_id, e.kind, e.amount_minor, e.currency
         FROM affiliate_commission_entries e
        WHERE e.id = ANY($2::uuid[])`,
      [payout.id, entries.map((entry) => entry.id)],
    );
  }

  async payout(id: string, manager?: EntityManager, lock = false): Promise<PayoutRow | null> {
    const rows: Raw[] = await this.q(manager).query(
      `SELECT ${PAYOUT_COLUMNS} FROM affiliate_payouts WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [id],
    );
    return rows[0] === undefined ? null : toPayout(rows[0]);
  }

  /** Newest first, by its own instant; the cursor's row is looked up for the keyset. */
  async payouts(filter: {
    readonly partnerId: string | null;
    readonly status: AffiliatePayoutStatus | null;
    readonly after: string | null;
    readonly limit: number;
  }): Promise<PayoutRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${PAYOUT_COLUMNS} FROM affiliate_payouts
        WHERE ($1::uuid IS NULL OR partner_id = $1)
          AND ($2::text IS NULL OR status = $2)
          AND ($3::uuid IS NULL OR (created_at, id) <
               (SELECT created_at, id FROM affiliate_payouts WHERE id = $3))
        ORDER BY created_at DESC, id DESC
        LIMIT $4`,
      [filter.partnerId, filter.status, filter.after, filter.limit],
    );
    return rows.map(toPayout);
  }

  async linesOf(payoutIds: readonly string[]): Promise<PayoutLineRow[]> {
    if (payoutIds.length === 0) return [];
    const rows: Raw[] = await this.dataSource.query(
      `SELECT l.payout_id, l.entry_id, e.conversion_id, l.kind, l.amount_minor, e.created_at
         FROM affiliate_payout_lines l
         JOIN affiliate_commission_entries e ON e.id = l.entry_id
        WHERE l.payout_id = ANY($1::uuid[])
        ORDER BY e.created_at, e.id`,
      [payoutIds],
    );
    return rows.map((raw) => ({
      payoutId: String(raw.payout_id),
      entryId: String(raw.entry_id),
      conversionId: String(raw.conversion_id),
      kind: raw.kind as AffiliateEntryKind,
      amountMinor: Number(raw.amount_minor),
      createdAt: date(raw.created_at),
    }));
  }

  /** Payouts not yet paid, oldest first — what a run tries (again). */
  async unpaid(limit: number): Promise<PayoutRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${PAYOUT_COLUMNS} FROM affiliate_payouts
        WHERE status <> 'paid' ORDER BY created_at, id LIMIT $1`,
      [limit],
    );
    return rows.map(toPayout);
  }

  /** Cite the ledger row once; a retry finds it and re-uses it. */
  async attachTransaction(id: string, transactionId: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE affiliate_payouts SET transaction_id = $2 WHERE id = $1 AND transaction_id IS NULL`,
      [id, transactionId],
    );
  }

  /** One more attempt that did not pay. Never touches a paid payout. */
  async markFailed(id: string, reason: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE affiliate_payouts SET status = 'failed', attempts = attempts + 1, last_error = $2
        WHERE id = $1 AND status <> 'paid'`,
      [id, reason.slice(0, 200)],
    );
  }

  /** `true` when this call paid it; `false` when another already had. */
  async markPaid(id: string, transferRef: string, at: Date): Promise<boolean> {
    const rows: Raw[] = await this.dataSource.query(
      `WITH updated AS (
         UPDATE affiliate_payouts
            SET status = 'paid', attempts = attempts + 1, last_error = NULL, transfer_ref = $2,
                paid_at = $3
          WHERE id = $1 AND status <> 'paid' RETURNING id)
       SELECT id FROM updated`,
      [id, transferRef, at],
    );
    return rows.length > 0;
  }
}
