/**
 * Commerce's answer to `RESERVATION_FEE_BILLING` (TASK-330 · `RST-8`).
 *
 * `VenueBookingBillingService`'s shape — a `PlatformChargeKind` over the shared
 * `PlatformChargeService` — with two differences: the charge names the guest's
 * **held card** (`savedMethodId`) rather than their default, and the venue is
 * paid by a transfer straight after a successful charge, recorded as a
 * `payout` row whose fee is the platform's share (the gift payout's shape).
 *
 * TASK-340: the payout holds back what the venue owes for an earlier lost or
 * refunded charge and says which charge it paid (`PAYEE_RECOVERIES`, the dues
 * payout's arrangement). A refund goes through `RefundService`, whose own call
 * to `chargeReturned` is what takes the venue's share back.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';

import {
  PlatformChargeService,
  type PlatformChargeKind,
} from '../ad-billing/platform-charge.service.js';
import { BillingService } from '../billing/billing.service.js';
import { PAYOUT_ACCOUNTS, type PayoutAccountsPort } from '../connect/payout-accounts.port.js';
import { LedgerReversalTooLargeError } from '../ledger/ledger.port.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { PAYEE_RECOVERIES, type PayeeRecoveriesPort } from '../recoveries/payee-recoveries.port.js';
import { RefundRejectedError, RefundService } from '../refunds/refund.service.js';
import { STRIPE_GATEWAY, type StripeGatewayPort } from '../stripe/stripe.gateway.js';
import type {
  ReservationFeeBillingPort,
  ReservationFeeChargeOutcome,
  ReservationFeeChargeRequest,
  ReservationFeePayoutOutcome,
  ReservationFeePayoutRequest,
  ReservationFeeRefundOutcome,
  ReservationFeeRefundRequest,
} from './reservation-fee-billing.port.js';

export const RESERVATION_FEE_TRANSACTION_TYPE = 'reservation_fee' as const;
export const RESERVATION_FEE_STREAM = 'reservation_fee' as const;

/** The PaymentIntent metadata key naming the reservation a fee is for. */
export const RESERVATION_FEE_INTENT_KEY = 'jeiger_reservation_fee_reservation_id';

const RESERVATION_FEE: PlatformChargeKind = {
  type: RESERVATION_FEE_TRANSACTION_TYPE,
  stream: RESERVATION_FEE_STREAM,
  ledgerReferenceKey: 'reservation_id',
  intentReferenceKey: RESERVATION_FEE_INTENT_KEY,
  label: 'reservation fee',
};

@Injectable()
export class ReservationFeeBillingService implements ReservationFeeBillingPort {
  private readonly logger = new Logger(ReservationFeeBillingService.name);
  private readonly charges: PlatformChargeService;

  constructor(
    billing: BillingService,
    private readonly ledger: LedgerService,
    @Inject(STRIPE_GATEWAY) private readonly stripe: StripeGatewayPort,
    @Inject(PAYOUT_ACCOUNTS) private readonly accounts: PayoutAccountsPort,
    private readonly refunds: RefundService,
    // TASK-340. Optional and last, so a hand-built service holds nothing back and needs no stub.
    @Optional() @Inject(PAYEE_RECOVERIES) private readonly recoveries?: PayeeRecoveriesPort,
  ) {
    this.charges = new PlatformChargeService(billing, ledger, stripe);
  }

  async payable(businessId: string): Promise<boolean> {
    return (await this.accounts.payableAccount('business', businessId)) !== null;
  }

  charge(request: ReservationFeeChargeRequest): Promise<ReservationFeeChargeOutcome> {
    return this.charges.chargeSaved(RESERVATION_FEE, {
      payerUserId: request.payerUserId,
      businessId: request.businessId,
      amount: request.amount,
      currency: request.currency,
      region: request.region,
      reference: request.reservationId,
      idempotencyKey: request.idempotencyKey,
      savedMethodId: request.cardMethodId,
      // The venue is paid by `payOut`, so the charge's own row names no payee;
      // the fee is the platform's share of this amount.
      payee: {
        userId: null,
        feeAmount: request.feeAmount,
        feeScheduleId: request.feeScheduleId,
      },
    });
  }

  async settle(transactionId: string): Promise<'succeeded' | 'pending' | 'failed'> {
    const row = await this.ledger.findById(transactionId);
    if (row === null || row.type !== RESERVATION_FEE_TRANSACTION_TYPE) return 'failed';
    if (row.status === 'succeeded') return 'succeeded';
    if (row.status !== 'pending' && row.status !== 'requires_action') return 'failed';
    if (row.providerRef === null || !this.stripe.isConfigured()) return 'pending';
    const intent = await this.stripe.retrievePaymentIntent(row.providerRef);
    if (intent.status === 'succeeded') {
      await this.ledger.advance(row.id, 'succeeded');
      return 'succeeded';
    }
    if (intent.status === 'canceled' || intent.status === 'requires_payment_method') {
      await this.ledger.advance(row.id, 'failed');
      return 'failed';
    }
    return 'pending';
  }

