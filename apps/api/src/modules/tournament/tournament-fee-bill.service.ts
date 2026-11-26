/* oxlint-disable no-await-in-loop -- the sweep bills one tournament and charges
   one card at a time on purpose: each attempt calls Stripe, and a parallel batch
   would hold every connection at once. */
/**
 * The organizer's bill for the platform fees of offline entries — TASK-244h
 * (`TRN-5`; PDD §8.14 "Money", PRD §12 q1359, q1363).
 *
 * An offline share's `tournament_entry_fee` is frozen on the share and carried
 * by the organizer (q1359): the money never passed JEIGER, so the fee is billed.
 *
 * - **Once per tournament.** When a tournament passes `ends_at` or is
 *   cancelled, the tournament sweep writes its bill: the fees of the offline
 *   shares that ended **paid** (`TournamentFeeBillStore.writeBill`). A 0 total
 *   is a `none` row with nothing charged — the case while fee rows ship at zero
 *   — so the sweep never asks again.
 * - **Charged off-session** on the organizer's default saved card through
 *   commerce's `TOURNAMENT_ENTRY_BILLING.chargeFeeBill` (ledger type
 *   `tournament_fee_bill`, stream `tournament_entry_fee`, key
 *   `tournament-fee-bill:<id>:<attempt>`). A decline is retried at
 *   `tournament.fee_bill_retry_hours` after the bill was written; when the list
 *   is spent the bill is `failed` and the organizer **past due**.
 * - **Standing is a column beside the bills** (`tournament_organizer_standings`),
 *   never a state an administrator undoes: `past_due` while any bill is
 *   `failed`, `good` again once each is paid (the organizer's "pay now") or
 *   waived (an administrator, audited).
 * - **What it gates.** Publishing a tournament with a priced division while
 *   past due (`fee_bill_past_due`), and publishing a priced division the
 *   offline rail can pay, at a fee above zero, without a saved card
 *   (`offline_fees_need_card`). Running a tournament already published is
 *   never blocked.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import type {
  CurrencyCode,
  MyTournamentFeeBillsView,
  TournamentFeeBillStatus,
  TournamentFeeBillView,
  TransactionStatus,
} from '@jeiger/contracts';

import { LEDGER, type LedgerPort } from '../commerce/ledger/ledger.port.js';
import {
  TOURNAMENT_ENTRY_BILLING,
  type TournamentEntryBillingPort,
  type TournamentFeeBillChargeOutcome,
} from '../commerce/tournament-billing/tournament-entry-billing.port.js';
import { AuditService } from '../config/audit.service.js';
import { ConfigStore } from '../config/config-store.service.js';
import { TournamentRejectedError } from './tournament.errors.js';
import type { Db, DivisionRow, TournamentRow } from './tournament.store.js';
import { TournamentFeeBillStore, type FeeBillRow } from './tournament-fee-bill.store.js';
import { TournamentNotifier } from './tournament-notifier.service.js';
import { TournamentPaymentService } from './tournament-payment.service.js';
import { feeBillView } from './tournament-views.js';

/** How long one attempt holds its bill (a Stripe call is seconds). */
const LEASE_MS = 10 * 60_000;
/** How long an attempt Stripe is still processing waits before it is re-read. */
const IN_FLIGHT_RECHECK_MS = 60 * 60_000;

/** The ledger statuses that mean the money arrived. */
const MONEY_ARRIVED: ReadonlySet<TransactionStatus> = new Set([
  'succeeded',
  'partially_refunded',
  'refunded',
  'disputed',
]);
/** The ledger statuses that mean the attempt is over without money. */
const ATTEMPT_OVER: ReadonlySet<TransactionStatus> = new Set(['failed', 'cancelled']);

/**
 * When a bill's next automatic attempt falls after `failures` declines: the
 * retry schedule's entry, counted from when the bill was written; `null` when
 * the schedule is spent (the bill fails, the organizer is past due).
 */
export function nextFeeBillAttempt(
  createdAt: Date,
  failures: number,
  retryHours: readonly number[],
  now: Date,
): Date | null {
  const hours = retryHours[failures - 1];
  if (hours === undefined) return null;
  return new Date(Math.max(now.getTime(), createdAt.getTime() + hours * 3_600_000));
}

