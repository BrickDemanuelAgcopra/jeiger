/**
 * `DUES_BILLING`'s implementation (P103a · `RSVP-5`; ADR-150 §3). See the port
 * for the contract. The charging is `PlatformChargeService`'s — the code that
 * charges an advertiser and an API customer — told a payee and a fee, so the
 * three keep one set of ledger, off-session and 3-D Secure rules.
 */

import { Inject, Injectable } from '@nestjs/common';

import {
  PlatformChargeRejectedError,
  PlatformChargeService,
  type PlatformChargeKind,
  type PlatformChargeRequest,
} from '../ad-billing/platform-charge.service.js';
import { BillingService } from '../billing/billing.service.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { RefundRejectedError, RefundService } from '../refunds/refund.service.js';
import { STRIPE_GATEWAY, type StripeGatewayPort } from '../stripe/stripe.gateway.js';
import {
  DuesBillingRejectedError,
  type DuesBillingPort,
  type DuesChargeOutcome,
  type DuesChargeRequest,
  type DuesCheckoutRequest,
  type DuesCheckoutResult,
  type DuesRefundOutcome,
} from './dues-billing.port.js';

/** The ledger type a dues payment is recorded as. */
export const DUES_TRANSACTION_TYPE = 'dues' as const;

/** The intent-metadata key a dues charge travels under. */
export const DUES_CHARGE_INTENT_KEY = 'jeiger_dues_charge_id';

const DUES: PlatformChargeKind = {
  type: DUES_TRANSACTION_TYPE,
  stream: 'dues_fee',
  ledgerReferenceKey: 'dues_charge_id',
  intentReferenceKey: DUES_CHARGE_INTENT_KEY,
  label: 'dues charge',
};

@Injectable()
export class DuesBillingService implements DuesBillingPort {
  private readonly charges: PlatformChargeService;

  constructor(
    billing: BillingService,
    ledger: LedgerService,
    private readonly refunds: RefundService,
    @Inject(STRIPE_GATEWAY) stripe: StripeGatewayPort,
  ) {
    this.charges = new PlatformChargeService(billing, ledger, stripe);
  }

  hasSavedMethod(userId: string): Promise<boolean> {
    return this.charges.hasSavedMethod(userId);
  }

  chargeSaved(request: DuesChargeRequest): Promise<DuesChargeOutcome> {
    return this.charges.chargeSaved(DUES, platformRequest(request));
  }

  async checkout(request: DuesCheckoutRequest): Promise<DuesCheckoutResult> {
    try {
      return await this.charges.checkout(DUES, {
        ...platformRequest(request),
        useDefaultMethod: true,
        surface: 'checkout',
      });
    } catch (error) {
      if (error instanceof PlatformChargeRejectedError) {
        throw new DuesBillingRejectedError(
          error.reason === 'unknown_method' ? 'no_method' : error.reason,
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
  ): Promise<DuesRefundOutcome> {
    try {
      const reversal = await this.refunds.refund({
        transactionId,
        actorId,
        amount,
        reason: 'requested_by_customer',
        surface: actorId === null ? 'system' : 'dashboard',
        // An organizer's refund is not the member's self-service one: the
        // window bounds what a buyer can do alone (`billing.refund_window_days`).
        enforceWindow: false,
        idempotencyKey: `dues-refund:${transactionId}:${amount}`,
      });
      return { refundTransactionId: reversal.id, amount: reversal.amount };
    } catch (error) {
      if (error instanceof RefundRejectedError) {
        throw new DuesBillingRejectedError(
          error.reason === 'not_configured' ? 'not_configured' : 'not_refundable',
          error.message,
        );
      }
      throw error;
    }
  }
}

function platformRequest(request: DuesChargeRequest): PlatformChargeRequest {
  return {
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
  };
}
