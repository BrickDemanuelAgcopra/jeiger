/**
 * Every read and write of `brand_rev_share_entries`, `brand_payouts` and
 * `brand_payout_lines`, and the two `transactions` reads the accrual sweep is
 * decided from (TASK-107i · `MON-4`; ADR-171). Nothing outside
 * `commerce/brand-rev-share` calls it.
 *
 * The sweep's reads are **anti-joins**, not cursors: "every brand charge whose
 * money arrived and that has no entry yet". A charge that settles hours after
 * it was created, or commits after a run read, is simply found by the next
 * run — the TASK-106b rule, and the reason these tables live beside
 * `transactions` rather than in `monetization`.
 *
 * Every `UPDATE … RETURNING` goes through a CTE, because `manager.query`
 * answers `[rows, affected]` for a bare one.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import {
  BRAND_REV_SHARE_CHARGE_STATUSES,
  type BrandPayoutStatus,
  type BrandRevShareEntryKind,
} from '@jeiger/contracts';

/** A brand charge whose money arrived and whose share is not yet decided. */
export interface UnaccruedChargeRow {
  readonly id: string;
  readonly brandId: string;
  readonly feeMinor: number;
  readonly currency: string;
  readonly region: string | null;
  readonly createdAt: Date;
}

/** A settled refund or lost chargeback of an accrued charge, not yet reversed. */
export interface UnreversedReturnRow {
  readonly id: string;
  readonly chargeId: string;
  readonly brandId: string;
  readonly amountMinor: number;
  readonly currency: string;
}

export interface EntryInput {
  readonly brandId: string;
  readonly kind: BrandRevShareEntryKind;
  readonly transactionId: string;
  readonly chargeId: string;
  readonly basisMinor: number;
  readonly amountMinor: number;
  readonly currency: string;
  readonly feeScheduleId: string | null;
  readonly partnerId: string | null;
}

/** An entry no payout has claimed. */
export interface UnclaimedEntryRow {
  readonly id: string;
  readonly brandId: string;
  readonly kind: BrandRevShareEntryKind;
  readonly amountMinor: number;
  readonly currency: string;
  readonly createdAt: Date;
}

export interface PayoutRow {
  readonly id: string;
  readonly brandId: string;
  readonly partnerId: string;
  readonly currency: string;
  readonly amountMinor: number;
  readonly status: BrandPayoutStatus;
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
  readonly transactionId: string;
  readonly kind: BrandRevShareEntryKind;
  readonly basisMinor: number;
  readonly amountMinor: number;
  readonly createdAt: Date;
}

/** A brand and currency whose unclaimed entries already reach the currency's minimum. */
export interface PayoutCandidate {
  readonly brandId: string;
  readonly currency: string;
}

const PAYOUT_COLUMNS = `id, brand_id, partner_id, currency, amount_minor, status, attempts,
  last_error, transaction_id, transfer_ref, created_at, paid_at`;

type Raw = Record<string, unknown>;

const date = (value: unknown): Date => (value instanceof Date ? value : new Date(String(value)));
const dateOrNull = (value: unknown): Date | null =>
  value === null || value === undefined ? null : date(value);
const textOrNull = (value: unknown): string | null =>
  value === null || value === undefined ? null : String(value);

function toPayout(raw: Raw): PayoutRow {
  return {
    id: String(raw.id),
    brandId: String(raw.brand_id),
    partnerId: String(raw.partner_id),
    currency: String(raw.currency),
    amountMinor: Number(raw.amount_minor),
    status: raw.status as BrandPayoutStatus,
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
    brandId: String(raw.brand_id),
    kind: raw.kind as BrandRevShareEntryKind,
    amountMinor: Number(raw.amount_minor),
    currency: String(raw.currency),
    createdAt: date(raw.created_at),
  };
}

