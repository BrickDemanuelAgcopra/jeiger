/**
 * `TOURNAMENT_ENTRY_BILLING` over `PlatformChargeService` and `RefundService` —
 * TASK-244c (`TRN-5`), `VenueBookingBillingService`'s arrangement, with the
 * organizer named as payee (`DonationBillingService`'s).
 */

import { Inject, Injectable } from '@nestjs/common';

import {
  PlatformChargeRejectedError,
  PlatformChargeService,
  type PlatformChargeKind,
} from '../ad-billing/platform-charge.service.js';
import { BillingService } from '../billing/billing.service.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { RefundRejectedError, RefundService } from '../refunds/refund.service.js';
import { STRIPE_GATEWAY, type StripeGatewayPort } from '../stripe/stripe.gateway.js';
import {
  TOURNAMENT_ENTRY_PAYMENT_LEDGER_KEY,
  TOURNAMENT_FEE_BILL_LEDGER_KEY,
  TournamentEntryBillingRejectedError,
  type TournamentEntryBillingPort,
  type TournamentEntryCheckoutRequest,
  type TournamentEntryCheckoutResult,
  type TournamentFeeBillChargeOutcome,
  type TournamentFeeBillChargeRequest,
} from './tournament-entry-billing.port.js';

/** The ledger type a player's share of a paid entry is recorded as. */
export const TOURNAMENT_ENTRY_TRANSACTION_TYPE = 'tournament_entry' as const;

/** The intent-metadata key a share travels under. */
export const TOURNAMENT_ENTRY_PAYMENT_INTENT_KEY = 'jeiger_tournament_entry_payment_id';

const TOURNAMENT_ENTRY: PlatformChargeKind = {
  type: TOURNAMENT_ENTRY_TRANSACTION_TYPE,
  stream: 'tournament_entry_fee',
  ledgerReferenceKey: TOURNAMENT_ENTRY_PAYMENT_LEDGER_KEY,
  intentReferenceKey: TOURNAMENT_ENTRY_PAYMENT_INTENT_KEY,
  label: 'tournament entry',
};

/** TASK-244h: the ledger type an organizer's offline-fee bill is recorded as. */
export const TOURNAMENT_FEE_BILL_TRANSACTION_TYPE = 'tournament_fee_bill' as const;

/** TASK-244h: the intent-metadata key a fee bill travels under. */
export const TOURNAMENT_FEE_BILL_INTENT_KEY = 'jeiger_tournament_fee_bill_id';

const TOURNAMENT_FEE_BILL: PlatformChargeKind = {
  type: TOURNAMENT_FEE_BILL_TRANSACTION_TYPE,
  stream: 'tournament_entry_fee',
  ledgerReferenceKey: TOURNAMENT_FEE_BILL_LEDGER_KEY,
  intentReferenceKey: TOURNAMENT_FEE_BILL_INTENT_KEY,
  label: 'tournament fee bill',
};

/** The types `reconcile` asks Stripe about. */
const RECONCILED_TYPES: ReadonlySet<string> = new Set([
  TOURNAMENT_ENTRY_TRANSACTION_TYPE,
  TOURNAMENT_FEE_BILL_TRANSACTION_TYPE,
]);

@Injectable()
export class TournamentEntryBillingService implements TournamentEntryBillingPort {
  private readonly charges: PlatformChargeService;

  constructor(
    billing: BillingService,
    private readonly ledger: LedgerService,
    private readonly refunds: RefundService,
    @Inject(STRIPE_GATEWAY) private readonly stripe: StripeGatewayPort,
  ) {
    this.charges = new PlatformChargeService(billing, ledger, stripe);
  }

  hasSavedMethod(userId: string): Promise<boolean> {
    return this.charges.hasSavedMethod(userId);
  }

  /** TASK-244h: the organizer's bill, off-session; no payee, so all of it is the platform's. */
  chargeFeeBill(request: TournamentFeeBillChargeRequest): Promise<TournamentFeeBillChargeOutcome> {
    return this.charges.chargeSaved(TOURNAMENT_FEE_BILL, {
      payerUserId: request.payerUserId,
      businessId: null,
      amount: request.amount,
      currency: request.currency,
      region: request.region,
      reference: request.reference,
      idempotencyKey: request.idempotencyKey,
      metadata: { tournament_id: request.tournamentId },
    });
  }

  async checkout(request: TournamentEntryCheckoutRequest): Promise<TournamentEntryCheckoutResult> {
    try {
      return await this.charges.checkout(TOURNAMENT_ENTRY, {
        payerUserId: request.payerUserId,
        businessId: null,
        amount: request.amount,
        currency: request.currency,
        region: request.region,
        reference: request.reference,
        idempotencyKey: request.idempotencyKey,
        metadata: { tournament_id: request.tournamentId },
        payee: {
          userId: request.payeeUserId,
          feeAmount: request.feeAmount,
          feeScheduleId: request.feeScheduleId,
        },
        surface: 'checkout',
      });
    } catch (error) {
      if (error instanceof PlatformChargeRejectedError) {
        // No method is ever named, so only these two can reach here.
        throw new TournamentEntryBillingRejectedError(
          error.reason === 'payments_frozen' ? 'payments_frozen' : 'not_configured',
          error.message,
        );
      }
      throw error;
    }
  }

  async reconcile(transactionId: string): Promise<void> {
    const row = await this.ledger.findById(transactionId);
    if (row === null || !RECONCILED_TYPES.has(row.type) || row.providerRef === null) return;
    if (row.status !== 'pending' && row.status !== 'requires_action') return;
    const intent = await this.stripe.retrievePaymentIntent(row.providerRef);
    if (intent.status === 'succeeded') await this.ledger.advance(row.id, 'succeeded');
  }

  async refund(
    transactionId: string,
    amount: number,
    actorId: string | null,
  ): Promise<{ readonly refundTransactionId: string; readonly amount: number }> {
    try {
      const reversal = await this.refunds.refund({
        transactionId,
        actorId,
        amount,
        reason: 'requested_by_customer',
        surface: actorId === null ? 'system' : 'dashboard',
        // A withdrawal by the schedule, a cancelled tournament or money for a
        // lapsed hold — never the payer's self-service refund that
        // `billing.refund_window_days` bounds.
        enforceWindow: false,
        idempotencyKey: `tournament-entry-refund:${transactionId}:${amount}`,
      });
      return { refundTransactionId: reversal.id, amount: reversal.amount };
    } catch (error) {
      if (error instanceof RefundRejectedError) {
        throw new TournamentEntryBillingRejectedError(
          error.reason === 'not_configured' ? 'not_configured' : 'not_refundable',
          error.message,
        );
      }
      throw error;
    }
  }
}
