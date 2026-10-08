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
 * 4. **Attribute the row** (P92a · `MON-5`): fill the payer's plan in force
 *    (`PLAN_IN_FORCE`) where the type requires one and the caller gave none —
 *    *before* the fee is resolved, so a plan-keyed `fee_schedule` row applies —
 *    fall back to the payer's billing country where the request could not be
 *    placed (a charge is attributed where the payer bills, not nowhere), copy
 *    the partner off the `fee_schedule` row it cites, and count every
 *    dimension still missing (`attributionGapsOf`). A gap is a warning and a
 *    counter, **never a refusal**: a ledger that refused to record a charge
 *    because a report could not split it would be the one place the money
 *    disappeared (the same reason an unresolvable fee is a fee of zero).
 *    TASK-107b adds the **brand** (ADR-170 §4, `movementBrandOf`): the paying
 *    account's home brand, else the request's, else the core — and resolves
 *    the fee by that same brand, so a row's price and its brand cannot
 *    disagree.
 *
 * It does not charge anybody. Taking money is the Stripe gateway's; this
 * records that it happened.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  LedgerEntryInputSchema,
  attributionGapsOf,
  canTransitionTransaction,
  movementBrandOf,
  payerAudiencesOf,
  refundedStatusFor,
  requiredAttributionOf,
  type LedgerEntryInput,
  type Transaction,
  type TransactionStatus,
} from '@jeiger/contracts';

