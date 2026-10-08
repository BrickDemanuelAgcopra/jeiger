/**
 * `SDK_BILLING`'s implementation (TASK-107d · `MON-4`; ADR-173 §3). See the
 * port for the contract; the charging is `PlatformChargeService`'s — the code
 * that charges an advertiser, an API integrator, a certified partner and a
 * data licensee — so the platform's sales keep one set of ledger and
 * off-session rules. All of the money is JEIGER's (no payee, `feeAmount` = the
 * amount); the pricing row is cited so the ledger names the licensee partner.
 */

import { Inject, Injectable } from '@nestjs/common';
import type { SdkInvoiceKind, TransactionStatus } from '@jeiger/contracts';

import {
  PlatformChargeRejectedError,
  PlatformChargeService,
  type PlatformChargeKind,
  type PlatformChargeRequest,
} from '../ad-billing/platform-charge.service.js';
import { BillingService } from '../billing/billing.service.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { RefundService } from '../refunds/refund.service.js';
import { STRIPE_GATEWAY, type StripeGatewayPort } from '../stripe/stripe.gateway.js';
import {
  SdkBillingRejectedError,
  type SdkBillingPort,
  type SdkChargeOutcome,
  type SdkChargeRequest,
  type SdkCheckoutRequest,
  type SdkCheckoutResult,
} from './sdk-billing.port.js';

/** The ledger type an SDK bill payment is recorded as, whichever kind it is. */
export const SDK_LICENCE_TRANSACTION_TYPE = 'sdk_licence' as const;

/** The intent-metadata key `SdkPaymentAnnouncer` reads the bill id back from. */
export const SDK_INVOICE_INTENT_KEY = 'jeiger_sdk_invoice';

const KINDS: Readonly<Record<SdkInvoiceKind, PlatformChargeKind>> = {
  licence: {
    type: SDK_LICENCE_TRANSACTION_TYPE,
    stream: 'sdk_licence',
    ledgerReferenceKey: 'sdk_invoice',
    intentReferenceKey: SDK_INVOICE_INTENT_KEY,
    label: 'SDK licence invoice',
  },
  rev_share: {
    type: SDK_LICENCE_TRANSACTION_TYPE,
    stream: 'sdk_rev_share',
    ledgerReferenceKey: 'sdk_invoice',
    intentReferenceKey: SDK_INVOICE_INTENT_KEY,
    label: 'SDK rev-share statement',
  },
};

@Injectable()
export class SdkBillingService implements SdkBillingPort {
  private readonly charges: PlatformChargeService;

  constructor(
    billing: BillingService,
    private readonly ledger: LedgerService,
    private readonly refunds: RefundService,
    @Inject(STRIPE_GATEWAY) stripe: StripeGatewayPort,
  ) {
    this.charges = new PlatformChargeService(billing, ledger, stripe);
  }

  hasSavedMethod(userId: string): Promise<boolean> {
    return this.charges.hasSavedMethod(userId);
  }

  chargeSaved(request: SdkChargeRequest): Promise<SdkChargeOutcome> {
    return this.charges.chargeSaved(KINDS[request.kind], {
      ...platformRequest(request),
      idempotencyKey: request.idempotencyKey,
    });
  }

  async checkout(request: SdkCheckoutRequest): Promise<SdkCheckoutResult> {
    try {
      return await this.charges.checkout(KINDS[request.kind], {
        ...platformRequest(request),
        paymentMethodId: request.paymentMethodId,
        idempotencyKey: request.idempotencyKey,
      });
    } catch (error) {
      if (error instanceof PlatformChargeRejectedError) {
        // `no_method` answers only `useDefaultMethod`, which this seller never asks.
        throw new SdkBillingRejectedError(
          error.reason === 'no_method' ? 'unknown_method' : error.reason,
          error.message,
        );
      }
      throw error;
    }
  }

  async refund(transactionId: string): Promise<void> {
    await this.refunds.refund({
      transactionId,
      actorId: null,
      reason: 'duplicate',
      surface: 'system',
      enforceWindow: false,
      idempotencyKey: `sdk-invoice-refund:${transactionId}`,
    });
  }

  async statusOf(transactionId: string): Promise<TransactionStatus | null> {
    const row = await this.ledger.findById(transactionId);
    return row?.type === SDK_LICENCE_TRANSACTION_TYPE ? row.status : null;
  }
}

/**
 * The platform charge for a bill. All of it is JEIGER's (`feeAmount` is the
 * amount, no payee); the pricing row is passed so the ledger records the
 * licensee as the row's partner (P92a) — `PartnerBillingService`'s shape.
 */
function platformRequest(
  request: Omit<SdkChargeRequest, 'idempotencyKey'>,
): Omit<PlatformChargeRequest, 'idempotencyKey'> {
  return {
    payerUserId: request.payerUserId,
    businessId: request.businessId,
    amount: request.amount,
    currency: request.currency,
    region: request.region,
    reference: request.reference,
    metadata: request.metadata,
    payee: { userId: null, feeAmount: request.amount, feeScheduleId: request.feeScheduleId },
  };
}