@Injectable()
export class TournamentFeeBillService {
  private readonly logger = new Logger(TournamentFeeBillService.name);

  constructor(
    private readonly store: TournamentFeeBillStore,
    private readonly payments: TournamentPaymentService,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
    @Inject(TOURNAMENT_ENTRY_BILLING) private readonly billing: TournamentEntryBillingPort,
    @Inject(LEDGER) private readonly ledger: LedgerPort,
    private readonly notifier: TournamentNotifier,
  ) {}

  /* ------------------------------------------------------------- publish */

  /**
   * What publishing a tournament asks of its organizer's bills: nothing unless
   * a division is priced; then a past-due standing refuses, and a priced
   * division the offline rail can pay, at a resolved fee above zero, needs a
   * saved card to bill it to.
   */
  async assertMayPublish(
    db: Db,
    organizerUserId: string,
    tournament: Pick<TournamentRow, 'region' | 'currency'>,
    divisions: readonly Pick<DivisionRow, 'entryFeeMinor'>[],
    now: Date,
  ): Promise<void> {
    const priced = divisions.filter((division) => division.entryFeeMinor > 0);
    if (priced.length === 0) return;
    if ((await this.store.standingOf(db, organizerUserId)) === 'past_due') {
      throw new TournamentRejectedError(
        'fee_bill_past_due',
        'A bill for platform fees is unpaid. Pay it before publishing a tournament with entry fees.',
      );
    }
    const rails = await this.payments.railsFor(tournament);
    if (!rails.includes('offline')) return;
    let owesFees = false;
    for (const division of priced) {
      if ((await this.payments.feeFor(tournament, division.entryFeeMinor, now)) > 0) {
        owesFees = true;
        break;
      }
    }
    if (owesFees && !(await this.billing.hasSavedMethod(organizerUserId))) {
      throw new TournamentRejectedError(
        'offline_fees_need_card',
        'Save a card first: platform fees on entries paid offline are billed to you.',
      );
    }
  }

  /* --------------------------------------------------------------- sweep */

  /** Write the bills of tournaments that have ended, then try the ones due. */
  async sweep(now: Date, limit: number): Promise<number> {
    let moved = 0;
    for (const tournamentId of await this.store.tournamentsToBill(this.store.pool, now, limit)) {
      const bill = await this.store.transaction(async (db) =>
        this.store.writeBill(db, tournamentId, now),
      );
      if (bill !== null) moved += 1;
    }
    for (const bill of await this.store.dueBills(this.store.pool, now, limit)) {
      if ((await this.attempt(bill.id, ['pending'], now)) !== null) moved += 1;
    }
    return moved;
  }

  /* ----------------------------------------------------------- organizer */

  async mine(userId: string): Promise<MyTournamentFeeBillsView> {
    const db = this.store.pool;
    const [standing, bills] = await Promise.all([
      this.store.standingOf(db, userId),
      this.store.billsOf(db, userId),
    ]);
    return { standing, items: bills.map(feeBillView) };
  }

  /**
   * The organizer pays a pending or failed bill now, on their saved card. A
   * decline answers `fee_bill_declined` and leaves the bill as it was (one more
   * attempt counted); a success restores their standing once nothing is failed.
   */
  async payNow(userId: string, billId: string, now = new Date()): Promise<TournamentFeeBillView> {
    const found = await this.store.billById(this.store.pool, billId);
    if (found === null || found.organizerUserId !== userId) throw notFound();
    if (found.status !== 'pending' && found.status !== 'failed') {
      throw new TournamentRejectedError('transition', 'Nothing is owed on this bill.', {
        status: found.status,
      });
    }
    if (found.transactionId !== null) {
      throw new TournamentRejectedError(
        'transition',
        'A payment on this bill is still being processed.',
      );
    }
    const settled = await this.attempt(billId, ['pending', 'failed'], now, { manual: true });
    if (settled === null) {
      throw new TournamentRejectedError('transition', 'This bill is being charged right now.');
    }
    const outcome = settled.outcome;
    if (outcome?.status === 'failed' || outcome?.status === 'no_method') {
      throw new TournamentRejectedError(
        'fee_bill_declined',
        outcome.status === 'no_method'
          ? 'There is no saved card to charge.'
          : 'The card was declined.',
        { code: outcome.code ?? outcome.status },
      );
    }
    return feeBillView(settled.bill);
  }