import { currentBrandScope } from '../../../common/brand-scope.js';
import {
  PLAN_IN_FORCE,
  type PlanInForcePort,
} from '../../entitlement/subscriptions/plan-in-force.port.js';
import { HOME_BRANDS, type HomeBrandsPort } from '../../identity/account/home-brands.port.js';
import { FEE_ENGINE, type FeeEnginePort } from '../../monetization/fees/fee.port.js';
import { BillingStore } from '../billing/billing.store.js';
import { CommerceMetrics } from '../webhooks/commerce-metrics.js';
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
    @Inject(PLAN_IN_FORCE) private readonly plans: PlanInForcePort,
    private readonly metrics: CommerceMetrics,
    private readonly billing: BillingStore,
    // TASK-107b. Optional so a composition root without identity still
    // records money; it then attributes by the request's brand alone.
    @Optional() @Inject(HOME_BRANDS) private readonly homeBrands?: HomeBrandsPort,
  ) {}

  async record(entry: LedgerEntryInput): Promise<Transaction> {
    const parsed = LedgerEntryInputSchema.parse(await this.attribute(entry));
    this.measure(parsed);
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
    // The plan and the region first: both are inputs to the fee (rule 4).
    const planId = entry.planId ?? (await this.planFor(entry));
    const region = entry.region ?? (await this.regionFor(entry));
    const brandId = await this.brandFor(entry);
    const resolved =
      entry.stream == null
        ? null
        : await this.fees.resolveFee(
            {
              stream: entry.stream,
              ...(region == null ? {} : { region }),
              ...(planId == null ? {} : { planId }),
              brandId,
            },
            entry.amount,
            entry.currency,
          );

    return this.record({
      ...entry,
      ...(planId == null ? {} : { planId }),
      ...(region == null ? {} : { region }),
      brandId,
      feeAmount: resolved?.feeAmount ?? 0,
      metadata: { ...entry.metadata },
      ...(resolved?.row == null
        ? {}
        : { feeScheduleId: resolved.row.id, partnerId: resolved.row.partnerId }),
    } as LedgerEntryInput);
  }

  /**
   * Rule 4's filling half. Only what the caller left out is filled, so a caller
   * that knows better (a subscription charge naming the plan it charged for) is
   * believed, exactly as an explicit `feeAmount` is.
   */
  private async attribute(entry: LedgerEntryInput): Promise<LedgerEntryInput> {
    const planId = entry.planId ?? (await this.planFor(entry));
    const region = entry.region ?? (await this.regionFor(entry));
    const partnerId =
      entry.partnerId !== undefined || entry.feeScheduleId == null
        ? entry.partnerId
        : await this.fees.partnerOf(entry.feeScheduleId);
    const brandId = await this.brandFor(entry);
    return {
      ...entry,
      ...(planId == null ? {} : { planId }),
      ...(region == null ? {} : { region }),
      ...(partnerId == null ? {} : { partnerId }),
      ...(brandId == null ? {} : { brandId }),
    };
  }

  /**
   * The brand the movement went through (`movementBrandOf`, ADR-170 §4). The
   * caller's answer wins (`null` included); otherwise an account payer's home
   * brand, and only for a movement no account pays, the request's. A home
   * brand that cannot be read falls back to the request's brand — logged,
   * never a failed record.
   */
  private async brandFor(entry: {
    readonly type: LedgerEntryInput['type'];
    readonly payerId?: string | null | undefined;
    readonly brandId?: string | null | undefined;
  }): Promise<string | null> {
    if (entry.brandId !== undefined) return entry.brandId;
    let payerHomeBrand: string | null | undefined;
    if (entry.payerId != null && this.homeBrands !== undefined) {
      try {
        payerHomeBrand = await this.homeBrands.homeBrandOf(entry.payerId);
      } catch (error) {
        this.logger.warn(
          `could not read the payer's home brand for a ${entry.type} row; using the request's: ` +
            (error instanceof Error ? error.message : String(error)),
        );
      }
    }
    return movementBrandOf({ payerHomeBrand, requestBrand: currentBrandScope()?.id });
  }

  /**
   * The payer's billing country, when the row requires a region and the
   * request could not be placed. `billing_profiles` is this module's own table;
   * a failure is an unattributed region, never a failed record.
   */
  private async regionFor(
    entry: Pick<LedgerEntryInput, 'type' | 'payerId'> & { readonly feeAmount?: number },
  ): Promise<string | null> {
    if (entry.payerId == null) return null;
    const required = requiredAttributionOf(entry.type, entry.feeAmount ?? 0, true);
    if (!required.includes('region')) return null;
    try {
      return (await this.billing.findProfile(entry.payerId))?.country ?? null;
    } catch (error) {
      this.logger.warn(
        `could not read the billing country for a ${entry.type} row; recording none: ` +
          (error instanceof Error ? error.message : String(error)),
      );
      return null;
    }
  }

  /**
   * The payer's plan in force, when the row's type requires one and a stream
   * says whose plan to look for. A failure is an unattributed plan, logged and
   * counted by `measure`, never a failed record.
   */
  private async planFor(
    entry: Pick<LedgerEntryInput, 'type' | 'payerId' | 'stream'>,
  ): Promise<string | null> {
    if (entry.payerId == null) return null;
    if (!requiredAttributionOf(entry.type, 0, true).includes('plan')) return null;
    const audiences = payerAudiencesOf(entry.stream);
    if (audiences.length === 0) return null;
    try {
      return await this.plans.planInForce(entry.payerId, audiences);
    } catch (error) {
      this.logger.warn(
        `could not read the plan in force for a ${entry.type} row; recording none: ` +
          (error instanceof Error ? error.message : String(error)),
      );
      return null;
    }
  }

  /** Rule 4's measuring half. Never ids in a label or a log line — types and dimensions only. */
  private measure(entry: LedgerEntryInput): void {
    const gaps = attributionGapsOf(entry);
    if (gaps.length === 0) return;
    for (const gap of gaps) this.metrics.recordUnattributed(entry.type, gap);
    this.logger.warn(
      `a ${entry.type} row on stream ${entry.stream ?? 'none'} was recorded without: ${gaps.join(', ')}`,
    );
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
          partnerId: parent.partnerId,
          // TASK-107b · a refund is its parent's brand's, wherever it is asked from.
          brandId: parent.brandId,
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