@Injectable()
export class BrandRevShareStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  private q(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  /* --------------------------------------------------------------- accruals */

  /**
   * Brand charges whose money arrived (`BRAND_REV_SHARE_CHARGE_STATUSES`), on
   * which JEIGER took a fee, and that no entry has decided yet — oldest first.
   * A charge without a parent is a charge; a reversal always has one.
   */
  async unaccruedCharges(limit: number): Promise<UnaccruedChargeRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT t.id, t.brand_id, t.fee_amount, t.currency, t.region, t.created_at
         FROM transactions t
        WHERE t.brand_id IS NOT NULL
          AND t.parent_transaction_id IS NULL
          AND t.fee_amount > 0
          AND t.status = ANY($1::text[])
          AND NOT EXISTS (SELECT 1 FROM brand_rev_share_entries e WHERE e.transaction_id = t.id)
        ORDER BY t.created_at, t.id
        LIMIT $2`,
      [[...BRAND_REV_SHARE_CHARGE_STATUSES], limit],
    );
    return rows.map((raw) => ({
      id: String(raw.id),
      brandId: String(raw.brand_id),
      feeMinor: Number(raw.fee_amount),
      currency: String(raw.currency),
      region: textOrNull(raw.region),
      createdAt: date(raw.created_at),
    }));
  }

  /**
   * Settled refunds and chargebacks (a won chargeback is `cancelled` and never
   * reverses) of a charge that accrued, not yet decided — oldest first.
   */
  async unreversedReturns(limit: number): Promise<UnreversedReturnRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT r.id, r.parent_transaction_id, a.brand_id, r.amount, r.currency
         FROM brand_rev_share_entries a
         JOIN transactions r ON r.parent_transaction_id = a.transaction_id
        WHERE a.kind = 'accrual'
          AND r.type IN ('refund', 'chargeback')
          AND r.status = 'succeeded'
          AND NOT EXISTS (SELECT 1 FROM brand_rev_share_entries e WHERE e.transaction_id = r.id)
        ORDER BY r.created_at, r.id
        LIMIT $1`,
      [limit],
    );
    return rows.map((raw) => ({
      id: String(raw.id),
      chargeId: String(raw.parent_transaction_id),
      brandId: String(raw.brand_id),
      amountMinor: Number(raw.amount),
      currency: String(raw.currency),
    }));
  }

  /** One reversal decision per charge at a time; released at commit. */
  async lockCharge(manager: EntityManager, chargeId: string): Promise<void> {
    await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
      `brand-rev-share:charge:${chargeId}`,
    ]);
  }

  /**
   * What a charge has accrued, its amount, and what its decided returns came
   * to — read under the charge's lock, so two returns of one charge are
   * reversed one after the other.
   */
  async chargeShare(
    manager: EntityManager,
    chargeId: string,
  ): Promise<{
    readonly accrualMinor: number;
    readonly chargeMinor: number;
    readonly returnedMinor: number;
    readonly reversedMinor: number;
  } | null> {
    const rows: Raw[] = await manager.query(
      `SELECT a.amount_minor AS accrual_minor, c.amount AS charge_minor,
              COALESCE((SELECT sum(r.basis_minor) FROM brand_rev_share_entries r
                         WHERE r.charge_id = a.transaction_id AND r.kind = 'reversal'), 0) AS returned_minor,
              COALESCE((SELECT sum(r.amount_minor) FROM brand_rev_share_entries r
                         WHERE r.charge_id = a.transaction_id AND r.kind = 'reversal'), 0) AS reversed_minor
         FROM brand_rev_share_entries a
         JOIN transactions c ON c.id = a.transaction_id
        WHERE a.transaction_id = $1 AND a.kind = 'accrual'`,
      [chargeId],
    );
    const raw = rows[0];
    if (raw === undefined) return null;
    return {
      accrualMinor: Number(raw.accrual_minor),
      chargeMinor: Number(raw.charge_minor),
      returnedMinor: Number(raw.returned_minor),
      reversedMinor: Number(raw.reversed_minor),
    };
  }

  /** Decide one movement. `false` when another run already had (`UNIQUE (transaction_id)`). */
  async insertEntry(input: EntryInput, manager?: EntityManager): Promise<boolean> {
    const rows: Raw[] = await this.q(manager).query(
      `INSERT INTO brand_rev_share_entries
         (brand_id, kind, transaction_id, charge_id, basis_minor, amount_minor, currency,
          fee_schedule_id, partner_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (transaction_id) DO NOTHING
       RETURNING id`,
      [
        input.brandId,
        input.kind,
        input.transactionId,
        input.chargeId,
        input.basisMinor,
        input.amountMinor,
        input.currency,
        input.feeScheduleId,
        input.partnerId,
      ],
    );
    return rows.length > 0;
  }

  /* ---------------------------------------------------------------- payouts */

  /** One payout decision per brand at a time; released at commit. */
  async lockBrand(manager: EntityManager, brandId: string): Promise<void> {
    await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
      `brand-payout:${brandId}`,
    ]);
  }

  /**
   * Brands and currencies whose unclaimed entries come to at least the
   * currency's minimum — matured accruals (written at or before `maturedBy`)
   * less every reversal. A filter for the run, so a balance below its minimum
   * never starves the batch; the decision itself is `affiliatePayoutOf`, asked
   * again under the brand's lock (which also asks whether the operator is
   * active — `partners` is not this module's to join).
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
       SELECT e.brand_id, e.currency
         FROM brand_rev_share_entries e
         JOIN rules r ON r.currency = e.currency
        WHERE e.amount_minor > 0
          AND NOT EXISTS (SELECT 1 FROM brand_payout_lines l WHERE l.entry_id = e.id)
        GROUP BY e.brand_id, e.currency, r.minimum_minor
       HAVING sum(CASE WHEN e.kind = 'reversal' THEN -e.amount_minor
                       WHEN e.created_at <= $3 THEN e.amount_minor
                       ELSE 0 END) >= r.minimum_minor
        ORDER BY e.brand_id, e.currency
        LIMIT $4`,
      [currencies, currencies.map((currency) => minimums[currency]), maturedBy, limit],
    );
    return rows.map((raw) => ({ brandId: String(raw.brand_id), currency: String(raw.currency) }));
  }

  /**
   * A brand's unclaimed entries worth something, oldest first; in one currency
   * when one is given. A zero entry (an unpriced charge) is a decision, never
   * money, and is never claimed.
   */
  async unclaimed(
    brandId: string,
    currency: string | null,
    manager?: EntityManager,
  ): Promise<UnclaimedEntryRow[]> {
    const rows: Raw[] = await this.q(manager).query(
      `SELECT e.id, e.brand_id, e.kind, e.amount_minor, e.currency, e.created_at
         FROM brand_rev_share_entries e
        WHERE e.brand_id = $1
          AND ($2::text IS NULL OR e.currency = $2)
          AND e.amount_minor > 0
          AND NOT EXISTS (SELECT 1 FROM brand_payout_lines l WHERE l.entry_id = e.id)
        ORDER BY e.created_at, e.id`,
      [brandId, currency],
    );
    return rows.map(toUnclaimed);
  }

  async insertPayout(
    manager: EntityManager,
    input: {
      readonly brandId: string;
      readonly partnerId: string;
      readonly currency: string;
      readonly amountMinor: number;
    },
  ): Promise<PayoutRow> {
    const rows: Raw[] = await manager.query(
      `INSERT INTO brand_payouts (brand_id, partner_id, currency, amount_minor)
       VALUES ($1, $2, $3, $4) RETURNING ${PAYOUT_COLUMNS}`,
      [input.brandId, input.partnerId, input.currency, input.amountMinor],
    );
    return toPayout(rows[0] as Raw);
  }

  /** Claim the entries for a payout. `UNIQUE (entry_id)` refuses a second claim. */
  async insertLines(
    manager: EntityManager,
    payout: PayoutRow,
    entryIds: readonly string[],
  ): Promise<void> {
    if (entryIds.length === 0) return;
    await manager.query(
      `INSERT INTO brand_payout_lines (payout_id, entry_id, brand_id, kind, amount_minor, currency)
       SELECT $1, e.id, e.brand_id, e.kind, e.amount_minor, e.currency
         FROM brand_rev_share_entries e
        WHERE e.id = ANY($2::uuid[])`,
      [payout.id, [...entryIds]],
    );
  }

  async payout(id: string): Promise<PayoutRow | null> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${PAYOUT_COLUMNS} FROM brand_payouts WHERE id = $1`,
      [id],
    );
    return rows[0] === undefined ? null : toPayout(rows[0]);
  }

  /** Newest first, by its own instant; the cursor's row is looked up for the keyset. */
  async payouts(filter: {
    readonly brandId: string | null;
    readonly status: BrandPayoutStatus | null;
    readonly after: string | null;
    readonly limit: number;
  }): Promise<PayoutRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${PAYOUT_COLUMNS} FROM brand_payouts
        WHERE ($1::uuid IS NULL OR brand_id = $1)
          AND ($2::text IS NULL OR status = $2)
          AND ($3::uuid IS NULL OR (created_at, id) <
               (SELECT created_at, id FROM brand_payouts WHERE id = $3))
        ORDER BY created_at DESC, id DESC
        LIMIT $4`,
      [filter.brandId, filter.status, filter.after, filter.limit],
    );
    return rows.map(toPayout);
  }

  async linesOf(payoutIds: readonly string[]): Promise<PayoutLineRow[]> {
    if (payoutIds.length === 0) return [];
    const rows: Raw[] = await this.dataSource.query(
      `SELECT l.payout_id, l.entry_id, e.transaction_id, l.kind, e.basis_minor, l.amount_minor,
              e.created_at
         FROM brand_payout_lines l
         JOIN brand_rev_share_entries e ON e.id = l.entry_id
        WHERE l.payout_id = ANY($1::uuid[])
        ORDER BY e.created_at, e.id`,
      [[...payoutIds]],
    );
    return rows.map((raw) => ({
      payoutId: String(raw.payout_id),
      entryId: String(raw.entry_id),
      transactionId: String(raw.transaction_id),
      kind: raw.kind as BrandRevShareEntryKind,
      basisMinor: Number(raw.basis_minor),
      amountMinor: Number(raw.amount_minor),
      createdAt: date(raw.created_at),
    }));
  }

  /** Payouts not yet paid, oldest first — what a run tries (again). */
  async unpaid(limit: number): Promise<PayoutRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${PAYOUT_COLUMNS} FROM brand_payouts
        WHERE status <> 'paid' ORDER BY created_at, id LIMIT $1`,
      [limit],
    );
    return rows.map(toPayout);
  }

  /** Cite the ledger row once; a retry finds it and re-uses it. */
  async attachTransaction(id: string, transactionId: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE brand_payouts SET transaction_id = $2 WHERE id = $1 AND transaction_id IS NULL`,
      [id, transactionId],
    );
  }

  /** One more attempt that did not pay. Never touches a paid payout. */
  async markFailed(id: string, reason: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE brand_payouts SET status = 'failed', attempts = attempts + 1, last_error = $2
        WHERE id = $1 AND status <> 'paid'`,
      [id, reason.slice(0, 200)],
    );
  }

  /** `true` when this call paid it; `false` when another already had. */
  async markPaid(id: string, transferRef: string, at: Date): Promise<boolean> {
    const rows: Raw[] = await this.dataSource.query(
      `WITH updated AS (
         UPDATE brand_payouts
            SET status = 'paid', attempts = attempts + 1, last_error = NULL, transfer_ref = $2,
                paid_at = $3
          WHERE id = $1 AND status <> 'paid' RETURNING id)
       SELECT id FROM updated`,
      [id, transferRef, at],
    );
    return rows.length > 0;
  }
}
