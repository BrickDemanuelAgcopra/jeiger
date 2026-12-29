/**
 * Refunds — `PLAN-3`'s "refunds" and feature map §28's finance console row.
 *
 * ## A refund is a new ledger row, never an edit
 *
 * CLAUDE.md forbids mutating ledger rows, and the money columns of
 * `transactions` are immutable by database trigger. So a refund is a second row
 * of type `refund` pointing at the first, and the parent's `refunded_amount`
 * and `status` move with it — in one transaction, through
 * `LedgerService.recordReversal`, which is the only place that rule is stated.
 *
 * ## Two doors, two windows
 *
 * `billing.refund_window_days` bounds the **self-service** path — fourteen days
 * by default, the EU distance-selling cooling-off period, and region-scoped
 * because it is a legal question per market. It bounds nothing a Finance or
 * Billing administrator does: `permission.refund.issue` can refund any
 * transaction the processor still holds, because a statutory or goodwill refund
 * is precisely the case a window gets in the way of.
 *
 * ## Stripe is asked first, and the ledger records what it answered
 *
 * The other order — record, then ask — would leave a `refund` row for money
 * that never moved if Stripe refused, and the parent's `refunded_amount`
 * already reduced, so a legitimate retry would be refused as "too large". The
 * ledger's `pending`/`failed` states exist for the window in between.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { CommerceSurface, Transaction } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { AuditService } from '../../config/audit.service.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { LedgerStore } from '../ledger/ledger.store.js';
import { PayeeRecoveryService } from '../recoveries/payee-recovery.service.js';
import { STRIPE_GATEWAY, type StripeGatewayPort } from '../stripe/stripe.gateway.js';

export const REFUND_AUDIT_ENTITY_TYPE = 'transaction';
export const REFUND_AUDIT_ACTION = 'transaction.refund';

export class RefundRejectedError extends Error {
  constructor(
    readonly reason:
      'not_found' | 'not_refundable' | 'window_closed' | 'too_large' | 'not_configured',
    message: string,
  ) {
    super(message);
    this.name = 'RefundRejectedError';
  }
}

@Injectable()
export class RefundService {
  private readonly logger = new Logger(RefundService.name);

  constructor(
    private readonly ledger: LedgerService,
    private readonly store: LedgerStore,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
    @Inject(STRIPE_GATEWAY) private readonly stripe: StripeGatewayPort,
    // TASK-340. Optional and last, so a hand-built service recovers nothing and needs no new stub.
    @Optional() private readonly recoveries?: PayeeRecoveryService,
  ) {}

  /**
   * Refund a transaction.
   *
   * @param actorId The administrator, or `null` for a self-service refund.
   * @param amount Minor units; omitted refunds what is left.
   */
  async refund(args: {
    readonly transactionId: string;
    readonly actorId: string | null;
    readonly amount?: number | undefined;
    readonly reason?: 'duplicate' | 'fraudulent' | 'requested_by_customer' | undefined;
    readonly surface: CommerceSurface;
    readonly idempotencyKey?: string | undefined;
    /** Enforced only when `actorId` is null — see the header. */
    readonly enforceWindow: boolean;
    readonly region?: string | undefined;
    /** Carried on the `refund` row beside the reason — a seller's own reference. */
    readonly metadata?: Readonly<Record<string, string>> | undefined;
  }): Promise<Transaction> {
    const parent = await this.store.findById(args.transactionId);
    if (parent === null) {
      throw new RefundRejectedError('not_found', 'There is no such transaction.');
    }

    if (parent.status !== 'succeeded' && parent.status !== 'partially_refunded') {
      throw new RefundRejectedError(
        'not_refundable',
        `A transaction that is ${parent.status} cannot be refunded.`,
      );
    }
    if (parent.provider !== 'stripe' || parent.providerRef === null) {
      throw new RefundRejectedError(
        'not_refundable',
        'That transaction was not taken through Stripe and cannot be refunded here.',
      );
    }

    if (args.enforceWindow) {
      const windowDays = await this.config.get(
        'billing.refund_window_days',
        args.region === undefined ? {} : { region: args.region },
      );
      const closesAt = Date.parse(parent.createdAt) + windowDays * 24 * 60 * 60 * 1_000;
      if (Date.now() > closesAt) {
        throw new RefundRejectedError(
          'window_closed',
          `Self-service refunds are available for ${windowDays} days. Contact support.`,
        );
      }
    }

    const remaining = parent.amount - parent.refundedAmount;
    const amount = args.amount ?? remaining;
    if (amount <= 0 || amount > remaining) {
      throw new RefundRejectedError(
        'too_large',
        `Only ${remaining} of this transaction is still refundable.`,
      );
    }

    if (!this.stripe.isConfigured()) {
      throw new RefundRejectedError('not_configured', 'This deployment cannot issue refunds.');
    }

    // Stripe first — see the header for why this order and not the other.
    const refund = await this.stripe.refund({
      paymentIntentId: parent.providerRef,
      amount,
      ...(args.reason === undefined ? {} : { reason: args.reason }),
      ...(args.idempotencyKey === undefined
        ? // Derived when the caller supplies none, so a double-clicked console
          // button cannot refund twice. The amount is in the key because two
          // *different* partial refunds of one charge are legitimate.
          { idempotencyKey: `refund:${parent.id}:${amount}` }
        : { idempotencyKey: args.idempotencyKey }),
    });

    const recorded = await this.ledger.recordReversal({
      parentTransactionId: parent.id,
      type: 'refund',
      amount: refund.amount,
      provider: 'stripe',
      providerRef: refund.id,
      // Stripe's `pending` for a refund that has not settled; `succeeded` once
      // it has. Mapping anything else to `pending` is the safe direction: a
      // reversal counted against the parent can be released by a later `failed`,
      // while one that was not counted could be issued twice.
      status: refund.status === 'succeeded' ? 'succeeded' : 'pending',
      surface: args.surface,
      metadata: {
        ...args.metadata,
        ...(args.reason === undefined ? {} : { reason: args.reason }),
      },
    });

    // TASK-340 · a refund after payout. Only when the whole charge has gone back and the
    // refund has settled: the payee is then owed nothing for it, exactly as after a lost
    // dispute. How a part refund divides between the payee and JEIGER is no document's rule
    // (PRD §12 q1523), so a part refund recovers nothing. Opens nothing when no payout paid
    // the charge; never throws.
    if (recorded.status === 'succeeded' && parent.refundedAmount + refund.amount >= parent.amount) {
      await this.recoveries?.chargeReturned(parent.id);
    }

    if (args.actorId !== null) {
      // Audited only when a person did it. An automatic reversal — a dispute
      // lost, a settlement unwound — has no actor, and `admin_audit` is the
      // record of human decisions.
      await this.audit.record({
        actorId: args.actorId,
        action: REFUND_AUDIT_ACTION,
        entityType: REFUND_AUDIT_ENTITY_TYPE,
        entityId: parent.id,
        before: { status: parent.status, refundedAmount: parent.refundedAmount },
        after: { refundId: recorded.id, amount: refund.amount, reason: args.reason ?? null },
      });
    }

    return recorded;
  }
}
