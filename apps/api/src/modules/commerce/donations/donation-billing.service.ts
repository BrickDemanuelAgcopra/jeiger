/**
 * `DONATION_BILLING`'s implementation (P103b · `RSVP-5`; ADR-151 §3). See the
 * port for the contract. The charging is `PlatformChargeService`'s — the code
 * that charges dues, an advertiser and an API customer — told a payee and a
 * fee, and given no payment method, so the intent is confirmed by the card the
 * donor enters on the page.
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
  DonationBillingRejectedError,
  type DonationBillingPort,
  type DonationCheckoutRequest,
  type DonationCheckoutResult,
  type DonationRefundOutcome,
} from './donation-billing.port.js';

/** The ledger type a donation is recorded as. */
export const DONATION_TRANSACTION_TYPE = 'donation' as const;

/** The intent-metadata key a donation travels under. */
export const DONATION_INTENT_KEY = 'jeiger_donation_id';

const DONATION: PlatformChargeKind = {
  type: DONATION_TRANSACTION_TYPE,
  stream: 'donation_fee',
  ledgerReferenceKey: 'donation_id',
  intentReferenceKey: DONATION_INTENT_KEY,
  label: 'donation',
};

@Injectable()
export class DonationBillingService implements DonationBillingPort {
  private readonly charges: PlatformChargeService;

  constructor(
    billing: BillingService,
    ledger: LedgerService,
    private readonly refunds: RefundService,
    @Inject(STRIPE_GATEWAY) stripe: StripeGatewayPort,
  ) {
    this.charges = new PlatformChargeService(billing, ledger, stripe);
  }

  async checkout(request: DonationCheckoutRequest): Promise<DonationCheckoutResult> {
    try {
      return await this.charges.checkout(DONATION, {
        payerUserId: request.payerUserId,
        businessId: null,
        amount: request.amount,
        currency: request.currency,
        region: request.region,
        reference: request.reference,
        idempotencyKey: request.idempotencyKey,
        ...(request.metadata === undefined ? {} : { metadata: request.metadata }),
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
        throw new DonationBillingRejectedError(
          error.reason === 'payments_frozen' ? 'payments_frozen' : 'not_configured',
          error.message,
        );
      }
      throw error;
    }
  }

  async refund(
    transactionId: string,
    amount: number,
    actorId: string | null,
  ): Promise<DonationRefundOutcome> {
    try {
      const reversal = await this.refunds.refund({
        transactionId,
        actorId,
        amount,
        reason: 'requested_by_customer',
        surface: actorId === null ? 'system' : 'dashboard',
        // An organizer's refund, or a cancelled campaign's: not the donor's
        // self-service one, which `billing.refund_window_days` bounds.
        enforceWindow: false,
        idempotencyKey: `donation-refund:${transactionId}:${amount}`,
      });
      return { refundTransactionId: reversal.id, amount: reversal.amount };
    } catch (error) {
      if (error instanceof RefundRejectedError) {
        throw new DonationBillingRejectedError(
          error.reason === 'not_configured' ? 'not_configured' : 'not_refundable',
          error.message,
        );
      }
      throw error;
    }
  }
}
