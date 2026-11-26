/**
 * Every SQL statement behind an organizer's offline-fee bills — TASK-244h
 * (`TRN-5`; PDD §8.14 "Money", PRD §12 q1363). Rows in, rows out; the rules
 * are `TournamentFeeBillService`'s.
 *
 * A bill is written **once per tournament** (`UNIQUE (tournament_id)`) by one
 * `INSERT … SELECT` that sums the frozen fees of its offline shares that ended
 * paid, so two sweeps write one row and the sum is the database's. An attempt
 * is **claimed** with a short lease (`claimed_until`), so the sweep and the
 * organizer's own "pay now" never charge the same bill at once.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  TournamentFeeBillStatusSchema,
  TournamentOrganizerStandingSchema,
  type TournamentFeeBillStatus,
  type TournamentOrganizerStanding,
} from '@jeiger/contracts';
import { DataSource, type EntityManager } from 'typeorm';

import type { Db } from './tournament.store.js';

type Raw = Record<string, unknown>;

/** One `tournament_fee_bills` row, with the tournament's title and region beside it. */
export interface FeeBillRow {
  readonly id: string;
  readonly tournamentId: string;
  readonly tournamentTitle: string;
  readonly region: string;
  readonly organizerUserId: string | null;
  readonly currency: string;
  readonly amountMinor: number;
  readonly status: TournamentFeeBillStatus;
  readonly attempts: number;
  readonly nextAttemptAt: Date | null;
  readonly transactionId: string | null;
  readonly paidAt: Date | null;
  readonly waivedBy: string | null;
  readonly waivedReason: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

const str = (value: unknown): string => String(value);
const strOrNull = (value: unknown): string | null =>
  value === null || value === undefined ? null : String(value);
const dateOf = (value: unknown): Date => new Date(value as string | Date);
const dateOrNull = (value: unknown): Date | null =>
  value === null || value === undefined ? null : new Date(value as string | Date);

function billOf(raw: Raw): FeeBillRow {
  return {
    id: str(raw['id']),
    tournamentId: str(raw['tournament_id']),
    tournamentTitle: str(raw['tournament_title']),
    region: str(raw['region']),
    organizerUserId: strOrNull(raw['organizer_user_id']),
    currency: str(raw['currency']),
    amountMinor: Number(raw['amount_minor']),
    status: TournamentFeeBillStatusSchema.parse(raw['status']),
    attempts: Number(raw['attempts']),
    nextAttemptAt: dateOrNull(raw['next_attempt_at']),
    transactionId: strOrNull(raw['transaction_id']),
    paidAt: dateOrNull(raw['paid_at']),
    waivedBy: strOrNull(raw['waived_by']),
    waivedReason: strOrNull(raw['waived_reason']),
    createdAt: dateOf(raw['created_at']),
    updatedAt: dateOf(raw['updated_at']),
  };
}

const BILL_SELECT = `SELECT b.id, b.tournament_id, t.title AS tournament_title, t.region,
    b.organizer_user_id, b.currency, b.amount_minor, b.status, b.attempts, b.next_attempt_at,
    b.transaction_id, b.paid_at, b.waived_by, b.waived_reason, b.created_at, b.updated_at
  FROM tournament_fee_bills b JOIN tournaments t ON t.id = b.tournament_id`;

/** The patch an attempt's outcome writes (absent fields are kept). */
export interface FeeBillPatch {
  readonly status?: TournamentFeeBillStatus;
  /** `null` clears it (a failed attempt: the next one is a new charge). */
  readonly transactionId?: string | null;
  /** `null` clears it (a final failure, a payment, a waiver). */
  readonly nextAttemptAt?: Date | null;
  readonly paidAt?: Date;
  readonly attemptsDelta?: number;
}

@Injectable()
export class TournamentFeeBillStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  get pool(): Db {
    return this.dataSource.manager;
  }

  async transaction<T>(run: (db: Db) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(async (manager) => run(manager));
  }

  /** The `EntityManager` a transaction's `Db` is — for `AuditService.record(…, manager)`. */
  managerOf(db: Db): EntityManager {
    return db as EntityManager;
  }

