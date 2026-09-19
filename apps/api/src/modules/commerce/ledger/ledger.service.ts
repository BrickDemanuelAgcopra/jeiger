/**
 * `LEDGER` — PDD §13's "every money movement is a `transactions` row".
 *
 * Three responsibilities and no fourth:
 *
 * 1. **Validate the entry** against `LedgerEntryInputSchema` before it is
 *    written. The database enforces the same rules, and both exist for the
 *    reason `ledgerViolations`' own comment gives — a constraint says "no" and
 *    a service says "here is which field".
 * 2. **Resolve the fee**, when the caller has not. A caller that passes
 *    `feeAmount` explicitly (a webhook reporting what Stripe already took) is
 *    believed; a caller that passes a `stream` and no fee gets `FEE_ENGINE`
 *    run for it, which is what makes "every charge resolves via `fee_schedule`"
 *    true without seven modules each remembering to do it.
 * 3. **Keep a refund and its parent consistent**, in one transaction.
 *
 * It does not charge anybody. Taking money is the Stripe gateway's; this
 * records that it happened.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  LedgerEntryInputSchema,
  canTransitionTransaction,
  refundedStatusFor,
  type LedgerEntryInput,
  type Transaction,
  type TransactionStatus,
} from '@jeiger/contracts';

import { FEE_ENGINE, type FeeEnginePort } from '../../monetization/fees/fee.port.js';
import {
  LedgerParentMissingError,
  LedgerReversalTooLargeError,
  type LedgerPort,
  type LedgerReversalInput,
} from './ledger.port.js';
import { LedgerStore } from './ledger.store.js';

/**
 * The parent's status once `returned` of it is out (PRD §12 q472).
 *
 * A refund moves it along `refundedStatusFor`. A **chargeback** marks it
 * `disputed` instead: the bank has taken the money, but the outcome is
 * undecided, and a charge that read `refunded` could never be reinstated by a
 * won dispute (`refunded` is terminal) nor be told apart from one the platform
 * chose to return. `refunded_amount` counts the chargeback either way, which
 * is what `ledgerViolations`' `refunded_total_matches` asks of it.
 */
export function reversedStatusFor(
  parent: Pick<Transaction, 'amount' | 'status'>,
  type: 'refund' | 'chargeback',
  returned: number,
): TransactionStatus {
  if (type === 'chargeback' && canTransitionTransaction(parent.status, 'disputed')) {
    return 'disputed';
  }
  if (parent.status === 'disputed') return 'disputed';
  return refundedStatusFor(parent.amount, returned);
}

/** What a caller passes when it wants the fee resolved for it. */
export interface UnpricedLedgerEntry extends Omit<LedgerEntryInput, 'feeAmount' | 'metadata'> {
  readonly metadata?: Readonly<Record<string, string>> | undefined;
}

@Injectable()
export class LedgerService implements LedgerPort {
  private readonly logger = new Logger(LedgerService.name);

  constructor(
    private readonly store: LedgerStore,
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(FEE_ENGINE) private readonly fees: FeeEnginePort,
  ) {}

  async record(entry: LedgerEntryInput): Promise<Transaction> {
    const parsed = LedgerEntryInputSchema.parse(entry);
    return this.store.insert(parsed);
  }

  /**
   * Record a movement whose fee JEIGER has to work out.
   *
   * The one path that makes `MON-1` automatic rather than remembered: a caller
   * names the stream and the amount, and the `fee_schedule` row that applies is
   * found, applied and *cited* on the row (`feeScheduleId`), so the finance
   * console can answer "why was I charged this" from the ledger alone.
   *
   * A fee that cannot be resolved is a fee of zero (see `FEE_ENGINE`'s header
   * for why that direction), and the movement is still recorded — the charge
   * happened either way, and a ledger that refused to record it would be the
   * one place the money disappeared.
   */
  async recordPriced(entry: UnpricedLedgerEntry): Promise<Transaction> {
    const resolved =
      entry.stream == null
        ? null
        : await this.fees.resolveFee(
            {
              stream: entry.stream,
              ...(entry.region == null ? {} : { region: entry.region }),
              ...(entry.planId == null ? {} : { planId: entry.planId }),
            },
            entry.amount,
            entry.currency,
          );

    return this.record({
      ...entry,
      feeAmount: resolved?.feeAmount ?? 0,
      metadata: { ...entry.metadata },
      ...(resolved?.row == null ? {} : { feeScheduleId: resolved.row.id }),
    } as LedgerEntryInput);
  }

