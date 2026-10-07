/**
 * `DATA_LICENCE_BILLING`'s implementation (TASK-106j · `MON-3`; ADR-168 §3).
 * See the port for the contract; the charging is `PlatformChargeService`'s,
 * the code that charges an advertiser, an API integrator and a certified
 * partner, so the platform's sales keep one set of ledger and off-session
 * rules. All of the money is JEIGER's (no payee, `feeAmount` = the amount).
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
  DataLicenceBillingRejectedError,
  type DataLicenceBillingPort,
  type DataLicenceChargeOutcome,
  type DataLicenceChargeRequest,
  type DataLicenceCheckoutRequest,
  type DataLicenceCheckoutResult,
} from './data-licence-billing.port.js';

/** The ledger type a licence invoice payment is recorded as. */
export const DATA_LICENCE_TRANSACTION_TYPE = 'data_licence' as const;

/** The intent-metadata key `DataLicencePaymentAnnouncer` reads the invoice id back from. */
export const DATA_LICENCE_INVOICE_INTENT_KEY = 'jeiger_data_licence_invoice';

const DATA_LICENCE_INVOICE: PlatformChargeKind = {
  type: DATA_LICENCE_TRANSACTION_TYPE,
  stream: 'data_licence',
  ledgerReferenceKey: 'data_licence_invoice',
  intentReferenceKey: DATA_LICENCE_INVOICE_INTENT_KEY,
  label: 'data licence invoice',
};

@Injectable()
export class DataLicenceBillingService implements DataLicenceBillingPort {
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

  chargeSaved(request: DataLicenceChargeRequest): Promise<DataLicenceChargeOutcome> {
    return this.charges.chargeSaved(DATA_LICENCE_INVOICE, request);
  }

  async checkout(request: DataLicenceCheckoutRequest): Promise<DataLicenceCheckoutResult> {
    try {
      return await this.charges.checkout(DATA_LICENCE_INVOICE, request);
    } catch (error) {
      if (error instanceof PlatformChargeRejectedError) {
        // `no_method` answers only `useDefaultMethod`, which this seller never asks.
        throw new DataLicenceBillingRejectedError(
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
      idempotencyKey: `data-licence-refund:${transactionId}`,
    });
  }

  async statusOf(transactionId: string): Promise<TransactionStatus | null> {
    const row = await this.ledger.findById(transactionId);
    return row?.type === DATA_LICENCE_TRANSACTION_TYPE ? row.status : null;
  }
}