  /**
   * Tournaments that have ended (or were cancelled) and have no bill yet, and
   * none of whose offline shares is still waiting to be decided (an erasure or
   * a crash left it; the payment sweep decides it first).
   */
  async tournamentsToBill(db: Db, now: Date, limit: number): Promise<string[]> {
    const rows = (await db.query(
      `SELECT t.id FROM tournaments t
        WHERE t.status <> 'draft' AND (t.ends_at <= $1 OR t.status = 'cancelled')
          AND NOT EXISTS (SELECT 1 FROM tournament_fee_bills b WHERE b.tournament_id = t.id)
          AND NOT EXISTS (
            SELECT 1 FROM tournament_entry_payments p
              JOIN tournament_entries e ON e.id = p.entry_id
             WHERE p.tournament_id = t.id AND p.rail = 'offline' AND p.closed_at IS NULL
               AND p.status IN ('pending', 'paid')
               AND (e.admission IN ('withdrawn', 'disqualified') OR t.status = 'cancelled'))
        ORDER BY t.ends_at, t.id LIMIT $2`,
      [now, limit],
    )) as Raw[];
    return rows.map((row) => str(row['id']));
  }

  /**
   * Write a tournament's bill once: the frozen fees of its offline shares that
   * ended **paid** (a refunded or failed share owes nothing). 0 is `none`, with
   * nothing to charge; anything else is `pending`, due now. `null` when a bill
   * already existed (another sweep wrote it).
   */
  async writeBill(db: Db, tournamentId: string, now: Date): Promise<FeeBillRow | null> {
    const rows = (await db.query(
      `WITH owed AS (
         SELECT t.id, t.organizer_user_id, t.currency,
                COALESCE((SELECT sum(p.fee_minor - p.fee_refunded_minor)
                            FROM tournament_entry_payments p
                           WHERE p.tournament_id = t.id AND p.rail = 'offline'
                             AND p.status = 'paid'), 0)::bigint AS amount
           FROM tournaments t WHERE t.id = $1),
       written AS (
         INSERT INTO tournament_fee_bills
           (tournament_id, organizer_user_id, currency, amount_minor, status, next_attempt_at)
         SELECT id, organizer_user_id, currency, amount,
                CASE WHEN amount = 0 THEN 'none' ELSE 'pending' END,
                CASE WHEN amount = 0 THEN NULL ELSE $2::timestamptz END
           FROM owed
         ON CONFLICT (tournament_id) DO NOTHING
         RETURNING id)
       SELECT id FROM written`,
      [tournamentId, now],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : this.billById(db, str(row['id']));
  }

  async billById(db: Db, id: string): Promise<FeeBillRow | null> {
    const rows = (await db.query(`${BILL_SELECT} WHERE b.id = $1`, [id])) as Raw[];
    const row = rows[0];
    return row === undefined ? null : billOf(row);
  }

  async billOfTournament(db: Db, tournamentId: string): Promise<FeeBillRow | null> {
    const rows = (await db.query(`${BILL_SELECT} WHERE b.tournament_id = $1`, [
      tournamentId,
    ])) as Raw[];
    const row = rows[0];
    return row === undefined ? null : billOf(row);
  }

  /** An organizer's bills, newest first. */
  async billsOf(db: Db, organizerUserId: string): Promise<FeeBillRow[]> {
    const rows = (await db.query(
      `${BILL_SELECT} WHERE b.organizer_user_id = $1 ORDER BY b.created_at DESC, b.id`,
      [organizerUserId],
    )) as Raw[];
    return rows.map(billOf);
  }

  /** Bills the sweep should try now: pending and due, or in flight and due a re-read. */
  async dueBills(db: Db, now: Date, limit: number): Promise<FeeBillRow[]> {
    const rows = (await db.query(
      `${BILL_SELECT}
        WHERE b.status = 'pending' AND b.next_attempt_at <= $1
          AND (b.claimed_until IS NULL OR b.claimed_until <= $1)
        ORDER BY b.next_attempt_at LIMIT $2`,
      [now, limit],
    )) as Raw[];
    return rows.map(billOf);
  }

  /**
   * Claim a bill for one attempt until `leaseUntil`: only from `statuses` and
   * only when nobody else holds it. `null` when another caller has it.
   */
  async claim(
    db: Db,
    id: string,
    statuses: readonly TournamentFeeBillStatus[],
    now: Date,
    leaseUntil: Date,
  ): Promise<FeeBillRow | null> {
    const rows = (await db.query(
      `WITH claimed AS (
         UPDATE tournament_fee_bills SET claimed_until = $4, updated_at = now()
          WHERE id = $1 AND status = ANY($2::text[])
            AND (claimed_until IS NULL OR claimed_until <= $3)
          RETURNING id)
       SELECT id FROM claimed`,
      [id, statuses, now, leaseUntil],
    )) as Raw[];
    return rows.length === 0 ? null : this.billById(db, id);
  }

  /** Write an attempt's outcome and give the claim back. */
  async settle(db: Db, id: string, patch: FeeBillPatch): Promise<FeeBillRow | null> {
    await db.query(
      `UPDATE tournament_fee_bills
          SET status = COALESCE($2, status),
              transaction_id = CASE WHEN $3::boolean THEN $4::uuid ELSE transaction_id END,
              next_attempt_at = CASE WHEN $5::boolean THEN $6::timestamptz ELSE next_attempt_at END,
              paid_at = COALESCE($7, paid_at),
              attempts = attempts + $8,
              claimed_until = NULL,
              updated_at = now()
        WHERE id = $1`,
      [
        id,
        patch.status ?? null,
        patch.transactionId !== undefined,
        patch.transactionId ?? null,
        patch.nextAttemptAt !== undefined,
        patch.nextAttemptAt ?? null,
        patch.paidAt ?? null,
        patch.attemptsDelta ?? 0,
      ],
    );
    return this.billById(db, id);
  }

  /** Waive a pending or failed bill with a reason; `null` when it was neither. */
  async waive(db: Db, id: string, adminId: string, reason: string): Promise<FeeBillRow | null> {
    const rows = (await db.query(
      `WITH waived AS (
         UPDATE tournament_fee_bills
            SET status = 'waived', waived_by = $2, waived_reason = $3, next_attempt_at = NULL,
                claimed_until = NULL, updated_at = now()
          WHERE id = $1 AND status IN ('pending', 'failed') AND transaction_id IS NULL
          RETURNING id)
       SELECT id FROM waived`,
      [id, adminId, reason],
    )) as Raw[];
    return rows.length === 0 ? null : this.billById(db, id);
  }

  /** Does the organizer still have a bill whose retries are spent? */
  async hasFailedBills(db: Db, organizerUserId: string): Promise<boolean> {
    const rows = (await db.query(
      `SELECT 1 FROM tournament_fee_bills
        WHERE organizer_user_id = $1 AND status = 'failed' LIMIT 1`,
      [organizerUserId],
    )) as Raw[];
    return rows.length > 0;
  }

  /** An organizer's standing; `good` when no row was ever written. */
  async standingOf(db: Db, userId: string): Promise<TournamentOrganizerStanding> {
    const rows = (await db.query(
      `SELECT standing FROM tournament_organizer_standings WHERE user_id = $1`,
      [userId],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? 'good' : TournamentOrganizerStandingSchema.parse(row['standing']);
  }

  async setStanding(db: Db, userId: string, standing: TournamentOrganizerStanding): Promise<void> {
    await db.query(
      `INSERT INTO tournament_organizer_standings (user_id, standing) VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET standing = EXCLUDED.standing, updated_at = now()`,
      [userId, standing],
    );
  }

  /** Erasure: the bills are kept (a financial record) and forget their organizer. */
  async forgetOrganizer(db: Db, userId: string): Promise<number> {
    const rows = (await db.query(
      `WITH changed AS (
         UPDATE tournament_fee_bills SET organizer_user_id = NULL, updated_at = now()
          WHERE organizer_user_id = $1 RETURNING 1),
       waivers AS (
         UPDATE tournament_fee_bills SET waived_by = NULL WHERE waived_by = $1 RETURNING 1)
       SELECT (SELECT count(*) FROM changed)::int AS n`,
      [userId],
    )) as Raw[];
    return Number(rows[0]?.['n'] ?? 0);
  }

  /** Erasure: the standing row is the person's alone. */
  async deleteStanding(db: Db, userId: string): Promise<number> {
    const rows = (await db.query(
      `WITH gone AS (DELETE FROM tournament_organizer_standings WHERE user_id = $1 RETURNING 1)
       SELECT count(*)::int AS n FROM gone`,
      [userId],
    )) as Raw[];
    return Number(rows[0]?.['n'] ?? 0);
  }
}