  /**
   * A refund or chargeback: a new row, and the parent's totals moved with it.
   *
   * One transaction, and the parent is locked first. Two concurrent partial
   * refunds would otherwise each read the same stale `refunded_amount` and each
   * pass their own check — the database's own trigger catches that too, but
   * catching it here means the caller gets `LedgerReversalTooLargeError` rather
   * than a constraint violation it has to interpret.
   */
  async recordReversal(input: LedgerReversalInput): Promise<Transaction> {
    return this.dataSource.transaction(async (manager) => {
      const parent = await this.store.findForUpdate(input.parentTransactionId, manager);
      if (parent === null) throw new LedgerParentMissingError(input.parentTransactionId);

      const live = await this.store.reversalsOf(parent.id, manager);
      const alreadyReturned = live
        .filter((row) => row.status === 'succeeded' || row.status === 'pending')
        .reduce((total, row) => total + row.amount, 0);
      const available = parent.amount - alreadyReturned;

      if (input.amount > available) {
        throw new LedgerReversalTooLargeError(parent.id, input.amount, available);
      }

      const reversal = await this.store.insert(
        {
          type: input.type,
          payerId: parent.payeeId,
          payeeId: parent.payerId,
          eventId: parent.eventId,
          giftId: parent.giftId,
          amount: input.amount,
          // A reversal carries no fee of its own. Whether the platform keeps
          // its commission on a refunded charge is a commercial decision
          // nothing in the documents answers; recording zero here and leaving
          // the parent's `fee_amount` standing is the neutral reading, and the
          // finance console shows both. PRD §12 records it.
          feeAmount: 0,
          taxAmount: 0,
          currency: parent.currency,
          stream: parent.stream,
          surface: input.surface,
          region: parent.region,
          planId: parent.planId,
          provider: input.provider,
          providerRef: input.providerRef ?? null,
          status: input.status,
          parentTransactionId: parent.id,
          metadata: { ...input.metadata },
        } as LedgerEntryInput,
        manager,
      );

      // Only a reversal that moved (or will move) money counts against the
      // parent. A failed refund must leave room for the retry.
      if (reversal.status === 'succeeded' || reversal.status === 'pending') {
        const returned = alreadyReturned + input.amount;
        await this.store.setRefunded(
          parent.id,
          returned,
          reversedStatusFor(parent, input.type, returned),
          manager,
        );
      }

      return reversal;
    });
  }

  /**
   * A dispute closed (PRD §12 q472, P77). The chargeback that
   * `recordReversal` counted against its charge is settled one way or the other:
   *
   * - **won** — the reversal is released (`cancelled`, which the totals exclude)
   *   and the charge's refunded total and status are recomputed from what is
   *   still live: `succeeded` again, or `partially_refunded` if a refund had
   *   already been issued before the dispute;
   * - **lost** — the reversal is `succeeded` and the charge `reversed`.
   *
   * One transaction, parent locked first (the `recordReversal` order). The
   * status is written here rather than through `advance`, because what it
   * becomes is this rule's to decide: `disputed → partially_refunded` is not a
   * move `TRANSACTION_TRANSITIONS` offers a caller, and must not be.
   *
   * Idempotent: a reversal already closed is left as it is.
   */
  async closeDispute(reversalId: string, won: boolean): Promise<Transaction | null> {
    return this.dataSource.transaction(async (manager) => {
      const reversal = await this.store.findById(reversalId, manager);
      if (reversal?.parentTransactionId == null || reversal.type !== 'chargeback') return null;
      const parent = await this.store.findForUpdate(reversal.parentTransactionId, manager);
      if (parent === null) return null;
      if (reversal.status !== 'pending') return parent;

      await this.store.setStatus(reversal.id, won ? 'cancelled' : 'succeeded', { manager });
      const live = (await this.store.reversalsOf(parent.id, manager)).filter(
        (row) => row.status === 'succeeded' || row.status === 'pending',
      );
      const returned = live.reduce((total, row) => total + row.amount, 0);
      const stillDisputed = live.some(
        (row) => row.type === 'chargeback' && row.status === 'pending',
      );
      const status: TransactionStatus = stillDisputed
        ? 'disputed'
        : won
          ? refundedStatusFor(parent.amount, returned)
          : 'reversed';
      await this.store.setRefunded(parent.id, returned, status, manager);
      return this.store.findById(parent.id, manager);
    });
  }

  /**
   * Advance a movement's status.
   *
   * Refuses a transition `TRANSACTION_TRANSITIONS` does not allow, rather than
   * writing it and letting the reconciliation report find it later. The most
   * valuable refusal is `failed → succeeded`: a dunning retry is a *new*
   * PaymentIntent and must be a new row, or attempt three overwrites the
   * evidence of attempts one and two.
   */
  async advance(
    id: string,
    to: TransactionStatus,
    providerRef?: string,
  ): Promise<Transaction | null> {
    const existing = await this.store.findById(id);
    if (existing === null) return null;
    if (existing.status === to) return existing;

    if (!canTransitionTransaction(existing.status, to)) {
      this.logger.warn(
        `refused transaction ${id}: ${existing.status} → ${to} is not an allowed transition`,
      );
      return existing;
    }

    await this.store.setStatus(id, to, providerRef === undefined ? {} : { providerRef });
    return this.store.findById(id);
  }

  /**
   * Cite the processor's id on a row recorded before the processor was asked
   * (P68: a consumable purchase is recorded `pending`, *then* the
   * PaymentIntent is created). Only a row that has none yet: a reference is
   * what `payment_intent.*` finds the row by, and re-pointing one would let
   * a second intent settle the first's purchase.
   */
  async attachProviderRef(id: string, providerRef: string): Promise<Transaction | null> {
    const existing = await this.store.findById(id);
    if (existing === null) return null;
    if (existing.providerRef === providerRef) return existing;
    if (existing.providerRef !== null) {
      throw new Error(`transaction ${id} already cites ${existing.providerRef}`);
    }
    await this.store.setStatus(id, existing.status, { providerRef });
    return this.store.findById(id);
  }

  findById(id: string): Promise<Transaction | null> {
    return this.store.findById(id);
  }

  findByProviderRef(
    provider: LedgerEntryInput['provider'],
    ref: string,
  ): Promise<Transaction | null> {
    return this.store.findByProviderRef(provider, ref);
  }
}