  /* --------------------------------------------------------------- admin */

  async forTournament(tournamentId: string): Promise<TournamentFeeBillView> {
    const bill = await this.store.billOfTournament(this.store.pool, tournamentId);
    if (bill === null) {
      throw new TournamentRejectedError('not_found', 'No fee bill for this tournament yet.');
    }
    return feeBillView(bill);
  }

  /** An administrator waives a pending or failed bill, with a reason; audited. */
  async waive(
    adminId: string,
    tournamentId: string,
    reason: string,
  ): Promise<TournamentFeeBillView> {
    const waived = await this.store.transaction(async (db) => {
      const bill = await this.store.billOfTournament(db, tournamentId);
      if (bill === null) {
        throw new TournamentRejectedError('not_found', 'No fee bill for this tournament yet.');
      }
      const after = await this.store.waive(db, bill.id, adminId, reason);
      if (after === null) {
        throw new TournamentRejectedError(
          'transition',
          'Only a pending or failed bill with no payment in progress can be waived.',
          { status: bill.status },
        );
      }
      await this.audit.record(
        {
          actorId: adminId,
          action: 'tournament.fee_bill.waive',
          entityType: 'tournament_fee_bill',
          entityId: bill.id,
          before: auditShape(bill),
          after: { ...auditShape(after), reason },
        },
        this.store.managerOf(db),
      );
      await this.restoreStanding(db, after.organizerUserId);
      return after;
    });
    return feeBillView(waived);
  }

  /* ------------------------------------------------------------- private */

  /**
   * One attempt at a bill, under a claim: re-read a charge still in flight, or
   * raise a new one. `null` when another caller holds the bill.
   */
  private async attempt(
    billId: string,
    statuses: readonly TournamentFeeBillStatus[],
    now: Date,
    options: { readonly manual?: boolean } = {},
  ): Promise<{ bill: FeeBillRow; outcome: TournamentFeeBillChargeOutcome | null } | null> {
    const bill = await this.store.transaction(async (db) =>
      this.store.claim(db, billId, statuses, now, new Date(now.getTime() + LEASE_MS)),
    );
    if (bill === null) return null;
    if (bill.transactionId !== null) return { bill: await this.reread(bill, now), outcome: null };
    if (bill.organizerUserId === null) {
      // The organizer was erased: nobody is left to charge, and no standing to set.
      const failed = await this.store.transaction(async (db) =>
        this.store.settle(db, bill.id, { status: 'failed', nextAttemptAt: null }),
      );
      return { bill: failed ?? bill, outcome: null };
    }

    const outcome = await this.billing.chargeFeeBill({
      payerUserId: bill.organizerUserId,
      amount: bill.amountMinor,
      currency: bill.currency as CurrencyCode,
      region: bill.region,
      reference: bill.id,
      tournamentId: bill.tournamentId,
      idempotencyKey: `tournament-fee-bill:${bill.id}:${String(bill.attempts)}`,
    });
    const after = await this.store.transaction(async (db) => {
      if (outcome.status === 'succeeded' && outcome.transactionId !== null) {
        return this.paid(db, bill, outcome.transactionId, now);
      }
      if (outcome.status === 'pending' && outcome.transactionId !== null) {
        return this.store.settle(db, bill.id, {
          transactionId: outcome.transactionId,
          nextAttemptAt: new Date(now.getTime() + IN_FLIGHT_RECHECK_MS),
          attemptsDelta: 1,
        });
      }
      if (options.manual === true) {
        // The organizer's own try: counted, the schedule left as it was.
        return this.store.settle(db, bill.id, { attemptsDelta: 1 });
      }
      return this.declined(db, bill, now);
    });
    if (outcome.status === 'failed' || outcome.status === 'no_method') {
      this.logger.warn(
        `tournament fee bill ${bill.id}: not charged (${outcome.code ?? outcome.status})`,
      );
    }
    await this.announceFailed(bill, after);
    return { bill: after ?? bill, outcome };
  }

