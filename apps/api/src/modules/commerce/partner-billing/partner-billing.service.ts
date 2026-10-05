/**
 * `PARTNER_BILLING`'s implementation (P106b · `MON-3`; ADR-163 §3). See the
 * port for the contract; the charging is `PlatformChargeService`'s, the code
 * that charges an advertiser and an API integrator, so the three platform
 * sales keep one set of ledger and off-session rules.
 */

import { Inject, Injectable } from '@nestjs/common';
import type { TransactionStatus } from '@jeiger/contracts';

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
  PartnerBillingRejectedError,
  type PartnerBillingPort,
  type PartnerChargeOutcome,
  type PartnerChargeRequest,
  type PartnerCheckoutRequest,
  type PartnerCheckoutResult,
} from './partner-billing.port.js';

/** The ledger type a statement payment is recorded as. */
export const PARTNER_STATEMENT_TRANSACTION_TYPE = 'partner_statement' as const;

/** The intent-metadata key `PartnerPaymentAnnouncer` reads the statement id back from. */
export const PARTNER_STATEMENT_INTENT_KEY = 'jeiger_partner_statement';

const PARTNER_STATEMENT: PlatformChargeKind = {
  type: PARTNER_STATEMENT_TRANSACTION_TYPE,
  stream: 'certified_membership',
  ledgerReferenceKey: 'partner_statement',
  intentReferenceKey: PARTNER_STATEMENT_INTENT_KEY,
  label: 'partner statement',
};

@Injectable()
export class PartnerBillingService implements PartnerBillingPort {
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

  chargeSaved(request: PartnerChargeRequest): Promise<PartnerChargeOutcome> {
    return this.charges.chargeSaved(PARTNER_STATEMENT, {
      ...platformRequest(request),
      idempotencyKey: request.idempotencyKey,
    });
  }

  async checkout(request: PartnerCheckoutRequest): Promise<PartnerCheckoutResult> {
    try {
      return await this.charges.checkout(PARTNER_STATEMENT, {
        ...platformRequest(request),
        paymentMethodId: request.paymentMethodId,
        idempotencyKey: request.idempotencyKey,
      });
    } catch (error) {
      if (error instanceof PlatformChargeRejectedError) {
        // `no_method` answers only `useDefaultMethod`, which this seller never asks.
        throw new PartnerBillingRejectedError(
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
      idempotencyKey: `partner-statement-refund:${transactionId}`,
    });
  }

  async statusOf(transactionId: string): Promise<TransactionStatus | null> {
    const row = await this.ledger.findById(transactionId);
    return row?.type === PARTNER_STATEMENT_TRANSACTION_TYPE ? row.status : null;
  }
}

/**
 * The platform charge for a statement. All of it is JEIGER's (`feeAmount` is
 * the amount, no payee); the membership row, when cited, is passed so the
 * ledger records the program as the row's partner (P92a).
 */
function platformRequest(
  request: Omit<PartnerChargeRequest, 'idempotencyKey'>,
): Omit<PlatformChargeRequest, 'idempotencyKey'> {
  return {
    payerUserId: request.payerUserId,
    businessId: request.businessId,
    amount: request.amount,
    currency: request.currency,
    region: request.region,
    reference: request.reference,
    metadata: request.metadata,
    ...(request.feeScheduleId === null
      ? {}
      : {
          payee: { userId: null, feeAmount: request.amount, feeScheduleId: request.feeScheduleId },
        }),
  };
}
