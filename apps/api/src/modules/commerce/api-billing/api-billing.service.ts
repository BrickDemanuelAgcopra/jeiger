/**
 * `API_BILLING`'s implementation (P91b · `MON-3`, `MON-1`; ADR-119 §3). See the
 * port for the contract; the charging is `PlatformChargeService`'s, the same
 * code that charges an advertiser, so the two platform sales keep one set of
 * ledger and off-session rules.
 */

import { Inject, Injectable } from '@nestjs/common';
import type { TransactionStatus } from '@jeiger/contracts';

import {
  PlatformChargeRejectedError,
  PlatformChargeService,
  type PlatformChargeKind,
} from '../ad-billing/platform-charge.service.js';
import { BillingService } from '../billing/billing.service.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { RefundService } from '../refunds/refund.service.js';
import { STRIPE_GATEWAY, type StripeGatewayPort } from '../stripe/stripe.gateway.js';
import {
  ApiBillingRejectedError,
  type ApiBillingPort,
  type ApiChargeOutcome,
  type ApiChargeRequest,
  type ApiCheckoutRequest,
  type ApiCheckoutResult,
} from './api-billing.port.js';

/** The ledger type an API invoice payment is recorded as. */
export const API_INVOICE_TRANSACTION_TYPE = 'api_overage' as const;

/** The intent-metadata key `ApiPaymentAnnouncer` reads the invoice id back from. */
export const API_INVOICE_INTENT_KEY = 'jeiger_api_invoice';

const API_INVOICE: PlatformChargeKind = {
  type: API_INVOICE_TRANSACTION_TYPE,
  stream: 'api_overage',
  ledgerReferenceKey: 'api_invoice',
  intentReferenceKey: API_INVOICE_INTENT_KEY,
  label: 'API invoice',
};

@Injectable()
export class ApiBillingService implements ApiBillingPort {
  private readonly charges: PlatformChargeService;

  constructor(
    private readonly billing: BillingService,
    private readonly ledger: LedgerService,
    private readonly refunds: RefundService,
    @Inject(STRIPE_GATEWAY) stripe: StripeGatewayPort,
  ) {
    this.charges = new PlatformChargeService(billing, ledger, stripe);
  }

  hasSavedMethod(userId: string): Promise<boolean> {
    return this.charges.hasSavedMethod(userId);
  }

  async chargeSaved(request: ApiChargeRequest): Promise<ApiChargeOutcome> {
    return this.charges.chargeSaved(API_INVOICE, await this.attributed(request));
  }

  async checkout(request: ApiCheckoutRequest): Promise<ApiCheckoutResult> {
    try {
      return await this.charges.checkout(API_INVOICE, await this.attributed(request));
    } catch (error) {
      if (error instanceof PlatformChargeRejectedError) {
        // `no_method` answers only `useDefaultMethod`, which this seller never asks.
        throw new ApiBillingRejectedError(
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
      idempotencyKey: `api-invoice-refund:${transactionId}`,
    });
  }

  /**
   * P100h · a sale must carry a region (P92a, `requiredAttributionOf`). A
   * business's invoice brings its listing's country; a Pro Network has none
   * (PRD §12 q922), so its charge is attributed to the **payer's billing
   * country** — the profile commerce created when the card was saved, and the
   * country that payer is billed in anyway. A payer with no country leaves the
   * gap the ledger already counts rather than an invented region.
   */
  private async attributed<R extends { payerUserId: string; region: string | null }>(
    request: R,
  ): Promise<R> {
    if (request.region !== null) return request;
    const profile = await this.billing.profileFor(request.payerUserId);
    return { ...request, region: profile.country };
  }

  async statusOf(transactionId: string): Promise<TransactionStatus | null> {
    const row = await this.ledger.findById(transactionId);
    return row?.type === API_INVOICE_TRANSACTION_TYPE ? row.status : null;
  }
}