  /** A charge Stripe was still processing: paid, over, or asked about again later. */
  private async reread(bill: FeeBillRow, now: Date): Promise<FeeBillRow> {
    const transactionId = bill.transactionId ?? '';
    try {
      await this.billing.reconcile(transactionId);
    } catch (error) {
      this.logger.warn(
        `tournament fee bill ${bill.id}: Stripe not asked (${
          error instanceof Error ? error.message : String(error)
        })`,
      );
    }
    const charge = await this.ledger.findById(transactionId);
    const after = await this.store.transaction(async (db) => {
      if (charge !== null && MONEY_ARRIVED.has(charge.status)) {
        return this.paid(db, bill, transactionId, now);
      }
      if (charge === null || ATTEMPT_OVER.has(charge.status)) {
        return this.declined(db, bill, now, { attemptsDelta: 0 });
      }
      return this.store.settle(db, bill.id, {
        nextAttemptAt: new Date(now.getTime() + IN_FLIGHT_RECHECK_MS),
      });
    });
    await this.announceFailed(bill, after);
    return after ?? bill;
  }

  /**
   * TASK-244i (q1368): the organizer hears once that a bill's retries are spent
   * and they are past due — after the commit, keyed on the bill.
   */
  private async announceFailed(before: FeeBillRow, after: FeeBillRow | null): Promise<void> {
    if (after === null || after.status !== 'failed' || before.status === 'failed') return;
    await this.notifier.send([
      {
        kind: 'fee_bill_failed',
        billId: after.id,
        tournamentId: after.tournamentId,
        tournamentTitle: after.tournamentTitle,
        organizerUserId: after.organizerUserId,
        amountMinor: after.amountMinor,
        currency: after.currency,
      },
    ]);
  }

  private async paid(
    db: Db,
    bill: FeeBillRow,
    transactionId: string,
    now: Date,
  ): Promise<FeeBillRow | null> {
    const after = await this.store.settle(db, bill.id, {
      status: 'paid',
      transactionId,
      paidAt: now,
      nextAttemptAt: null,
      attemptsDelta: bill.transactionId === null ? 1 : 0,
    });
    await this.restoreStanding(db, bill.organizerUserId);
    return after;
  }

  /** A decline: the next retry, or — the schedule spent — failed and past due. */
  private async declined(
    db: Db,
    bill: FeeBillRow,
    now: Date,
    options: { readonly attemptsDelta?: number } = {},
  ): Promise<FeeBillRow | null> {
    const delta = options.attemptsDelta ?? 1;
    const failures = bill.attempts + delta;
    const retries = await this.config.get('tournament.fee_bill_retry_hours');
    const next = nextFeeBillAttempt(bill.createdAt, failures, retries, now);
    if (next !== null) {
      return this.store.settle(db, bill.id, {
        transactionId: null,
        nextAttemptAt: next,
        attemptsDelta: delta,
      });
    }
    const after = await this.store.settle(db, bill.id, {
      status: 'failed',
      transactionId: null,
      nextAttemptAt: null,
      attemptsDelta: delta,
    });
    if (bill.organizerUserId !== null) {
      await this.store.setStanding(db, bill.organizerUserId, 'past_due');
    }
    return after;
  }

  /** `good` again once no bill of the organizer's is failed. */
  private async restoreStanding(db: Db, organizerUserId: string | null): Promise<void> {
    if (organizerUserId === null) return;
    if (await this.store.hasFailedBills(db, organizerUserId)) return;
    if ((await this.store.standingOf(db, organizerUserId)) === 'past_due') {
      await this.store.setStanding(db, organizerUserId, 'good');
    }
  }
}

function auditShape(bill: FeeBillRow): Record<string, unknown> {
  return {
    tournamentId: bill.tournamentId,
    organizerUserId: bill.organizerUserId,
    amountMinor: bill.amountMinor,
    currency: bill.currency,
    status: bill.status,
    attempts: bill.attempts,
  };
}

function notFound(): TournamentRejectedError {
  return new TournamentRejectedError('not_found', 'No such fee bill.');
}