  async payOut(request: ReservationFeePayoutRequest): Promise<ReservationFeePayoutOutcome> {
    let transactionId = request.payoutTransactionId;
    try {
      const chargeTransactionId = request.chargeTransactionId ?? null;
      // A charge the guest has since been given back whole pays nobody: the money is gone.
      if (chargeTransactionId !== null && (await this.returned(chargeTransactionId))) {
        this.logger.warn(
          `reservation fee ${request.chargeId}: the charge was refunded, so the venue is not paid`,
        );
        return { payoutTransactionId: transactionId, paid: false };
      }
      const net = request.amount - Math.min(request.feeAmount, request.amount);
      if (transactionId === null) {
        // Gross amount, the platform's share as the fee, net = what is transferred.
        const row = await this.ledger.record({
          type: 'payout',
          payerId: null,
          payeeId: request.businessId,
          amount: request.amount,
          feeAmount: Math.min(request.feeAmount, request.amount),
          taxAmount: 0,
          currency: request.currency,
          stream: RESERVATION_FEE_STREAM,
          surface: 'dashboard',
          region: request.region,
          provider: 'stripe',
          status: 'pending',
          ...(request.feeScheduleId === null ? {} : { feeScheduleId: request.feeScheduleId }),
          metadata: {
            kind: 'reservation_fee_payout',
            reservation_id: request.reservationId,
            reservation_fee_charge_id: request.chargeId,
            transfer_amount: String(net),
          },
        });
        transactionId = row.id;
      }
      if (net === 0) {
        await this.ledger.advance(transactionId, 'succeeded');
        return { payoutTransactionId: transactionId, paid: true };
      }
      const account = await this.accounts.payableAccount('business', request.businessId);
      if (account === null || !this.stripe.isConfigured()) {
        this.logger.warn(
          `reservation fee ${request.chargeId}: the venue cannot be paid out now; it can be retried`,
        );
        return { payoutTransactionId: transactionId, paid: false };
      }
      // TASK-340 · what this venue still owes for an earlier lost or refunded charge is held
      // back from what it is sent now. Decided once per payout, so a retry sends the same.
      const owing = await this.recoveries?.deductFor(
        request.businessId,
        request.currency,
        net,
        transactionId,
      );
      const held = Math.min(net, owing ?? 0);
      if (held > 0 && held >= net) {
        // The debt took all of it: nothing to transfer.
        await this.ledger.advance(transactionId, 'succeeded');
      } else {
        const transfer = await this.stripe.createTransfer({
          destination: account.stripeAccountId,
          amount: net - held,
          currency: request.currency,
          transferGroup: `reservation-fee:${request.reservationId}`,
          idempotencyKey: `reservation-fee-payout:${request.chargeId}`,
          metadata: {
            jeiger_reservation_id: request.reservationId,
            jeiger_transaction_id: transactionId,
          },
        });
        await this.ledger.advance(transactionId, 'succeeded', transfer.id);
      }
      // TASK-340 · this payout paid one charge, all of it: said once, so a refund or a
      // dispute lost on that charge later can be taken back from this transfer. Never throws.
      if (chargeTransactionId !== null) {
        await this.recoveries?.recordPaid(transactionId, [{ chargeTransactionId, paidMinor: net }]);
        // A refund that landed while the transfer was being made found no payout to take
        // back from. Said again now that there is one; it opens a recovery once.
        if (await this.returned(chargeTransactionId)) {
          await this.recoveries?.chargeReturned(chargeTransactionId);
        }
      }
      return { payoutTransactionId: transactionId, paid: true };
    } catch (error) {
      this.logger.error(
        `reservation fee ${request.chargeId}: the payout failed and can be retried: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return { payoutTransactionId: transactionId, paid: false };
    }
  }

  async refund(request: ReservationFeeRefundRequest): Promise<ReservationFeeRefundOutcome> {
    try {
      const reversal = await this.refunds.refund({
        transactionId: request.transactionId,
        actorId: request.actorId,
        // No amount: the whole of what is left of the charge (PRD §12 q1523).
        reason: 'requested_by_customer',
        surface: 'dashboard',
        // A venue's refund is not the guest's self-service one (`billing.refund_window_days`).
        enforceWindow: false,
        idempotencyKey: request.idempotencyKey,
        metadata: {
          reservation_id: request.reservationId,
          reservation_fee_charge_id: request.chargeId,
        },
      });
      return { status: 'refunded', refundTransactionId: reversal.id };
    } catch (error) {
      // Two presses at once: Stripe's idempotency key answers the second with the
      // first's refund, and the ledger refuses to record it twice.
      if (error instanceof LedgerReversalTooLargeError) {
        return { status: 'refunded', refundTransactionId: null };
      }
      if (error instanceof RefundRejectedError) {
        // Refused because nothing is left to give back: the money has already gone.
        if (error.reason !== 'not_configured' && (await this.returned(request.transactionId))) {
          return { status: 'refunded', refundTransactionId: null };
        }
        return {
          status: 'failed',
          code: error.reason === 'not_configured' ? 'not_configured' : 'not_refundable',
        };
      }
      throw error;
    }
  }

  /**
   * Whether the whole of a fee's charge has been given back to the guest. Never
   * throws: a ledger that cannot be read answers "no", which is what was assumed
   * before this was asked.
   */
  private async returned(chargeTransactionId: string): Promise<boolean> {
    try {
      const row = await this.ledger.findById(chargeTransactionId);
      return row?.type === RESERVATION_FEE_TRANSACTION_TYPE && row.status === 'refunded';
    } catch {
      return false;
    }
  }
}
