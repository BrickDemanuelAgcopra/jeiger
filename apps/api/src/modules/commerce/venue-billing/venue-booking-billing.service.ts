/**
 * `VENUE_BOOKING_BILLING` over `PlatformChargeService` and `RefundService` —
 * TASK-241d (ADR-180 §5), `DonationBillingService`'s arrangement.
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
  VenueBookingBillingRejectedError,
  type VenueBookingBillingPort,
  type VenueBookingChargeOutcome,
  type VenueBookingChargeRequest,
  type VenueBookingCheckoutRequest,
  type VenueBookingCheckoutResult,
} from './venue-booking-billing.port.js';

/** The ledger type a court prepayment is recorded as (catalogued since P44). */
export const VENUE_BOOKING_TRANSACTION_TYPE = 'venue_booking' as const;

/** The intent-metadata key a court payment travels under. */
export const VENUE_BOOKING_PAYMENT_INTENT_KEY = 'jeiger_venue_booking_payment_id';

const VENUE_BOOKING: PlatformChargeKind = {
  type: VENUE_BOOKING_TRANSACTION_TYPE,
  stream: 'commission_venue_booking',
  ledgerReferenceKey: 'venue_booking_payment_id',
  intentReferenceKey: VENUE_BOOKING_PAYMENT_INTENT_KEY,
  label: 'court booking',
};

@Injectable()
export class VenueBookingBillingService implements VenueBookingBillingPort {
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

  /** TASK-243m: a league week, off-session; the payee and fee as the checkout's. */
  chargeSaved(request: VenueBookingChargeRequest): Promise<VenueBookingChargeOutcome> {
    return this.charges.chargeSaved(VENUE_BOOKING, {
      payerUserId: request.payerUserId,
      businessId: null,
      amount: request.amount,
      currency: request.currency,
      region: request.region,
      reference: request.reference,
      idempotencyKey: request.idempotencyKey,
      metadata: { event_id: request.eventId },
      payee: {
        userId: null,
        feeAmount: request.feeAmount,
        feeScheduleId: request.feeScheduleId,
      },
    });
  }

  async checkout(request: VenueBookingCheckoutRequest): Promise<VenueBookingCheckoutResult> {
    try {
      return await this.charges.checkout(VENUE_BOOKING, {
        payerUserId: request.payerUserId,
        businessId: null,
        amount: request.amount,
        currency: request.currency,
        region: request.region,
        reference: request.reference,
        idempotencyKey: request.idempotencyKey,
        metadata: { event_id: request.eventId },
        // The venue is paid by a payout after the slot, not by this charge, so
        // the ledger names no payee; the fee is the platform's share.
        payee: {
          userId: null,
          feeAmount: request.feeAmount,
          feeScheduleId: request.feeScheduleId,
        },
        surface: 'checkout',
      });
    } catch (error) {
      if (error instanceof PlatformChargeRejectedError) {
        throw new VenueBookingBillingRejectedError(
          error.reason === 'payments_frozen' ? 'payments_frozen' : 'not_configured',
          error.message,
        );
      }
      throw error;
    }
  }

  async reconcile(transactionId: string): Promise<void> {
    const row = await this.ledger.findById(transactionId);
    if (row === null || row.type !== VENUE_BOOKING_TRANSACTION_TYPE || row.providerRef === null) {
      return;
    }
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
        // A venue's decline or a withdrawn booking, not the payer's
        // self-service refund that `billing.refund_window_days` bounds.
        enforceWindow: false,
        idempotencyKey: `venue-booking-refund:${transactionId}:${amount}`,
      });
      return { refundTransactionId: reversal.id, amount: reversal.amount };
    } catch (error) {
      if (error instanceof RefundRejectedError) {
        throw new VenueBookingBillingRejectedError(
          error.reason === 'not_configured' ? 'not_configured' : 'not_refundable',
          error.message,
        );
      }
      throw error;
    }
  }
}
